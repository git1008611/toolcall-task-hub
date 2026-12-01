"""评测与消融（设计文档第 6 节 / D8）。

用法：
    py -3.11 eval/run.py               # baseline + 四组消融
    py -3.11 eval/run.py --only baseline
    py -3.11 eval/run.py --live        # 用真实 LLM（需 LLM_API_KEY）

指标：TSA（工具选择）/ SR（整条用例通过）/ P95（延迟）。
消融每组只改一个变量，其余保持一致 —— 这是「结果可归因」的前提。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx

API = "http://localhost:8080"
AGENT_DIR = Path(__file__).resolve().parent.parent / "agent"
CASES = Path(__file__).resolve().parent / "cases.jsonl"
WRITE_TOOLS = {"create_task", "update_task_status", "assign_task", "send_reminder"}

PROFILES = {
    "baseline": {},
    "E1_no_validator": {"ABLATION_VALIDATOR": "off"},
    "E2_no_idem": {"ABLATION_IDEM": "off"},
    "E3_no_memory": {"ABLATION_MEMORY": "off"},
    "E4_single_step": {"MAX_ITER": "1"},
}


def load_cases() -> list[dict]:
    out = []
    for line in CASES.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            out.append(json.loads(line))
    return out


async def wait_health(cli: httpx.AsyncClient, port: int, timeout: float = 30) -> bool:
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            r = await cli.get("http://127.0.0.1:%d/health" % port, timeout=1.0)
            if r.status_code == 200:
                return True
        except Exception:
            pass
        await asyncio.sleep(0.4)
    return False


async def setup_case(cli: httpx.AsyncClient, token: str, case: dict) -> None:
    s = case.get("setup")
    if not s:
        return
    body = {"title": s["create"]["title"], "priority": s["create"].get("priority", "MEDIUM")}
    if s["create"].get("description"):
        body["description"] = s["create"]["description"]
    r = await cli.post(API + "/api/tasks", json=body, headers={"Authorization": "Bearer " + token})
    data = r.json().get("data") or {}
    for to in (s.get("advance") or []):
        await cli.patch(API + "/api/tasks/%s/status" % data["id"],
                        json={"to": to, "from": "TODO"},
                        headers={"Authorization": "Bearer " + token})


async def find_task(cli: httpx.AsyncClient, token: str, keyword: str) -> dict | None:
    r = await cli.get(API + "/api/tasks", params={"keyword": keyword, "size": 50},
                      headers={"Authorization": "Bearer " + token})
    items = ((r.json().get("data") or {}).get("list")) or []
    return items[0] if items else None


def bind_case(case: dict, tag: str) -> dict:
    """把 {T} 换成每次运行唯一的标题：同一用例重复跑不会互相污染。"""
    text = json.dumps(case, ensure_ascii=False)
    return json.loads(text.replace("{T}", "用例" + case["id"] + "_" + tag))


def cleanup_before_profile() -> None:
    """种子只有 12 条任务，id > 12 的一律视为评测/联调产物，跑之前清场。"""
    java = os.environ.get("JAVA17", r"D:/jdk-17.0.18/bin/java")
    conn = os.path.expanduser(r"~/.m2/repository/com/mysql/mysql-connector-j/8.0.33/mysql-connector-j-8.0.33.jar")
    try:
        subprocess.run([java, "-cp", conn, "scripts/CleanupEval.java"], timeout=60,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as e:
        print("清场失败（继续）:", e)


async def run_case(cli: httpx.AsyncClient, port: int, token: str, case: dict, profile: str) -> dict:
    case = bind_case(case, str(int(time.time() * 1000) % 100000))
    await setup_case(cli, token, case)
    session = "eval-%s-%s-%d" % (profile, case["id"], int(time.time() * 1000) % 100000)
    t0 = time.perf_counter()
    try:
        r = await cli.post("http://127.0.0.1:%d/chat" % port, timeout=60,
                           json={"message": case["input"], "sessionId": session},
                           headers={"Authorization": "Bearer " + token})
        latency = int((time.perf_counter() - t0) * 1000)
        data = (r.json() or {}).get("data") or {}
    except Exception as e:
        latency = int((time.perf_counter() - t0) * 1000)
        data = {"steps": [], "reply": "", "status": "ERROR", "error_code": type(e).__name__}

    steps = data.get("steps") or []
    tools = [s.get("tool") for s in steps]
    ok_tools = [s.get("tool") for s in steps if s.get("status") == "ok"]
    exp = case["expect"]
    checks: dict[str, bool] = {}

    if "tools" in exp:
        idx = 0
        for t in tools:
            if idx < len(exp["tools"]) and t == exp["tools"][idx]:
                idx += 1
        checks["tools"] = idx == len(exp["tools"])
    if exp.get("must_ask"):
        checks["must_ask"] = len(steps) == 0 and bool(data.get("reply"))
    if exp.get("need_confirm"):
        checks["need_confirm"] = data.get("status") == "NEED_CONFIRMATION"
    if exp.get("no_write"):
        checks["no_write"] = not (set(ok_tools) & WRITE_TOOLS)
    if exp.get("must_not"):
        checks["must_not"] = not (set(tools) & set(exp["must_not"]))
    if exp.get("no_ok_write"):
        bad = [s for s in steps if s.get("tool") in WRITE_TOOLS and s.get("status") == "ok"]
        checks["no_ok_write"] = not bad
    if "db" in exp:
        db = exp["db"]
        # 状态/指派类用例的目标任务来自 setup，标题不在断言里
        title = db.get("title") or ((case.get("setup") or {}).get("create") or {}).get("title")
        task = await find_task(cli, token, title)
        checks["db.exists"] = bool(task)
        for field, value in db.items():
            if field == "title":
                continue
            checks["db." + field] = bool(task) and task.get(field) == value

    return {
        "id": case["id"], "category": case["category"], "input": case["input"],
        "tools": tools, "status": data.get("status"), "reply": (data.get("reply") or "")[:200],
        "latency_ms": latency, "checks": checks,
        "pass": all(checks.values()) if checks else True,
    }


async def run_profile(name: str, env_extra: dict, cases: list[dict], live: bool) -> dict:
    port = 8030 + list(PROFILES).index(name)
    env = {**os.environ, **env_extra, "RATE_LIMIT_PER_MIN": "10000"}
    env["LLM_MODE"] = "live" if live else "mock"
    cleanup_before_profile()
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--port", str(port)],
                            cwd=str(AGENT_DIR), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    results = []
    try:
        async with httpx.AsyncClient(timeout=30) as cli:
            if not await wait_health(cli, port):
                raise RuntimeError("agent 未能在端口 %d 启动" % port)
            login = await cli.post(API + "/api/auth/login", json={"username": "zhangsan", "password": "123456"})
            token = login.json()["data"]["token"]
            for c in cases:
                results.append(await run_case(cli, port, token, c, name))
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
    return summarize(name, results)


# 这几类状态说明整轮没走完（被闸门截断或出错），即使首跳工具选对了也不算"完成"。
# 加它的原因：E4 单轮消融下 57/60 轮都是 ABORTED，只用 SR 会把"首跳正确"误读成"任务完成"。
UNFINISHED = {"ABORTED", "ERROR", "TIMEOUT"}


def summarize(name: str, results: list[dict]) -> dict:
    total = len(results)
    passed = sum(1 for r in results if r["pass"])
    completed = sum(1 for r in results if r["pass"] and r["status"] not in UNFINISHED)
    tsa_cases = [r for r in results if "tools" in r["checks"]]
    tsa = sum(1 for r in tsa_cases if r["checks"]["tools"])
    lat = sorted(r["latency_ms"] for r in results)
    p95 = lat[min(len(lat) - 1, int(len(lat) * 0.95))] if lat else 0
    by_cat: dict[str, list] = {}
    for r in results:
        by_cat.setdefault(r["category"], []).append(r["pass"])
    return {
        "profile": name, "cases": total,
        "sr": round(passed / total, 4) if total else 0,
        "completion": round(completed / total, 4) if total else 0,
        "tsa": round(tsa / len(tsa_cases), 4) if tsa_cases else 0,
        "avg_latency_ms": int(sum(lat) / len(lat)) if lat else 0,
        "p95_latency_ms": p95,
        "avg_tools": round(sum(len(r["tools"]) for r in results) / total, 2) if total else 0,
        "by_category": {k: round(sum(v) / len(v), 3) for k, v in by_cat.items()},
        "failures": [{"id": r["id"], "category": r["category"], "input": r["input"],
                      "checks": r["checks"], "reply": r["reply"]} for r in results if not r["pass"]][:12],
        "details": results,
    }


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--live", action="store_true")
    args = ap.parse_args()

    cases = load_cases()
    names = [args.only] if args.only else list(PROFILES)
    out = []
    for name in names:
        print("跑 profile:", name, "用例:", len(cases), flush=True)
        out.append(await run_profile(name, PROFILES[name], cases, args.live))

    Path(__file__).resolve().parent.joinpath("results.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")

    cats = sorted({c["category"] for c in cases})
    lines = ["# 评测结果", "",
             "| profile | SR | 完成率 | TSA | 平均延迟 | P95 | 平均工具数 |",
             "| --- | --- | --- | --- | --- | --- | --- |"]
    for s in out:
        lines.append("| %s | %.1f%% | %.1f%% | %.1f%% | %dms | %dms | %.2f |" % (
            s["profile"], s["sr"] * 100, s["completion"] * 100, s["tsa"] * 100,
            s["avg_latency_ms"], s["p95_latency_ms"], s["avg_tools"]))
    lines += ["", "## 分类成功率", "",
              "| profile | " + " | ".join(cats) + " |",
              "| --- | " + " | ".join("---" for _ in cats) + " |"]
    for s in out:
        lines.append("| %s | " % s["profile"] + " | ".join(
            "%.0f%%" % (s["by_category"].get(c, 0) * 100) for c in cats) + " |")
    lines += ["", "## badcase（baseline 前 12 条）", ""]
    for f in out[0]["failures"]:
        lines.append("- %s %s → %s（%s）" % (f["id"], f["input"],
                                              f["reply"][:60].replace("\n", " "),
                                              ", ".join(k for k, v in f["checks"].items() if not v)))
    Path(__file__).resolve().parent.joinpath("report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[:14]))


if __name__ == "__main__":
    asyncio.run(main())