"""第 0 层校验：在发 HTTP 之前挡掉语法/语义错误（设计文档 3.7 / 4.4）。

不引入 jsonschema 依赖：本项目 Schema 只用到 type/enum/required/长度/格式，
手写 80 行足够，且错误信息可以完全按『机器可读 + 可行动』定制。
"""
from __future__ import annotations

import re
from datetime import date, datetime

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _err(code: str, message: str, field: str | None = None,
         hint: str | None = None, retryable: bool = False, data: dict | None = None) -> dict:
    err = {"code": code, "message": message, "retryable": retryable}
    if field:
        err["field"] = field
    if hint:
        err["hint"] = hint
    if data:
        err["data"] = data
    return {"ok": False, "error": err}


def validate_args(schema: dict, args: dict, today: date | None = None) -> dict | None:
    """返回 None 表示通过，否则返回统一错误信封。"""
    today = today or date.today()
    params = schema["function"]["parameters"]
    props = params.get("properties", {})
    required = params.get("required", [])

    if not isinstance(args, dict):
        return _err("INVALID_ARG", "参数必须是 JSON 对象", hint="请重新生成合法的参数对象")

    for key in required:
        if key not in args or args[key] is None or args[key] == "":
            return _err("INVALID_ARG", "缺少必填参数 " + key, field=key,
                        hint=_hint_for_missing(key, today))

    for key, value in args.items():
        if key not in props:
            # 多余参数不报错（模型偶尔会带 default 字段），直接丢弃由调用方处理
            continue
        spec = props[key]
        expected = spec.get("type")
        if expected == "integer":
            if isinstance(value, bool) or not isinstance(value, int):
                if isinstance(value, str) and value.isdigit():
                    args[key] = int(value)
                else:
                    return _err("INVALID_ARG", key + " 必须是整数", field=key,
                                hint="ID 类参数只接受整数，不要传字符串或 0/负数")
            if "minimum" in spec and args[key] < spec["minimum"]:
                return _err("INVALID_ARG", key + " 不能小于 " + str(spec["minimum"]), field=key)
            # 上限必须和 schemas.py 声明的 maximum 对齐：只查 minimum 时 size=999 / limit=99 会一路打到后端
            if "maximum" in spec and args[key] > spec["maximum"]:
                return _err("INVALID_ARG", key + " 不能大于 " + str(spec["maximum"]), field=key,
                            hint="需要更多结果时用分页 page，而不是放大 size")
        elif expected == "string":
            if not isinstance(value, str):
                return _err("INVALID_ARG", key + " 必须是字符串", field=key)
            if "minLength" in spec and len(value) < spec["minLength"]:
                return _err("INVALID_ARG", key + " 长度不足", field=key,
                            hint="至少需要 " + str(spec["minLength"]) + " 个字符")
            if "maxLength" in spec and len(value) > spec["maxLength"]:
                return _err("INVALID_ARG", key + " 过长", field=key,
                            hint="请压缩到 " + str(spec["maxLength"]) + " 字符以内")
            if "enum" in spec and value not in spec["enum"]:
                return _err("INVALID_ARG", key + " 取值非法", field=key,
                            hint="可选值：" + "、".join(spec["enum"]),
                            data={"allowed": spec["enum"]})
            if spec.get("format") == "date" and not _valid_date(value):
                return _err("INVALID_ARG", key + " 必须是 YYYY-MM-DD 的合法日期", field=key,
                            hint="用户说『下周一』这类相对日期，请结合 today=" + today.isoformat()
                                 + "（" + _weekday_cn(today) + "）换算后再传")

    # 语义层：from == to 会被后端当幂等成功，但模型多半是搞错了，提醒它
    if args.get("from") and args.get("to") and args["from"] == args["to"]:
        return _err("INVALID_ARG", "from 与 to 相同，不需要变更状态", field="to",
                    hint="若用户想更新其它字段，请用对应工具；若只是确认状态，直接回答即可")

    if "due_date" in args and args["due_date"] and _valid_date(args["due_date"]):
        due = datetime.strptime(args["due_date"], "%Y-%m-%d").date()
        if due.year < 2000 or due.year > 2100:
            return _err("INVALID_ARG", "due_date 明显不合理", field="due_date",
                        hint="请按 today=" + today.isoformat() + " 重新推算")

    return None


def _valid_date(value: str) -> bool:
    if not _DATE_RE.match(value):
        return False
    try:
        datetime.strptime(value, "%Y-%m-%d")
        return True
    except ValueError:
        return False


def _weekday_cn(d: date) -> str:
    return "周" + "一二三四五六日"[d.weekday()]


def _hint_for_missing(key: str, today: date) -> str:
    tips = {
        "task_id": "先用 query_tasks 定位任务，拿到 id 再操作；不要编造 id",
        "title": "用户没说清要建什么任务时，先追问一句，不要自己编标题",
        "from": "先用 get_task_detail 或 query_tasks 拿当前状态与 version",
        "version": "version 必须来自最近一次查询结果",
        "assignee_id": "先用 search_users 把姓名换成 id",
        "to": "目标状态必须是 " + "、".join(["TODO", "IN_PROGRESS", "DONE", "CLOSED", "CANCELLED"]),
        "keyword": "用户没给关键词时，可以先不带条件查询最近任务",
    }
    return tips.get(key, "请补齐必要信息后再重试；today=" + today.isoformat())
