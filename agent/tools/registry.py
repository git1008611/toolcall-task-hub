"""工具注册表：name -> (schema, handler, risk)。

风险分级决定「确认门」是否拦截（设计文档 4.6）：
  LOW    查询、详情、找人、提醒 —— 直接执行
  MEDIUM 创建、指派、状态变更 —— 直接执行，但写审计
  HIGH   关闭/取消/批量>3 —— 必须人工确认，模型无法自批
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Awaitable, Callable

from tools import handlers, schemas


@dataclass(frozen=True)
class ToolSpec:
    name: str
    schema: dict
    handler: Callable[[dict, object], Awaitable[dict]]
    risk: str


def _build() -> dict[str, ToolSpec]:
    h = handlers
    return {
        "query_tasks": ToolSpec("query_tasks", schemas.QUERY_TASKS, h.query_tasks, "LOW"),
        "get_task_detail": ToolSpec("get_task_detail", schemas.GET_TASK_DETAIL, h.get_task_detail, "LOW"),
        "search_users": ToolSpec("search_users", schemas.SEARCH_USERS, h.search_users, "LOW"),
        "create_task": ToolSpec("create_task", schemas.CREATE_TASK, h.create_task, "MEDIUM"),
        "update_task_status": ToolSpec("update_task_status", schemas.UPDATE_TASK_STATUS,
                                       h.update_task_status, "MEDIUM"),
        "assign_task": ToolSpec("assign_task", schemas.ASSIGN_TASK, h.assign_task, "MEDIUM"),
        "send_reminder": ToolSpec("send_reminder", schemas.SEND_REMINDER, h.send_reminder, "LOW"),
    }


TOOLS: dict[str, ToolSpec] = _build()
ALLOWED_NAMES = sorted(TOOLS.keys())


def needs_confirm(name: str, args: dict) -> tuple[bool, str]:
    """确认门的唯一判定入口：不可逆动作从模型手里拿走。"""
    if name == "update_task_status":
        to = args.get("to")
        if to == "CLOSED":
            return True, "将把任务 #" + str(args.get("task_id")) + " 关闭（CLOSED 为终态，不可再迁出），是否继续？"
        if to == "CANCELLED":
            return True, "将取消任务 #" + str(args.get("task_id")) + "，是否继续？"
    return False, ""
