"""LLM 客户端：真实 OpenAI 兼容接口 + 可复现的 Mock（无 key 也能跑完链路与评测）。

为什么要有 Mock：本项目 LLM_API_KEY 是占位符，评测又要求可重复。
Mock 不是「假数据」，而是一个确定性的策略模型：同样的输入必然产出同样的工具计划，
用来验证「循环 / 校验 / 幂等 / 确认门 / 错误分类」这些不依赖模型随机性的部分。
线上把 LLM_MODE 设为 live 即可无缝切换，主循环代码零改动。
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import date, timedelta

import httpx

from config import FAULT_INJECT, LLM_API_KEY, LLM_BASE_URL, LLM_MODEL, LLM_TIMEOUT, llm_mode


@dataclass
class LLMReply:
    content: str | None
    tool_calls: list[dict] = field(default_factory=list)
    usage: dict = field(default_factory=dict)


def _call(call_id: str, name: str, args: dict) -> dict:
    return {"id": call_id, "type": "function",
            "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}


class LiveLLM:
    """OpenAI 兼容（DeepSeek / 通义 / OpenAI 均可换 base_url）。"""

    async def chat(self, messages: list[dict], tools: list[dict]) -> LLMReply:
        body = {"model": LLM_MODEL, "messages": messages, "temperature": 0.2,
                "tools": tools, "tool_choice": "auto"}
        async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as cli:
            r = await cli.post(LLM_BASE_URL.rstrip("/") + "/chat/completions", json=body,
                               headers={"Authorization": "Bearer " + LLM_API_KEY})
            r.raise_for_status()
            data = r.json()
        msg = data["choices"][0]["message"]
        return LLMReply(msg.get("content"), msg.get("tool_calls") or [], data.get("usage") or {})


class MockLLM:
    """确定性策略模型：把自然语言映射成一串工具调用，多步时按序推进。"""

    _TITLE_PREFIX = re.compile(r"^(请|帮我|帮忙|给我|我要|我想|麻烦)?(新建|创建|加|添加|建|记)(一个|个|一条|条)?任务[：:，,]?")
    _QUOTE = re.compile(r"[「《\"']([^」》\"']+)[」》\"']")

    async def chat(self, messages: list[dict], tools: list[dict]) -> LLMReply:
        text = ""
        for m in reversed(messages):
            if m.get("role") == "user":
                text = m.get("content") or ""
                break
        results = self._last_turn_results(messages)
        nxt = self._next_step(text, results)
        if nxt:
            name, args = nxt
            return LLMReply(None, [_call("call_" + str(len(results) + 1) + "_" + name, name, args)],
                            {"prompt_tokens": 900 + len(results) * 200, "completion_tokens": 60})
        return LLMReply(self._reply(text, results), [],
                        {"prompt_tokens": 900 + len(results) * 200, "completion_tokens": 90})

    # ---------- 计划 ----------

    def _last_turn_results(self, messages: list[dict]) -> list[dict]:
        out: list[dict] = []
        for m in reversed(messages):
            if m.get("role") == "user":
                break
            if m.get("role") == "tool":
                try:
                    out.append(json.loads(m.get("content") or "{}"))
                except json.JSONDecodeError:
                    out.append({})
        return list(reversed(out))

    def _next_step(self, text: str, results: list[dict]) -> tuple[str, dict] | None:
        k = len(results)
        today = date.today()

        if self._is_create(text):
            return ("create_task", self._create_args(text, today)) if k == 0 else None

        if self._is_status(text):
            target = self._target_status(text)
            if target is None:
                return None
            if k == 0:
                return ("query_tasks", self._locate_args(text))
            first = results[0]
            items = (first.get("data") or {}).get("items") or []
            if k == 1 and len(items) == 1:
                t = items[0]
                return ("update_task_status", {"task_id": t["id"], "from": t["status"],
                                               "to": target, "version": t["version"],
                                               "reason": "用户要求"})
            return None

        if self._is_assign(text):
            person = self._person(text)
            if k == 0:
                return ("query_tasks", self._locate_args(text))
            first = results[0]
            items = (first.get("data") or {}).get("items") or []
            if k == 1 and len(items) == 1 and person:
                return ("search_users", {"keyword": person})
            if k == 2 and person:
                users = (results[1].get("data") or {}).get("users") or []
                if len(users) == 1:
                    return ("assign_task", {"task_id": items[0]["id"], "assignee_id": users[0]["id"]})
            return None

        if self._is_remind(text):
            if k == 0:
                return ("query_tasks", self._locate_args(text))
            items = (results[0].get("data") or {}).get("items") or []
            if k == 1 and len(items) == 1:
                return ("send_reminder", {"task_id": items[0]["id"], "note": "催一下进度"})
            return None

        if self._is_query(text):
            return ("query_tasks", self._query_args(text)) if k == 0 else None

        return None

    # ---------- 意图识别 ----------

    @staticmethod
    def _is_create(t: str) -> bool:
        # 「记一下」「新建：」这类没有"任务"二字也算创建意图
        return bool(re.search(r"(新建|创建|加一个|加个|建个|记一下|添加)", t))

    @staticmethod
    def _is_status(t: str) -> bool:
        return bool(re.search(r"(开始|进行中|标记|改成|完成|关闭|取消|退回)", t))

    @staticmethod
    def _is_assign(t: str) -> bool:
        return bool(re.search(r"(指派|交给|分给)", t))

    @staticmethod
    def _is_remind(t: str) -> bool:
        return bool(re.search(r"(提醒|催)", t))

    @staticmethod
    def _is_query(t: str) -> bool:
        return bool(re.search(r"(列出|查询|有哪些|有什么|看看|查一下|搜索|找一下|我的任务|待办)", t))

    def _target_status(self, t: str) -> str | None:
        if "取消" in t:
            return "CANCELLED"
        if "关闭" in t:
            return "CLOSED"
        if "完成" in t or "做完" in t:
            return "DONE"
        if "进行中" in t or "开始" in t:
            return "IN_PROGRESS"
        if "退回" in t or "待办" in t:
            return "TODO"
        return None

    def _locate_args(self, t: str) -> dict:
        """写操作前先定位任务：只按关键词找，**不能**按目标状态过滤，
        否则「把它改成进行中」会先筛出 0 条候选。"""
        args: dict = {"size": 10}
        kw = self._keyword(t)
        if kw:
            args["keyword"] = kw
        return args

    def _query_args(self, t: str) -> dict:
        args: dict = {"size": 10}
        if "待办" in t:
            args["status"] = "TODO"
        if "进行中" in t:
            args["status"] = "IN_PROGRESS"
        if "已完成" in t or ("完成" in t and "没" not in t):
            args["status"] = "DONE"
        kw = self._keyword(t)
        if kw:
            args["keyword"] = kw
        return args

    def _keyword(self, t: str) -> str | None:
        m = self._QUOTE.search(t)
        if m:
            return m.group(1).strip()
        m = re.search(r"(?:把|将)?[「『\"]?(.+?)[」』\"]?(?:改成|标记为|开始|完成|取消|关闭|退回)", t)
        if m:
            cand = m.group(1).strip(" 把将这个那刚才的")
            if 2 <= len(cand) <= 30:
                return cand
        return None

    def _person(self, t: str) -> str | None:
        m = re.search(r"(?:指派给|交给|分给)([\u4e00-\u9fa5A-Za-z]{2,6})", t)
        return m.group(1) if m else None

    def _create_args(self, t: str, today: date) -> dict:
        args: dict = {}
        q = self._QUOTE.search(t)
        if q:
            title = q.group(1).strip()
        else:
            title = self._TITLE_PREFIX.sub("", t).strip(" 。，,")
            title = re.split(r"[，,。；;]", title)[0].strip()
            title = re.sub(r"^(把|将)", "", title).strip()
        title = title or "未命名任务"
        args["title"] = title[:120]
        if re.search(r"(紧急|很重要|尽快|马上|立刻)", t):
            args["priority"] = "HIGH"
        elif re.search(r"(不急|有空|随便|以后)", t):
            args["priority"] = "LOW"
        else:
            args["priority"] = "MEDIUM"
        if FAULT_INJECT and args.get("title"):
            # 故意产出人类日期（非 ISO）：模拟模型最常见的参数错误
            args["due_date"] = "明天"
            return args
        if "明天" in t:
            args["due_date"] = (today + timedelta(days=1)).isoformat()
        elif "后天" in t:
            args["due_date"] = (today + timedelta(days=2)).isoformat()
        elif "今天" in t:
            args["due_date"] = today.isoformat()
        return args

    # ---------- 自然语言回复 ----------

    def _reply(self, text: str, results: list[dict]) -> str:
        if not results:
            return "我可以帮你查询、创建、流转状态、指派和提醒任务。你想做什么？"
        last = results[-1]
        if not last.get("ok"):
            err = last.get("error") or {}
            return "这一步没成功：" + str(err.get("message")) + "。" + str(err.get("hint") or "")
        d = last.get("data") or {}
        if (last.get("meta") or {}).get("deduplicated"):
            if d.get("id") and d.get("title"):
                return ("这条刚才已创建过（去重）——#" + str(d.get("id")) + "「" +
                        str(d.get("title")) + "」，本次没有重复创建。")
            return "这条刚才已处理过（去重），本次没有重复执行。"
        if "items" in d:
            items = d["items"]
            if not items:
                return "没有查到符合条件的任务。"
            lines = ["查到 " + str(d.get("total")) + " 条，先列前 " + str(len(items)) + " 条："]
            for i, it in enumerate(items, 1):
                lines.append(str(i) + ") #" + str(it["id"]) + " " + str(it["title"]) + "（" + str(it["status"]) + "）")
            return "\n".join(lines)
        # 判断顺序很重要：创建结果里 assigneeName 恒为 None，不能只看 key 是否存在
        if "to" in d and "from" in d:
            return "已把「" + str(d.get("title")) + "」的状态从 " + str(d["from"]) + " 改为 " + str(d["to"]) + "。"
        if d.get("assigneeName"):
            return "已把「" + str(d.get("title")) + "」指派给 " + str(d.get("assigneeName")) + "。"
        if d.get("notified"):
            return "已提醒 " + str(d.get("notified")) + "。"
        if d.get("id") and d.get("title"):
            return "已创建任务 #" + str(d.get("id")) + "「" + str(d.get("title")) + "」。"
        return "已完成。"


def get_llm():
    return LiveLLM() if llm_mode() == "live" else MockLLM()