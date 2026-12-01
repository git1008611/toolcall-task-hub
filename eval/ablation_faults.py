"""针对性消融：用故障注入测「第 0 层校验」和「幂等」到底值多少钱。

主评测里 E1/E2 没有差异，是因为确定性 mock 不会犯错；
只有注入真实故障，这两层防线才会显形。这个脚本就是在做这件事。

用法：py -3.11 eval/ablation_faults.py
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx

API = "http://localhost:8080"
ROOT = Path(__file__).resolve().parent.parent
AGENT_DIR = ROOT / "agent"
CASES = Path(__file__).resolve().parent / "cases.jsonl"


def cleanup() -> None:
    java = os.environ.get("JAVA17", r"D:/jdk-17.0.18/bin/java")
    conn = os.path.expanduser(r"~/.m2/repository/com/mysql/mysql-connector-j/8.0.33/mysql-connector-j-8.0.33.jar")
    subprocess.run([java, "-cp", conn, "scripts/CleanupEval.java"], timeout=60,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def wait_health(cli: httpx.AsyncClient, port: int) -> bool:
    for _ in range(60):
        try:
            if (await cli.get("http://127.0.0.1:%d/health" % port, timeout=1.0)).status_code == 200:
                return True
        except Exception:
            pass
        await asyncio.sleep(0.4)
    return False


async def run_validator_profile(name: str, env_extra: dict, port: int, cases: list[dict]) -> dict:
    cleanup()
    env = {**os.environ, **env_extra, "LLM_MODE": "mock", "FAULT_INJECT": "1", "RATE_LIMIT_PER_MIN": "10000"}
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--port", str(port)],
                            cwd=str(AGENT_DIR), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rows = []
    try:
        async with httpx.AsyncClient(timeout=30) as cli:
            assert await wait_health(cli, port), "agent 启动失败"
            token = (await cli.post(API + "/api/auth/login",
                                    json={"username": "zhangsan", "password": "123456"})).json()["data"]["token"]
            for c in cases:
                case = json.loads(json.dumps(c).replace("{T}", "故障" + c["id"] + str(int(time.time() * 1000) % 100000)))
                body = {"title": case["setup"]["create"]["title"]} if case.get("setup") else None
                if body:
                    await cli.post(API + "/api/tasks", json=body,
                                   headers={"Authorization": "Bearer " + token})
                r = await cli.post("http://127.0.0.1:%d/chat" % port, timeout=60,
                                   json={"message": case["input"], "sessionId": "abl-" + case["id"] + str(time.time())},
                                   headers={"Authorization": "Bearer " + token})
                steps = ((r.json().get("data") or {}).get("steps")) or []
                rows.append({"id": case["id"], "steps": steps})
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()

    local_errors = 0
    upstream_errors = 0
    local_latency = []
    upstream_latency = []
    for row in rows:
        for s in row["steps"]:
            code = s.get("error_code")
            if not code:
                continue
            # 本地拦截：0ms 且带 hint；上游拦截：有真实 HTTP 延迟
            if s.get("latency_ms", 0) == 0:
                local_errors += 1
                local_latency.append(s.get("latency_ms", 0))
            else:
                upstream_errors += 1
                upstream_latency.append(s.get("latency_ms", 0))
    return {"profile": name, "turns": len(rows), "local_blocked": local_errors,
            "upstream_blocked": upstream_errors,
            "local_avg_ms": int(sum(local_latency) / len(local_latency)) if local_latency else 0,
            "upstream_avg_ms": int(sum(upstream_latency) / len(upstream_latency)) if upstream_latency else 0}


async def idem_experiment() -> dict:
    """同一个 Idempotency-Key 重复提交 vs 不带 key 重复提交 —— 工程上「重试」与「重复下单」的分界线。"""
    async with httpx.AsyncClient(timeout=30) as cli:
        token = (await cli.post(API + "/api/auth/login",
                                json={"username": "zhangsan", "password": "123456"})).json()["data"]["token"]
        h = {"Authorization": "Bearer " + token}
        stamp = int(time.time() * 1000)
        title_a = "幂等实验_" + str(stamp)
        key = "abl-" + str(stamp)
        body = {"title": title_a, "priority": "MEDIUM"}
        r1 = await cli.post(API + "/api/tasks", json=body, headers={**h, "Idempotency-Key": key})
        r2 = await cli.post(API + "/api/tasks", json=body, headers={**h, "Idempotency-Key": key})
        same_id = (r1.json()["data"]["id"] == r2.json()["data"]["id"])
        dedup = bool(r2.json()["data"].get("deduplicated"))
        cnt = (await cli.get(API + "/api/tasks", params={"keyword": title_a}, headers=h)).json()["data"]["total"]

        title_b = "无幂等实验_" + str(stamp)
        body_b = {"title": title_b, "priority": "MEDIUM"}
        await cli.post(API + "/api/tasks", json=body_b, headers=h)
        await cli.post(API + "/api/tasks", json=body_b, headers=h)
        cnt_b = (await cli.get(API + "/api/tasks", params={"keyword": title_b}, headers=h)).json()["data"]["total"]
        return {"with_key_tasks": cnt, "without_key_tasks": cnt_b,
                "same_id": same_id, "deduplicated_flag": dedup}


async def main() -> None:
    cases = [json.loads(x) for x in CASES.read_text(encoding="utf-8").splitlines() if x.strip()]
    create_cases = [c for c in cases if c["category"] == "create"]

    on = await run_validator_profile("validator_on", {}, 8040, create_cases)
    off = await run_validator_profile("validator_off", {"ABLATION_VALIDATOR": "off"}, 8041, create_cases)
    idem = await idem_experiment()

    out = {"validator": [on, off], "idempotency": idem}
    Path(__file__).resolve().parent.joinpath("ablation.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")

    md = ["", "## 针对性消融（故障注入）", "",
          "| 指标 | 校验开 | 校验关 |", "| --- | --- | --- |",
          "| 被拦下的错误次数 | %d | %d |" % (on["local_blocked"] + on["upstream_blocked"],
                                              off["local_blocked"] + off["upstream_blocked"]),
          "| 本地拦截（0 次 HTTP） | %d | %d |" % (on["local_blocked"], off["local_blocked"]),
          "| 打到后端才失败 | %d | %d |" % (on["upstream_blocked"], off["upstream_blocked"]),
          "| 拦截平均耗时 | %dms | %dms |" % (on["local_avg_ms"] or on["upstream_avg_ms"],
                                              off["upstream_avg_ms"]),
          "",
          "## 幂等实验", "",
          "| 场景 | 落库任务数 |", "| --- | --- |",
          "| 同 Idempotency-Key 提交两次 | %d |" % idem["with_key_tasks"],
          "| 不带 key 提交两次 | %d |" % idem["without_key_tasks"],
          "", "同 key 两次返回同一 id：%s；第二次带 deduplicated 标记：%s" % (
              idem["same_id"], idem["deduplicated_flag"]), ""]
    Path(__file__).resolve().parent.joinpath("report.md").open("a", encoding="utf-8").write("\n".join(md))
    print("\n".join(md))


if __name__ == "__main__":
    asyncio.run(main())
