"""调 Java 的唯一入口：服务令牌 + X-On-Behalf-Of + 幂等键 + 错误分类。

三条硬约束（设计文档 2.1）：
  1. Agent 不直连 MySQL，一切走 REST；
  2. 身份只来自已验签的 user JWT，绝不来自请求体；
  3. 重试必须复用同一个幂等键，否则「重试」等于「重复下单」。
"""
from __future__ import annotations

import asyncio
import random
import time

import httpx

from config import FAULT_RATE, INTERNAL_SECRET, JAVA_BASE, TOOL_TIMEOUT

ERROR_NAME = {
    40001: "INVALID_TRANSITION",
    40002: "INVALID_ARG",
    40101: "UNAUTHORIZED",
    40301: "FORBIDDEN",
    40401: "NOT_FOUND",
    40901: "VERSION_CONFLICT",
    40902: "IDEM_IN_FLIGHT",
    42901: "RATE_LIMITED",
    50001: "UPSTREAM_ERROR",
}

# 只有这些才算「可重试」：换一次网络就可能好，且业务上是安全的
RETRYABLE_CODES = {40902, 42901, 50001}


class JavaClient:
    def __init__(self) -> None:
        self._token: str | None = None
        self._token_exp: float = 0.0
        self._client = httpx.AsyncClient(base_url=JAVA_BASE, timeout=TOOL_TIMEOUT)

    async def close(self) -> None:
        await self._client.aclose()

    async def _service_token(self) -> str:
        # 5 分钟令牌，提前 30s 换新，避免边界上刚好过期
        if self._token and time.time() < self._token_exp - 30:
            return self._token
        r = await self._client.post("/internal/token",
                                    headers={"X-Service-Secret": INTERNAL_SECRET}, timeout=5.0)
        r.raise_for_status()
        body = r.json()
        if body.get("code") != 0:
            raise RuntimeError("签发服务令牌失败: " + str(body))
        self._token = body["data"]["token"]
        self._token_exp = time.time() + int(body["data"].get("expiresIn", 300))
        return self._token

    async def request(self, method: str, path: str, *, user_id: int, turn_id: str,
                      params: dict | None = None, body: dict | None = None,
                      idem_key: str | None = None) -> dict:
        """返回统一信封 {code, message, data}；HTTP 层异常也折算成同一形状。"""
        headers = {
            "Authorization": "Bearer " + await self._service_token(),
            "X-On-Behalf-Of": str(user_id),
            "X-Turn-Id": turn_id,
        }
        if idem_key:
            headers["Idempotency-Key"] = idem_key

        attempts = 2
        last_err: str = ""
        for attempt in range(attempts):
            t0 = time.perf_counter()
            try:
                r = await self._client.request(method, path, params=params, json=body, headers=headers)
                latency = int((time.perf_counter() - t0) * 1000)
                # 故障注入：响应已经回来之前就"丢了"——业务可能已提交，客户端却只看到超时。
                # 只在第一次尝试注入，第二次一定拿真实响应；这样重复与否完全取决于重试有没有复用幂等键。
                if FAULT_RATE > 0 and attempt == 0 and random.random() < FAULT_RATE:
                    raise httpx.ReadTimeout("injected: response lost after commit")
                data = r.json()
                data["_latency_ms"] = latency
                data["_retried"] = attempt
                if r.status_code >= 500 and attempt == 0:
                    last_err = "upstream " + str(r.status_code)
                    await asyncio.sleep(0.3)
                    continue
                return data
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = type(e).__name__
                # 超时/断连时业务可能已成功：必须用同一个幂等键重试
                if attempt == 0 and idem_key:
                    await asyncio.sleep(0.3)
                    continue
                if attempt == 0:
                    await asyncio.sleep(0.3)
                    continue
                break
        return {"code": 50001, "message": "上游不可达: " + last_err, "data": None, "_latency_ms": 0}


def classify(envelope: dict) -> dict:
    """把 Java 的 R 信封翻译成给模型看的错误对象（机器可读 + 可行动）。"""
    code = envelope.get("code", 50001)
    return {
        "code": ERROR_NAME.get(code, "UPSTREAM_ERROR"),
        "http_code": code,
        "message": envelope.get("message") or "调用失败",
        "retryable": code in RETRYABLE_CODES,
        "data": envelope.get("data"),
    }


java = JavaClient()
