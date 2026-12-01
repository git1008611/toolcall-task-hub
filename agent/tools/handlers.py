"""7 个工具的 handler：参数整形 + 调 Java + 统一结果信封。

信封三条约定（附录 D.6）：成功也带 meta；错误必带 retryable；
凡有「用户可选的下一步」一律进 hint / data.allowed，不塞进 message。
"""
from __future__ import annotations

from java_client import classify, java

OK_FIELDS = ("id", "title", "status", "priority", "assigneeId", "assigneeName",
             "creatorId", "dueDate", "version", "updatedAt")


def _ok(data: dict, latency_ms: int = 0, deduplicated: bool = False) -> dict:
    return {"ok": True, "data": data, "meta": {"latency_ms": latency_ms, "deduplicated": deduplicated}}


def _fail(env: dict, hint: str | None = None) -> dict:
    err = classify(env)
    if hint:
        err["hint"] = hint
    return {"ok": False, "error": err, "meta": {"latency_ms": env.get("_latency_ms", 0)}}


HINTS = {
    "INVALID_TRANSITION": "可用目标见 data.allowed；向用户解释规则，不要重试同一个目标状态",
    "VERSION_CONFLICT": "任务已被改动：重新 query/detail 拿最新 version 后再试一次",
    "FORBIDDEN": "只有创建者或管理员能做这个操作，向用户说明即可，不要重试",
    "NOT_FOUND": "任务不存在或无权访问，可能已被删除/转交，不要猜测内容",
    "IDEM_IN_FLIGHT": "同一请求正在处理中，稍等片刻再重试",
}


def _slim(task: dict) -> dict:
    return {k: task.get(k) for k in OK_FIELDS if k in task}


async def query_tasks(args: dict, ctx) -> dict:
    params = {
        "page": args.get("page", 1),
        "size": args.get("size", 10),
    }
    mapping = {"keyword": "keyword", "status": "status", "priority": "priority",
               "assignee_id": "assigneeId", "due_before": "dueBefore", "due_after": "dueAfter"}
    for src, dst in mapping.items():
        if args.get(src) not in (None, ""):
            params[dst] = args[src]

    env = await java.request("GET", "/api/tasks", user_id=ctx.user_id, turn_id=ctx.turn_id, params=params)
    if env.get("code") != 0:
        return _fail(env, HINTS.get(classify(env)["code"]))
    d = env["data"]
    items = [_slim(t) for t in d.get("list", [])]
    if items:
        ctx.last_task = {"id": items[0]["id"], "title": items[0]["title"]}
        ctx.last_list = [{"idx": i + 1, "id": t["id"], "title": t["title"]} for i, t in enumerate(items)]
    return _ok({"total": d.get("total", 0), "count": len(items), "items": items},
               env.get("_latency_ms", 0))


async def get_task_detail(args: dict, ctx) -> dict:
    tid = args["task_id"]
    env = await java.request("GET", "/api/tasks/" + str(tid), user_id=ctx.user_id, turn_id=ctx.turn_id)
    if env.get("code") != 0:
        return _fail(env, HINTS.get(classify(env)["code"]))
    task = _slim(env["data"])
    ev = await java.request("GET", "/api/tasks/" + str(tid) + "/events",
                            user_id=ctx.user_id, turn_id=ctx.turn_id)
    events = []
    if ev.get("code") == 0:
        for e in ev["data"][-5:]:
            events.append({"type": e.get("eventType"), "from": e.get("fromStatus"),
                           "to": e.get("toStatus"), "by": e.get("operatorName"),
                           "source": e.get("source"), "at": e.get("createdAt")})
    ctx.last_task = {"id": tid, "title": task.get("title")}
    return _ok({"task": task, "recentEvents": events}, env.get("_latency_ms", 0))


async def search_users(args: dict, ctx) -> dict:
    env = await java.request("GET", "/api/users", user_id=ctx.user_id, turn_id=ctx.turn_id,
                             params={"keyword": args["keyword"]})
    if env.get("code") != 0:
        return _fail(env)
    users = [{"id": u["id"], "displayName": u["displayName"]} for u in env["data"]]
    users = users[: args.get("limit", 5)]
    if not users:
        return {"ok": False,
                "error": {"code": "NOT_FOUND", "message": "没有匹配的用户",
                          "hint": "告知用户该姓名不存在，不要臆造 assignee_id", "retryable": False},
                "meta": {"latency_ms": env.get("_latency_ms", 0)}}
    return _ok({"count": len(users), "users": users}, env.get("_latency_ms", 0))


async def create_task(args: dict, ctx) -> dict:
    body = {"title": args["title"]}
    if args.get("description"):
        body["description"] = args["description"]
    if args.get("priority"):
        body["priority"] = args["priority"]
    if args.get("due_date"):
        body["dueDate"] = args["due_date"]
    if args.get("assignee_id"):
        body["assigneeId"] = args["assignee_id"]
    env = await java.request("POST", "/api/tasks", user_id=ctx.user_id, turn_id=ctx.turn_id,
                             body=body, idem_key=ctx.idem_key)
    if env.get("code") != 0:
        return _fail(env, HINTS.get(classify(env)["code"]))
    task = _slim(env["data"])
    ctx.last_task = {"id": task["id"], "title": task["title"]}
    dedup = bool(env["data"].get("deduplicated"))
    out = _ok(task, env.get("_latency_ms", 0), deduplicated=dedup)
    if dedup:
        out["hint"] = ("这条刚才已创建过（去重），本次没有新建任何任务；"
                       "向用户说明是回放了上一次的结果，不要说成又创建了一条。")
    return out


async def update_task_status(args: dict, ctx) -> dict:
    body = {"to": args["to"], "from": args["from"], "version": args["version"]}
    if args.get("reason"):
        body["reason"] = args["reason"]
    env = await java.request("PATCH", "/api/tasks/" + str(args["task_id"]) + "/status",
                             user_id=ctx.user_id, turn_id=ctx.turn_id, body=body,
                             idem_key=ctx.idem_key)
    if env.get("code") != 0:
        err = classify(env)
        hint = HINTS.get(err["code"], "")
        if err["code"] == "INVALID_TRANSITION" and err.get("data", {}) and err["data"].get("allowed"):
            hint = "允许的目标：" + "、".join(err["data"]["allowed"]) + "。不要重试同一个目标状态"
        out = {"ok": False, "error": {**err, "hint": hint}, "meta": {"latency_ms": env.get("_latency_ms", 0)}}
        return out
    task = _slim(env["data"])
    ctx.last_task = {"id": task["id"], "title": task["title"]}
    return _ok({"id": task["id"], "title": task["title"], "from": args["from"],
                "to": task["status"], "version": task["version"]}, env.get("_latency_ms", 0))


async def assign_task(args: dict, ctx) -> dict:
    env = await java.request("PATCH", "/api/tasks/" + str(args["task_id"]) + "/assignee",
                             user_id=ctx.user_id, turn_id=ctx.turn_id,
                             body={"assigneeId": args["assignee_id"]},
                             idem_key=ctx.idem_key)
    if env.get("code") != 0:
        return _fail(env, HINTS.get(classify(env)["code"]))
    task = _slim(env["data"])
    return _ok({"id": task["id"], "title": task["title"], "assigneeId": task["assigneeId"],
                "assigneeName": task["assigneeName"], "version": task["version"]},
               env.get("_latency_ms", 0))


async def send_reminder(args: dict, ctx) -> dict:
    env = await java.request("POST", "/api/tasks/" + str(args["task_id"]) + "/remind",
                             user_id=ctx.user_id, turn_id=ctx.turn_id, body={},
                             idem_key=ctx.idem_key)
    if env.get("code") != 0:
        return _fail(env, HINTS.get(classify(env)["code"]))
    d = env["data"]
    return _ok({"taskId": d.get("taskId"), "notified": d.get("notified"),
                "note": args.get("note")}, env.get("_latency_ms", 0))
