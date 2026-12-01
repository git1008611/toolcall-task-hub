"""Function Calling 主循环 + execute_tool 九步（设计文档 4.3）。

三道闸防死循环：迭代数、工具总数、墙钟。
第 ④ 步重复调用检测挡「模型反复调同一个工具」这种最常见的自旋。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import uuid

import httpx
from dataclasses import dataclass, field
from datetime import date

from config import (IDEM_ENABLED, LLM_MODEL, MAX_ITER, MAX_TOOL_CALLS, MEMORY_ENABLED,
                    RESULT_MAX_BYTES, TURN_DEADLINE, VALIDATOR_ENABLED)
from llm import get_llm
from memory import store
from prompt import build_system
from tools import schemas
from tools.registry import ALLOWED_NAMES, TOOLS, needs_confirm
from trace import Turn, fire_report
from validator import validate_args

def _end(turn: Turn, status: str, reply: str, code: str | None = None) -> dict:
    """统一出口：先组装 payload，再异步上报 trace（上报失败不影响回答）。"""
    payload = turn.finish(status, reply, code)
    payload["input"] = turn.input          # 只用于 trace 上报，不返回给前端
    fire_report(payload, turn.user_id, LLM_MODEL, turn.steps, turn.session_id)
    return payload


WRITE_TOOLS = {"create_task", "update_task_status", "assign_task", "send_reminder"}

log = logging.getLogger("agent.loop")

FALLBACK_TIMEOUT = "这个请求处理超时了，建议把问题拆小一点再试。"
FALLBACK_TOO_MANY = "这一步需要的操作太多了，我先停下。可以分批告诉我要做什么。"
FALLBACK_LOOP = "我绕了几个圈子还是没完成，换个说法试试，或者告诉我更具体的任务名。"


@dataclass
class TurnCtx:
    user_id: int
    turn_id: str
    session_id: str
    today: date
    last_task: dict | None = None
    last_list: list = field(default_factory=list)
    idem_key: str | None = None
    # 已确认的 (tool, args) 集合：确认只豁免「被确认的那一个调用」，不是整轮通行证
    confirmed: set[str] = field(default_factory=set)


def _call_sig(tool: str, args: dict) -> str:
    """确认门的调用指纹：同一 turn 里只有参数完全一致的调用才继承这次确认。"""
    canonical = json.dumps(args, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return tool + ":" + canonical


def make_idem_key(user_id: int, turn_id: str, tool: str, args: dict) -> str:
    """sha256(user | turn | tool | canonical_args)[:32]。

    必须带 turn 维度：只按 user|tool|args 的话，用户 10 分钟内重复说同一句话
    会被后端判成「同一请求」直接回放，用户以为又建了一条、实际没有。
    同一 turn 内的网络重试仍然复用同一个键（ctx.idem_key 只算一次），幂等语义不丢。
    """
    canonical = json.dumps(args, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    raw = str(user_id) + "|" + str(turn_id) + "|" + tool + "|" + canonical
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


async def run_turn(user: dict, session_id: str, text: str, confirm_token: str | None = None) -> dict:
    turn = Turn(user["id"], session_id, text)
    session = (await store.get(user["id"], session_id) if MEMORY_ENABLED
               else {"messages": [], "last_task": None, "last_list": [], "prefs": {}})
    ctx = TurnCtx(user_id=user["id"], turn_id=turn.turn_id, session_id=session_id,
                  today=date.today(), last_task=session.get("last_task"),
                  last_list=session.get("last_list") or [])

    messages: list[dict] = [{"role": "system", "content": build_system(user, ctx.today, session)}]
    messages.extend(session.get("messages") or [])
    messages.append({"role": "user", "content": text})

    # 确认卡回传：先执行被挂起的那个调用（参数以服务端存下的为准，防止被换包），再交给模型总结
    if confirm_token:
        pending = await store.take_pending(user["id"], session_id, confirm_token)
        if not pending:
            return _end(turn, "ERROR", "确认已过期或不存在，请重新发起这个操作。", "CONFIRM_EXPIRED")
        tc = {"id": "confirm_" + confirm_token[:8], "type": "function",
              "function": {"name": pending["tool"], "arguments": json.dumps(pending["args"], ensure_ascii=False)}}
        messages.append({"role": "assistant", "content": None, "tool_calls": [tc]})
        # 只放行这一个 (tool,args)；本 turn 后续其它 CLOSED/CANCELLED 仍要用户确认
        ctx.confirmed.add(_call_sig(pending["tool"], pending["args"]))
        result, _ = await execute_tool(tc, ctx, seen={}, turn=turn)
        messages.append({"role": "tool", "tool_call_id": tc["id"],
                         "content": json.dumps(result, ensure_ascii=False)})

    seen: dict[str, dict] = {}
    llm = get_llm()

    for _ in range(MAX_ITER):
        if turn.elapsed() > TURN_DEADLINE:
            await _persist(session_id, session, messages, ctx)
            return _end(turn, "TIMEOUT", FALLBACK_TIMEOUT, "TURN_TIMEOUT")

        try:
            reply = await llm.chat(messages, schemas.ALL_SCHEMAS)
        except Exception as e:  # LLM 侧异常：不重试整轮，直接兜底
            await _persist(session_id, session, messages, ctx)
            return _end(turn, "ERROR", "模型服务暂时不可用，请稍后再试。", "LLM_ERROR:" + type(e).__name__)

        turn.iterations += 1
        turn.add_usage(reply.usage)

        assistant_msg: dict = {"role": "assistant", "content": reply.content or ""}
        if reply.tool_calls:
            assistant_msg["tool_calls"] = reply.tool_calls
        messages.append(assistant_msg)

        if not reply.tool_calls:
            await _persist(session_id, session, messages, ctx)
            return _end(turn, "OK", reply.content or "")

        if turn.tool_calls + len(reply.tool_calls) > MAX_TOOL_CALLS:
            await _persist(session_id, session, messages, ctx)
            return _end(turn, "ABORTED", FALLBACK_TOO_MANY, "TOO_MANY_TOOL_CALLS")

        # 同一批 tool_call 互不依赖 → 并发执行；下一批才由模型决定
        # return_exceptions 只是第二道保险（execute_tool 内部已把所有 handler 异常兜成结构化错误）
        batch_start = len(turn.steps)
        slot = {"used": 0, "deferred": 0}
        gathered = await asyncio.gather(
            *[execute_tool(tc, ctx, seen, turn, slot) for tc in reply.tool_calls],
            return_exceptions=True,
        )
        results: list[tuple[dict, dict | None]] = []
        for tc, item in zip(reply.tool_calls, gathered):
            if isinstance(item, BaseException):
                name = tc.get("function", {}).get("name", "?")
                log.warning("execute_tool 逃逸异常 %s: %r", name, item)
                err = {"ok": False, "error": {"code": "TOOL_ERROR",
                                              "message": "工具执行异常：" + type(item).__name__,
                                              "retryable": False}}
                turn.add_step(name, {}, "error", 0, "工具执行异常", "TOOL_ERROR")
                results.append((err, None))
            else:
                results.append(item)
        for tc, (result, _) in zip(reply.tool_calls, results):
            messages.append({"role": "tool", "tool_call_id": tc["id"],
                             "content": json.dumps(result, ensure_ascii=False)})

        # 确认门：本批出现待确认的调用就立刻停下，把 token 交给前端
        first = next(((result, confirm) for result, confirm in results if confirm), None)
        if first:
            first_result, first_confirm = first
            # 同批可能已经落地了别的写操作（例如「建 X + 关 Y」）：必须把成功摘要带出去，
            # 否则用户看到一张「关闭 Y」的确认卡，会以为 X 也没建。
            completed = [{"tool": s["tool"], "summary": s["summary"]}
                         for s in turn.steps[batch_start:] if s["status"] == "ok"]
            await _persist(session_id, session, messages, ctx)
            reply = first_result["error"]["preview"]
            if completed:
                reply += "\n本批已完成：" + "；".join(
                    c["tool"] + "：" + (c["summary"] or "成功") for c in completed) + "。"
            if slot["deferred"]:
                reply += ("\n（本批另有 " + str(slot["deferred"]) +
                          " 个高危操作未执行、也未进入等待状态，请先确认当前操作后再逐个发起。）")
            out = _end(turn, "NEED_CONFIRMATION", reply, "NEED_CONFIRMATION")
            out["confirmation"] = {"token": first_confirm["token"], "tool": first_confirm["tool"],
                                   "args": first_confirm["args"],
                                   "preview": first_result["error"]["preview"],
                                   "completed_steps": completed}
            return out

    await _persist(session_id, session, messages, ctx)
    return _end(turn, "ABORTED", FALLBACK_LOOP, "LOOP_LIMIT")


async def _persist(session_id: str, session: dict, messages: list[dict], ctx: TurnCtx) -> None:
    history = [m for m in messages if m.get("role") in ("user", "assistant") and m.get("content")]
    session["messages"] = history[-12:]
    session["last_task"] = ctx.last_task
    session["last_list"] = ctx.last_list
    session["owner_user_id"] = ctx.user_id
    await store.save(ctx.user_id, session_id, session)


def _clip_utf8(text: str, max_bytes: int) -> str:
    """按 UTF-8 **字节** 截断，且不把多字节字符切成半个（否则预览里会出现坏字符）。"""
    raw = text.encode("utf-8")
    if len(raw) <= max_bytes:
        return text
    cut = raw[:max(0, max_bytes)]
    while cut:
        try:
            return cut.decode("utf-8")
        except UnicodeDecodeError:
            cut = cut[:-1]
    return ""


def _preview_wrapper(payload: dict) -> dict:
    """兜底：外层始终是合法 JSON 且整体 <= RESULT_MAX_BYTES。

    旧实现是 raw[:2048]（按字符切 JSON 串），中文场景实测 6104 字节、
    且 preview 是一段断开的 JSON，模型只能瞎猜。"""
    raw = json.dumps(payload, ensure_ascii=False)
    preview = _clip_utf8(raw, max(RESULT_MAX_BYTES - 64, 32))
    while True:
        out = {"ok": bool(payload.get("ok", True)), "truncated": True, "preview": preview}
        if len(json.dumps(out, ensure_ascii=False).encode("utf-8")) <= RESULT_MAX_BYTES or not preview:
            return out
        preview = _clip_utf8(preview, max(int(len(preview.encode("utf-8")) * 0.9) - 1, 0))


def _truncate(payload: dict) -> dict:
    """超限时做**结构化**截断：优先砍列表长度，保留 ok/data 骨架。

    早期实现是直接截字符串（preview），结果模型看到的是一段无法解析的 JSON，
    连 total/items 都读不到 —— 这类"截断把语义截没了"的问题比超长更糟。"""
    def size(p: dict) -> int:
        return len(json.dumps(p, ensure_ascii=False).encode("utf-8"))

    if size(payload) <= RESULT_MAX_BYTES:
        return payload

    data = payload.get("data")
    if isinstance(data, dict):
        for key in ("items", "users", "toolCalls", "recentEvents"):
            lst = data.get(key)
            if isinstance(lst, list) and lst:
                shrink = dict(payload)
                shrink["truncated"] = True
                shrink["data"] = dict(data)
                while shrink["data"][key] and size(shrink) > RESULT_MAX_BYTES:
                    shrink["data"][key] = shrink["data"][key][:-1]
                if size(shrink) > RESULT_MAX_BYTES:
                    break
                # 列表变短后 count 必须跟着变，否则模型看到「count=30 实际 13 条」
                if key == "items" and "count" in shrink["data"]:
                    shrink["data"]["count"] = len(shrink["data"][key])
                shrink["meta"] = {**(payload.get("meta") or {}),
                                  "truncated_items": len(lst) - len(shrink["data"][key])}
                return shrink

    # 没有可收缩的列表（或列表砍光仍超限）：才退回字节级预览裁剪
    return _preview_wrapper(payload)


async def execute_tool(tc: dict, ctx: TurnCtx, seen: dict, turn: Turn,
                       confirm_slot: dict | None = None) -> tuple[dict, dict | None]:
    """九步：白名单 → Schema → 语义 → 去重 → 幂等 → 确认门 → 调 Java → 截断 → 记录。

    confirm_slot: 同一批 tool_call 共享的“确认名额”（只放 1 个 token），避免同批多个
    高危调用各自挂起、前端只认第一个 token、其余在 Redis 里变成 120s 孤儿。
    """
    name = tc.get("function", {}).get("name", "")
    raw_args = tc.get("function", {}).get("arguments") or "{}"

    # ① 工具名白名单
    if name not in TOOLS:
        err = {"ok": False, "error": {"code": "UNKNOWN_TOOL", "message": "未知工具 " + name,
                                      "allowed": ALLOWED_NAMES, "retryable": False}}
        turn.add_step(name or "?", {}, "error", 0, "未知工具", "UNKNOWN_TOOL")
        return err, None

    # ② 参数 JSON 解析 + Schema 校验
    try:
        args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
    except json.JSONDecodeError:
        err = {"ok": False, "error": {"code": "INVALID_ARG", "message": "arguments 不是合法 JSON",
                                      "hint": "重新生成参数，确保是合法 JSON 对象", "retryable": False}}
        turn.add_step(name, {}, "error", 0, "参数非 JSON", "INVALID_ARG")
        return err, None

    spec = TOOLS[name]
    invalid = validate_args(spec.schema, args, ctx.today) if VALIDATOR_ENABLED else None
    if invalid:
        turn.add_step(name, args, "error", 0, invalid["error"]["message"], "INVALID_ARG")
        return invalid, None

    # ③ 语义层：ID 必须为正。先做类型归一：ABLATION_VALIDATOR=off 时 task_id="5"
    # 不能直接拿去和 0 比较（TypeError → 500），字符串数字按整数处理，其余给结构化错误。
    for key in ("task_id", "assignee_id"):
        if key not in args:
            continue
        value = args[key]
        if isinstance(value, bool) or not isinstance(value, int):
            if isinstance(value, str) and value.strip().isdigit():
                value = int(value.strip())
                args[key] = value
            else:
                err = {"ok": False, "error": {
                    "code": "INVALID_ARG",
                    "message": key + " 必须是正整数（收到 " + type(value).__name__ + "）",
                    "hint": "从 query_tasks / search_users 的结果里取 id，不要传字符串或小数",
                    "retryable": False}}
                turn.add_step(name, args, "error", 0, err["error"]["message"], "INVALID_ARG")
                return err, None
        if value <= 0:
            err = {"ok": False, "error": {"code": "INVALID_ARG", "message": key + " 必须为正整数",
                                          "hint": "从 query_tasks / search_users 的结果里取 id",
                                          "retryable": False}}
            turn.add_step(name, args, "error", 0, err["error"]["message"], "INVALID_ARG")
            return err, None

    # ④ 本 turn 内重复调用检测（挡自旋）
    dedupe_key = name + ":" + json.dumps(args, ensure_ascii=False, sort_keys=True)
    if dedupe_key in seen:
        cached = dict(seen[dedupe_key])
        cached["meta"] = {**(cached.get("meta") or {}), "deduplicated": True}
        turn.add_step(name, args, "deduplicated", 0, "重复调用，直接复用上次结果")
        return cached, None

    # ⑤ 幂等键：只有写操作才需要（读操作带幂等键只会污染台账）；turn 维度避免跨轮同参被吞
    ctx.idem_key = (make_idem_key(ctx.user_id, ctx.turn_id, name, args)
                    if (IDEM_ENABLED and name in WRITE_TOOLS) else None)

    # ⑥ 确认门：只豁免「已被确认的那一个 (tool,args)」，不是整轮通行证
    need, preview = needs_confirm(name, args)
    if need and _call_sig(name, args) not in ctx.confirmed:
        if confirm_slot is not None and confirm_slot["used"] >= 1:
            # 同批已有另一个高危调用拿到 token：本调用不挂起（否则 Redis 留下无人认领的孤儿 token）
            confirm_slot["deferred"] += 1
            err = {"ok": False, "error": {"code": "NEED_CONFIRMATION",
                                          "message": preview + "（同一批已有另一个高危操作在等待确认，本操作未执行）",
                                          "preview": preview, "deferred": True, "retryable": False}}
            turn.add_step(name, args, "blocked", 0, "同批多个高危：本操作未执行", "NEED_CONFIRMATION")
            return err, None
        token = uuid.uuid4().hex[:16]
        if confirm_slot is not None:
            confirm_slot["used"] += 1
        await store.put_pending(ctx.user_id, ctx.session_id, token,
                                {"tool": name, "args": args, "turn_id": ctx.turn_id})
        err = {"ok": False, "error": {"code": "NEED_CONFIRMATION", "message": preview,
                                      "token": token, "preview": preview, "retryable": False}}
        turn.add_step(name, args, "blocked", 0, preview, "NEED_CONFIRMATION")
        return err, {"token": token, "tool": name, "args": args}

    # ⑦ 调 Java（内部已含超时 + 同幂等键重试一次）；单个工具失败只毁这一步，不毁整轮
    try:
        raw_result = await spec.handler(args, ctx)
    except Exception as e:  # java_client 的 raise_for_status / json 解析等都会走到这里
        log.warning("工具 %s 执行异常: %r", name, e)
        # 网络/非 JSON 响应换一次可能好；handler 自身的编程错误重试也没用
        retryable = isinstance(e, (httpx.HTTPError, json.JSONDecodeError, RuntimeError))
        raw_result = {"ok": False,
                      "error": {"code": "TOOL_ERROR",
                                "message": "工具执行异常：" + type(e).__name__ + " " + str(e)[:160],
                                "hint": ("上游调用失败，可稍后重试" if retryable
                                         else "这一步出了内部错误，换个说法或稍后再试"),
                                "retryable": retryable},
                      "meta": {"latency_ms": 0}}
    # 摘要要用截断前的数据算，否则 total 会被截没
    summary = _summarize(name, args, raw_result)

    # ⑧ 截断超大结果（结构化：砍列表长度，保留骨架）
    result = _truncate(raw_result)

    # ⑨ 记录（前端折叠面板 + 评测原始数据）
    ok = bool(result.get("ok"))
    meta = result.get("meta") or {}
    turn.add_step(name, args, "ok" if ok else "error", int(meta.get("latency_ms") or 0),
                  summary, None if ok else (result.get("error") or {}).get("code"),
                  deduplicated=bool(meta.get("deduplicated")), result=result, idem_key=ctx.idem_key)
    # 只缓存成功结果：把 50001/40902 也缓存的话，模型同参重试会永远拿到同一个失败
    if ok:
        seen[dedupe_key] = result
    return result, None


def _summarize(name: str, args: dict, result: dict) -> str:
    if not result.get("ok"):
        err = result.get("error") or {}
        return str(err.get("message") or "失败")
    d = result.get("data") or {}
    if name == "query_tasks":
        return "命中 " + str(d.get("total", 0)) + " 条"
    if name == "get_task_detail":
        task = d.get("task") or {}
        return "#" + str(task.get("id")) + " " + str(task.get("title"))
    if name == "search_users":
        return "命中 " + str(d.get("count", 0)) + " 人"
    if name == "create_task":
        suffix = "（去重）" if (result.get("meta") or {}).get("deduplicated") else ""
        return "#" + str(d.get("id")) + " " + str(d.get("title")) + suffix
    if name == "update_task_status":
        return str(d.get("from")) + " → " + str(d.get("to"))
    if name == "assign_task":
        return "指派给 " + str(d.get("assigneeName"))
    if name == "send_reminder":
        return "已提醒 " + str(d.get("notified"))
    return ""