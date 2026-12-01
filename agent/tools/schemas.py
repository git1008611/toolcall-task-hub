"""7 个工具的 JSON Schema —— 唯一事实来源（设计文档 4.2 / 附录 D）。

写法约定（每个 description 都要回答三件事）：
  1. 什么时候该用；2. 什么时候不该用；3. 失败了怎么办。
Schema 即 Prompt：模型选错工具，八成是 description 没写清边界。
"""

STATUS_ENUM = ["TODO", "IN_PROGRESS", "DONE", "CLOSED", "CANCELLED"]
PRIORITY_ENUM = ["HIGH", "MEDIUM", "LOW"]

CREATE_TASK = {
    "type": "function",
    "function": {
        "name": "create_task",
        "description": (
            "创建一条任务。仅在用户明确要求新建任务时调用。缺少标题时必须先追问，不要编造。"
            "相对日期（明天/本周五）必须结合 system prompt 中给出的 today 换算成 YYYY-MM-DD；"
            "算不出来就不要猜，先追问。创建成功后把返回的 id 记入上下文，供后续『刚才那个』指代使用。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "minLength": 2, "maxLength": 120,
                          "description": "任务标题，保留用户原话中的关键信息"},
                "description": {"type": "string", "maxLength": 2000},
                "priority": {"type": "string", "enum": PRIORITY_ENUM, "default": "MEDIUM",
                             "description": "用户说『紧急/重要/尽快』用 HIGH；『不急/有空再说』用 LOW；未提及用 MEDIUM"},
                "due_date": {"type": "string", "format": "date",
                             "description": "ISO 日期 YYYY-MM-DD，必须由 today 推算"},
                "assignee_id": {"type": "integer",
                                "description": "负责人 ID。只有姓名时先调用 search_users，不要臆造 ID"},
            },
            "required": ["title"],
        },
    },
}

QUERY_TASKS = {
    "type": "function",
    "function": {
        "name": "query_tasks",
        "description": (
            "按条件查询当前用户可见的任务。用于回答『有哪些任务』『本周还有什么没做完』，"
            "也用于在任何写操作之前定位 task_id 与 version。返回精简字段，最多 50 条。"
            "若命中多条而用户意图指向其中一条，不要自行挑选执行写操作，先把候选列给用户确认。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "keyword": {"type": "string", "maxLength": 64, "description": "按标题/描述模糊匹配"},
                "status": {"type": "string", "enum": STATUS_ENUM},
                "priority": {"type": "string", "enum": PRIORITY_ENUM},
                "assignee_id": {"type": "integer",
                                "description": "『我的任务』填当前用户 id；不要传 0 或 -1 表示全部"},
                "due_before": {"type": "string", "format": "date", "description": "截止日 <= 该日期，含当天"},
                "due_after": {"type": "string", "format": "date", "description": "截止日 >= 该日期，含当天"},
                "page": {"type": "integer", "minimum": 1, "default": 1},
                "size": {"type": "integer", "minimum": 1, "maximum": 50, "default": 10},
            },
            "required": [],
        },
    },
}

GET_TASK_DETAIL = {
    "type": "function",
    "function": {
        "name": "get_task_detail",
        "description": (
            "获取单条任务的完整信息，包含 version 与最近 5 条事件。"
            "在执行 update_task_status 前如果手里没有 version，先调用本工具。"
            "任务不存在或无权访问时返回错误，不要猜测内容。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"task_id": {"type": "integer"}},
            "required": ["task_id"],
        },
    },
}

SEARCH_USERS = {
    "type": "function",
    "function": {
        "name": "search_users",
        "description": (
            "按姓名或用户名搜索可指派的用户，返回 id 与展示名。"
            "用户只给了姓名（如『指派给张三』）时必须先调用本工具拿 id，禁止臆造 assignee_id。"
            "命中多个时把候选列给用户确认，命中 0 个时告知不存在。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "keyword": {"type": "string", "minLength": 1, "maxLength": 32},
                "limit": {"type": "integer", "minimum": 1, "maximum": 10, "default": 5},
            },
            "required": ["keyword"],
        },
    },
}

ASSIGN_TASK = {
    "type": "function",
    "function": {
        "name": "assign_task",
        "description": (
            "把任务指派给某个用户。只有任务创建者或管理员可以指派，其他人会收到 40301，"
            "此时向用户说明权限限制，不要重试。assignee_id 必须来自 search_users 或当前用户 id。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "integer"},
                "assignee_id": {"type": "integer"},
                "note": {"type": "string", "maxLength": 200},
            },
            "required": ["task_id", "assignee_id"],
        },
    },
}

UPDATE_TASK_STATUS = {
    "type": "function",
    "function": {
        "name": "update_task_status",
        "description": (
            "变更任务状态。必须先知道 from（当前状态）和 version。"
            "如果后端返回 INVALID_TRANSITION，不要重试同一个目标状态，改为向用户说明允许的迁移（响应里带 allowed 列表）。"
            "如果用户说的目标状态不在枚举内（例如『关闭』而任务还没完成），先解释规则再询问是否改为取消（CANCELLED）。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "integer"},
                "from": {"type": "string", "enum": STATUS_ENUM},
                "to": {"type": "string", "enum": STATUS_ENUM},
                "version": {"type": "integer", "description": "从 query/detail 拿到的版本号，用于乐观锁"},
                "reason": {"type": "string", "maxLength": 200},
            },
            "required": ["task_id", "from", "to", "version"],
        },
    },
}

SEND_REMINDER = {
    "type": "function",
    "function": {
        "name": "send_reminder",
        "description": (
            "给任务负责人发一条提醒（本项目为事件记录 + 模拟通知）。"
            "只在用户明确说『提醒他』『催一下』时调用；不要把它当作修改任务状态的手段。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "integer"},
                "note": {"type": "string", "maxLength": 200, "description": "提醒内容，缺省用任务标题"},
            },
            "required": ["task_id"],
        },
    },
}

ALL_SCHEMAS = [
    QUERY_TASKS, GET_TASK_DETAIL, SEARCH_USERS,
    CREATE_TASK, UPDATE_TASK_STATUS, ASSIGN_TASK, SEND_REMINDER,
]

SCHEMA_BY_NAME = {s["function"]["name"]: s for s in ALL_SCHEMAS}
