"""会话记忆：Redis 优先，连不上时退化为进程内字典（保证 demo 可跑）。

只存指针不存正文（设计文档 4.7）：
  messages  最近 12 条消息
  last_task 最近操作/创建的任务 -> 支撑「刚才那个」
  last_list 上次查询结果 -> 支撑「第二个」
  prefs     用户偏好副本（源头在 MySQL）
"""
from __future__ import annotations

import json
import time

from config import REDIS_HOST, REDIS_PORT, SESSION_TTL

MAX_MESSAGES = 12


class SessionStore:
    def __init__(self) -> None:
        self._redis = None
        self._mem: dict[str, tuple[dict, float]] = {}
        self.backend = "memory"

    async def connect(self) -> None:
        try:
            import redis.asyncio as aioredis
            client = aioredis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True,
                                    socket_connect_timeout=1.5)
            await client.ping()
            self._redis = client
            self.backend = "redis"
        except Exception:
            self._redis = None
            self.backend = "memory"

    # 会话键按用户隔离：session:{uid}:{sid}。
    # 早期只按 sid 存，任何人拿到别人的 sid 就能读/覆盖对方会话；现在身份先于键。
    @staticmethod
    def _session_key(user_id: int, sid: str) -> str:
        return "session:" + str(user_id) + ":" + sid

    @staticmethod
    def _pending_key(user_id: int, sid: str, token: str) -> str:
        return "pending:" + str(user_id) + ":" + sid + ":" + token

    async def get(self, user_id: int, sid: str) -> dict:
        empty = {"messages": [], "summary": "", "last_task": None, "last_list": [], "prefs": {}}
        key = self._session_key(user_id, sid)
        if self._redis is not None:
            try:
                raw = await self._redis.get(key)
                if raw:
                    await self._redis.expire(key, SESSION_TTL)
                    return {**empty, **json.loads(raw)}
                return empty
            except Exception:
                self._redis = None
                self.backend = "memory"
        item = self._mem.get(key)
        if item and item[1] > time.time():
            return {**empty, **item[0]}
        return empty

    async def save(self, user_id: int, sid: str, session: dict) -> None:
        payload = {**session, "messages": session.get("messages", [])[-MAX_MESSAGES:]}
        key = self._session_key(user_id, sid)
        if self._redis is not None:
            try:
                await self._redis.setex(key, SESSION_TTL, json.dumps(payload, ensure_ascii=False))
                return
            except Exception:
                self._redis = None
                self.backend = "memory"
        self._mem[key] = (payload, time.time() + SESSION_TTL)

    async def put_pending(self, user_id: int, sid: str, token: str, data: dict, ttl: int = 120) -> None:
        key = self._pending_key(user_id, sid, token)
        if self._redis is not None:
            try:
                await self._redis.setex(key, ttl, json.dumps(data, ensure_ascii=False))
                return
            except Exception:
                self._redis = None
        self._mem[key] = (data, time.time() + ttl)

    async def take_pending(self, user_id: int, sid: str, token: str) -> dict | None:
        key = self._pending_key(user_id, sid, token)
        if self._redis is not None:
            try:
                raw = await self._redis.get(key)
                if raw:
                    await self._redis.delete(key)   # 一次性：用过即焚
                    return json.loads(raw)
                return None
            except Exception:
                self._redis = None
        item = self._mem.pop(key, None)
        if item and item[1] > time.time():
            return item[0]
        return None


store = SessionStore()
