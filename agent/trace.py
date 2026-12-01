"""一次对话的可观测记录：steps 是前端折叠面板的数据源，也是评测的原始数据。"""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid


_report_tasks: set = set()


async def report_turn(payload: dict, user_id: int, turn_id: str, model: str) -> None:
    """异步上报 trace 到 Java（失败只记日志，绝不影响用户这一次回答）。"""
    try:
        from java_client import java
        body = {
            "turnId": payload["turn_id"],
            "sessionId": payload.get("session_id"),
            "userId": user_id,
            "userInput": payload.get("input"),
            "model": model,
            "iterations": payload.get("iterations"),
            "toolCallCnt": len(payload.get("steps") or []),
            "promptTokens": payload.get("usage", {}).get("prompt_tokens"),
            "completionTokens": payload.get("usage", {}).get("completion_tokens"),
            "status": payload.get("status"),
            "errorCode": payload.get("error_code"),
            "latencyMs": payload.get("latency_ms"),
            "toolCalls": [
                {
                    "seq": s["seq"],
                    "toolName": s["tool"],
                    "toolCallId": None,
                    "argsJson": json.dumps(s.get("args") or {}, ensure_ascii=False)[:2000],
                    "resultJson": json.dumps(s.get("_result") or {}, ensure_ascii=False)[:2000],
                    "ok": s.get("status") == "ok",
                    "errorCode": s.get("error_code"),
                    "retryCount": s.get("retried") or 0,
                    "idemKey": s.get("_idem_key"),
                    "latencyMs": s.get("latency_ms"),
                }
                for s in (payload.get("_raw_steps") or [])
            ],
        }
        env = await java.request("POST", "/internal/turns", user_id=user_id, turn_id=turn_id, body=body)
        if env.get("code") not in (0, None):
            logging.getLogger("agent.trace").warning("trace 上报被拒: %s", env)
    except Exception as e:  # 上报永远不能影响用户这一轮回答
        logging.getLogger("agent.trace").warning("trace 上报异常: %s", e)


def fire_report(payload: dict, user_id: int, model: str, raw_steps: list, session_id: str) -> None:
    payload = {**payload, "session_id": session_id, "_raw_steps": raw_steps}
    task = asyncio.create_task(report_turn(payload, user_id, payload["turn_id"], model))
    _report_tasks.add(task)
    task.add_done_callback(_report_tasks.discard)


class Turn:
    def __init__(self, user_id: int, session_id: str, text: str):
        self.turn_id = "t_" + uuid.uuid4().hex[:12]
        self.user_id = user_id
        self.session_id = session_id
        self.input = text
        self.steps: list[dict] = []
        self.iterations = 0
        self.tool_calls = 0
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.status = "OK"
        self.error_code: str | None = None
        self._start = time.perf_counter()

    def elapsed(self) -> float:
        return time.perf_counter() - self._start

    def add_step(self, tool: str, args: dict, status: str, latency_ms: int,
                 summary: str = "", error_code: str | None = None, retried: int = 0,
                 deduplicated: bool = False, result: dict | None = None,
                 idem_key: str | None = None) -> None:
        self.tool_calls += 1
        self.steps.append({
            "seq": len(self.steps) + 1,
            "type": "tool_call",
            "tool": tool,
            "args": args,
            "status": status,                # ok | error | blocked | deduplicated
            "latency_ms": latency_ms,
            "summary": summary,
            "error_code": error_code,
            "retried": retried,
            "deduplicated": deduplicated,
            "_result": result,               # 仅用于上报 trace，不返回给前端
            "_idem_key": idem_key,
        })

    def add_usage(self, usage: dict | None) -> None:
        if not usage:
            return
        self.prompt_tokens += int(usage.get("prompt_tokens") or 0)
        self.completion_tokens += int(usage.get("completion_tokens") or 0)

    def finish(self, status: str, reply: str, error_code: str | None = None) -> dict:
        self.status = status
        self.error_code = error_code
        public_steps = [{k: v for k, v in s.items() if not k.startswith("_")} for s in self.steps]
        return {
            "turn_id": self.turn_id,
            "reply": reply,
            "steps": public_steps,
            "iterations": self.iterations,
            "status": status,
            "error_code": error_code,
            "latency_ms": int(self.elapsed() * 1000),
            "usage": {"prompt_tokens": self.prompt_tokens, "completion_tokens": self.completion_tokens},
        }
