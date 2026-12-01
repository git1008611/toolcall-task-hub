# API 契约

统一响应信封（所有接口，包含错误）：

```json
{ "code": 0, "message": "ok", "data": {}, "requestId": "req_7f3a8c21" }
```

- `code` 是业务错误码，`0` 表示成功；HTTP 状态码同步语义（400/401/403/404/409/429/500）。
- 分页约定：`data = { list, total, page, size }`。
- 需要幂等的写接口接受 `Idempotency-Key` 头（最长 80 字符，TTL 10 分钟）。

## 鉴权

| 通道 | 令牌 | 载荷 | 有效期 | 用途 |
| --- | --- | --- | --- | --- |
| 用户 | user JWT（S1） | sub=userId, role, aud=user | 2h | 浏览器 → Java；浏览器 → Agent |
| 服务 | service JWT（S2） | iss=agent, aud=service, scope=task:proxy | 5min | Agent → Java |

服务令牌必须配合 `X-On-Behalf-Of: <userId>` 使用；**没有有效服务令牌时该头被完全忽略**，
权限永远取自被代理用户，审计 `source` 由鉴权模式自动决定（AGENT/WEB），不由客户端上报。

## 用户与任务

| 接口 | 方法 | 角色 | 说明 |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | 公开 | 返回 user JWT + 用户信息 |
| `/api/me` | GET | 登录 | 当前用户 + 偏好 |
| `/api/users?keyword=` | GET | 登录 | 姓名 → id（只返回 id/displayName，供 Agent 与指派下拉） |
| `/api/tasks` | GET | 登录 | 筛选：status/priority/assigneeId/dueBefore/dueAfter/keyword + page/size；**DataScope 在 Mapper 层强制拼** |
| `/api/tasks` | POST | 登录 | 创建；支持 `Idempotency-Key` |
| `/api/tasks/{id}` | GET | 可见者 | 详情 |
| `/api/tasks/{id}` | PUT | 创建者/管理员 | 编辑标题、描述、优先级、截止日 |
| `/api/tasks/{id}/status` | PATCH | 可见者 | `{ to, from?, version? }`，条件更新 |
| `/api/tasks/{id}/transitions` | GET | 可见者 | 当前状态允许的迁移（**状态机唯一事实来源**） |
| `/api/tasks/{id}/assignee` | PATCH | 创建者/管理员 | `{ assigneeId }`，null 表示取消指派 |
| `/api/tasks/{id}/remind` | POST | 可见者 | 写一条 REMIND 事件 + 模拟通知 |
| `/api/tasks/{id}/events` | GET | 可见者 | 事件时间线 |

权限矩阵（服务层统一校验，不写在 Controller）：

| 操作 | 创建者 | 负责人 | 管理员 |
| --- | --- | --- | --- |
| 查看 / 改状态 / 提醒 | ✓ | ✓ | ✓ |
| 编辑字段 / 指派 / 取消 / 重新打开 | ✓ | ✗ | ✓ |
| 查看他人任务 | ✗（DataScope 过滤） | ✗ | ✓ |

## 状态机

```
TODO ─→ IN_PROGRESS ─→ DONE ─→ CLOSED（终态）
 │          │  ↑___________│
 │          ↓
 └────→ CANCELLED ─→ TODO
```

| from | 允许的 to |
| --- | --- |
| TODO | IN_PROGRESS, CANCELLED |
| IN_PROGRESS | DONE, CANCELLED, TODO |
| DONE | CLOSED, IN_PROGRESS |
| CANCELLED | TODO |
| CLOSED | （无） |

- 同状态变更按**幂等成功**处理：200，不写事件、不动 version。
- 并发用一条条件更新：`WHERE id=? AND status=? AND version=?`，0 行即 409。

## Agent 服务（FastAPI:8000）

| 接口 | 说明 |
| --- | --- |
| `POST /chat` | `{ message, sessionId, confirmToken? }`，需 user JWT |
| `GET /health` | 模型模式（live/mock）、会话后端、服务端 today |
| `GET /sessions/{id}` | 当前会话指针（last_task / last_list） |

`/chat` 返回：

```json
{
  "turn_id": "t_8f21c3a9",
  "reply": "已创建任务 #102「完成接口文档」。",
  "steps": [
    { "seq": 1, "tool": "create_task", "args": {...}, "status": "ok", "latency_ms": 41, "summary": "#102 完成接口文档" }
  ],
  "iterations": 2,
  "status": "OK",
  "latency_ms": 812,
  "usage": { "prompt_tokens": 2431, "completion_tokens": 180 }
}
```

确认门触发时 `status = "NEED_CONFIRMATION"`，并返回 `confirmation: { token, tool, args, preview }`；
前端渲染确认卡，用户点确认后带 `confirmToken` 重发同一句话（**参数以服务端挂起的那份为准**）。

## 内部接口（仅服务令牌）

| 接口 | 说明 |
| --- | --- |
| `POST /internal/token` | 共享密钥 `X-Service-Secret` 换 5 分钟服务令牌 |
| `POST /internal/turns` | 上报一次对话 trace（agent_turn + tool_call_log） |
| `GET /api/agent/turns/{turnId}` | 排查：这轮对话到底调了什么（本人或 ADMIN） |

## 错误码

| code | HTTP | 含义 | Agent 侧处理 |
| --- | --- | --- | --- |
| 40001 | 400 | 非法状态迁移 | 读 `data.allowed` 向用户解释，不重试 |
| 40002 | 400 | 参数校验失败 | 按 hint 修正后重试一次 |
| 40101 | 401 | 令牌无效/过期 | 重新登录 |
| 40102 | 401 | 用户名或密码错误 | — |
| 40301 | 403 | 无权限 | 说明权限限制，不重试 |
| 40401 | 404 | 不存在或不可见 | 视为不存在，不猜测 |
| 40901 | 409 | 版本冲突 | 重新查询拿最新 version 后重试一次 |
| 40902 | 409 | 幂等键处理中 | 稍后重试 |
| 42901 | 429 | 限流 | 退避后重试 |
| 50001 | 500 | 内部错误 | 重试一次（同幂等键） |

非法迁移响应示例：

```json
{
  "code": 40001,
  "message": "任务当前状态 TODO 不允许直接变更为 CLOSED",
  "data": { "from": "TODO", "to": "CLOSED", "allowed": ["IN_PROGRESS", "CANCELLED"] },
  "requestId": "req_7f3a"
}
```
