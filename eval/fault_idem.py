"""E2 故障注入消融：写库成功、响应丢失时，幂等键能不能挡住重复创建。

用法：
    py -3.11 eval/fault_idem.py            # 默认 rate=0.5, n=12
    py -3.11 eval/fault_idem.py --rate 0.3 --n 20

做法：起一个 FAULT_RATE=<rate> 的临时 Agent 实例（端口 8040/8041，不占用 8000），
连发 n 条不同标题的创建指令。注入点在「响应回到客户端之前」——业务已经提交，
客户端只看到超时，于是拿同一个幂等键重试一次（见 agent/java_client.py 的 request）。

对照：
    开幂等：重试复用同一个 Idempotency-Key → 后端回放 deduplicated → 落库仍是 n 条
    关幂等（ABLATION_IDEM=off）：重试没有键 → 每一次注入都多出一条 → 落库 > n 条

结论只对 mock 模式成立（注入在 Java 客户端层，与模型无关）。
"""
from __future__ import annotations

import argparse
import asyncio
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx

API = "http://localhost:8080"
AGENT_DIR = Path(__file__).resolve().parent.parent / "agent"


def cleanup() -> None:
    """删掉非种子任务（id > 12）与幂等台账，保证两轮对照从同一起点开始。"""
    java = os.environ.get("JAVA17", r"D:/jdk-17.0.18/bin/java")
    conn = os.path.expanduser(
        r"~/.m2/repository/com/mysql/mysql-connector-j/8.0.33/mysql-connector-j-8.0.33.jar")
    try:
        subprocess.run([java, "-cp", conn, "scripts/CleanupEval.java"], timeout=90,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as e:
        print("清场失败（继续）:", e)


async def wait_health(cli: httpx.AsyncClient, port: int, timeout: float = 40) -> bool:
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


async def login(cli: httpx.AsyncClient, username: str) -> str:
    r = await cli.post(API + "/api/auth/login", json={"username": username, "password": "123456"})
    return r.json()["data"]["token"]


async def run_round(name: str, port: int, env_extra: dict, n: int, rate: float, tag: str) -> dict:
    cleanup()
    env = {**os.environ, **env_extra, "LLM_MODE": "mock", "FAULT_RATE": str(rate),
           "RATE_LIMIT_PER_MIN": "10000"}
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--port", str(port)],
                            cwd=str(AGENT_DIR), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    statuses: dict[str, int] = {}
    latencies: list[int] = []
    try:
        async with httpx.AsyncClient(timeout=60) as cli:
            if not await wait_health(cli, port):
                raise RuntimeError("agent 未能在端口 %d 启动" % port)
            token = await login(cli, "zhangsan")
            for i in range(n):
                t0 = time.perf_counter()
                r = await cli.post("http://127.0.0.1:%d/chat" % port,
                                   json={"message": "帮我创建一个任务：%s%02d，明天截止" % (tag, i),
                                         "sessionId": "%s-%02d" % (name, i)},
                                   headers={"Authorization": "Bearer " + token})
                latencies.append(int((time.perf_counter() - t0) * 1000))
                d = (r.json() or {}).get("data") or {}
                st = d.get("status") or "ERROR"
                statuses[st] = statuses.get(st, 0) + 1
            admin = await login(cli, "admin")
            q = await cli.get(API + "/api/tasks", params={"keyword": tag, "size": 200},
                              headers={"Authorization": "Bearer " + admin})
            rows = ((q.json().get("data") or {}).get("total")) or 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
    return {"round": name, "statuses": statuses, "rows": rows, "n": n,
            "avg_ms": int(sum(latencies) / len(latencies)) if latencies else 0}


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rate", type=float, default=0.5)
    ap.add_argument("--n", type=int, default=12)
    args = ap.parse_args()
    tag = "fault" + str(int(time.time() * 1000) % 100000)

    on = await run_round("idem_on", 8040, {}, args.n, args.rate, tag + "A")
    off = await run_round("idem_off", 8041, {"ABLATION_IDEM": "off"}, args.n, args.rate, tag + "B")

    print("\n故障注入 rate=%.2f n=%d（注入点：Java 客户端收到响应之前，业务已提交）" % (args.rate, args.n))
    print("| 场景 | 请求数 | 落库条数 | 重复 | 响应状态 | 平均耗时 |")
    print("| --- | --- | --- | --- | --- | --- |")
    for r in (on, off):
        print("| %s | %d | %d | %+d | %s | %dms |" % (
            r["round"], r["n"], r["rows"], r["rows"] - r["n"],
            ", ".join("%s×%d" % (k, v) for k, v in r["statuses"].items()), r["avg_ms"]))

    ok = True
    if on["rows"] != args.n:
        print("FAIL 开幂等：期望落库 %d 条，实际 %d 条" % (args.n, on["rows"]))
        ok = False
    if off["rows"] <= args.n:
        print("FAIL 关幂等：注入没有产生重复（期望 > %d 条，实际 %d 条）" % (args.n, off["rows"]))
        ok = False
    print("\n" + ("==== E2 故障注入消融通过：开幂等 %d 条 / 关幂等 %d 条 ====" % (on["rows"], off["rows"])
                   if ok else "==== 未通过 ===="))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    asyncio.run(main())
