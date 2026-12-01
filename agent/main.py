"""FastAPI 入口：/chat /health /sessions/{id}。

身份链路：前端带 user JWT → Agent 自己验签（不信任请求体）→ 用服务令牌 + X-On-Behalf-Of 代调 Java。
"""
from __future__ import annotations

import logging
import time
import uuid
from collections import defaultdict, deque
from datetime import date

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from auth import verify_user_token
import config as cfg
from config import LLM_MODE, USER_JWT_SECRET, llm_mode
from java_client import java
from loop import run_turn
from memory import store

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("agent")

app = FastAPI(title="ToolCall Task Hub Agent", version="1.0.0")

# 配额保护（设计值 10 次/分钟，可用 env 调整；评测/联调会放宽）
RATE_LIMIT_PER_MIN = cfg.RATE_LIMIT_PER_MIN
_hits: dict[int, deque] = defaultdict(deque)


def _auth_user(authorization: str | None) -> int:
    """验签 user JWT 并取出用户 id；身份只来自令牌，绝不来自请求体。"""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="缺少 user 令牌")
    try:
        payload = verify_user_token(authorization[7:], USER_JWT_SECRET)
    except ValueError as e:
        raise HTTPException(status_code=401, detail=str(e))
    try:
        return int(payload["sub"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=401, detail="令牌缺少用户标识")


def _check_session_ns(user_id: int, sid: str) -> None:
    """前端会话 id 固定为 web-{uid}：别人拿这个 id 直接 403，且不泄露会话是否存在。"""
    if sid.startswith("web-"):
        suffix = sid[4:]
        # 只有 web-{数字} 是「某个用户的会话命名空间」；web-anon 之类的自定义后缀不与别人冲突
        if suffix.isdigit() and int(suffix) != user_id:
            raise HTTPException(status_code=403, detail="无权访问该会话")


def _rate_ok(user_id: int) -> bool:
    now = time.time()
    q = _hits[user_id]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE_LIMIT_PER_MIN:
        return False
    q.append(now)
    return True
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"], allow_headers=["*"],
)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    sessionId: str = Field(default="default", max_length=40)
    confirmToken: str | None = None


@app.on_event("startup")
async def _startup() -> None:
    await store.connect()
    log.info("agent ready: llm_mode=%s, session_backend=%s", llm_mode(), store.backend)


@app.on_event("shutdown")
async def _shutdown() -> None:
    await java.close()


@app.get("/health")
async def health() -> dict:
    return {"ok": True, "llm_mode": llm_mode(), "llm_mode_cfg": LLM_MODE,
            "session_backend": store.backend, "today": date.today().isoformat()}


@app.get("/sessions/{sid}")
async def get_session(sid: str, authorization: str | None = Header(default=None)) -> dict:
    # 会话里有 last_task/last_list，等价于「这个用户最近看了什么」，必须带 user 令牌
    user_id = _auth_user(authorization)
    _check_session_ns(user_id, sid)
    s = await store.get(user_id, sid)
    owner = s.get("owner_user_id")
    if owner is not None and int(owner) != user_id:
        raise HTTPException(status_code=404, detail="会话不存在")
    return {"code": 0, "data": {"last_task": s.get("last_task"), "last_list": s.get("last_list"),
                                "messages": len(s.get("messages") or [])}}


@app.post("/chat")
async def chat(req: ChatRequest, authorization: str | None = Header(default=None)) -> dict:
    user_id = _auth_user(authorization)
    _check_session_ns(user_id, req.sessionId)
    if not _rate_ok(user_id):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试（每分钟 10 次）")
    # 身份确定后，再用服务令牌代取用户资料与偏好（Agent 不直连 DB）
    me = await java.request("GET", "/api/me", user_id=user_id, turn_id="t_profile")
    if me.get("code") != 0:
        raise HTTPException(status_code=401, detail="用户不可用: " + str(me.get("message")))

    prof = me["data"]
    user = {"id": prof["id"], "displayName": prof.get("displayName"), "role": prof.get("role")}
    # 键已按 uid 隔离；owner_user_id 是第二道防线（也便于排查历史脏数据）
    session = await store.get(user_id, req.sessionId)
    owner = session.get("owner_user_id")
    if owner is not None and int(owner) != user_id:
        raise HTTPException(status_code=403, detail="无权访问该会话")
    session["owner_user_id"] = user_id
    session["prefs"] = prof.get("preferences") or {}
    await store.save(user_id, req.sessionId, session)

    try:
        result = await run_turn(user, req.sessionId, req.message, req.confirmToken)
    except Exception:  # 兜底：任何未预期异常都不该把 /chat 变成裸 500（同批结果与前端状态会一起丢）
        log.exception("run_turn 未捕获异常")
        turn_id = "t_" + uuid.uuid4().hex[:12]
        result = {"turn_id": turn_id, "reply": "服务内部错误，本轮没有执行完成，请稍后再试。",
                  "steps": [], "iterations": 0, "status": "ERROR",
                  "error_code": "INTERNAL_ERROR", "latency_ms": 0,
                  "usage": {"prompt_tokens": 0, "completion_tokens": 0}}
    return {"code": 0, "message": "ok", "data": result, "requestId": "req_" + result["turn_id"]}