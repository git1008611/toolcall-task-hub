# ToolCall Task Hub

> **软件工程毕业设计**：基于工具调用的任务 Agent 系统（Spring Boot 3 + FastAPI + Vue 3）。
>
> 用自然语言下指令，Agent 解析意图后通过**工具调用**完成真实的任务管理操作。
> 技术内核不是"我会 Function Calling"，而是**工具调用会坏的五处——校验、重试、幂等、预算、确认——每一处都有工程手段兜住**。

同一套 REST API、同一套校验、同一套权限，Agent 只是"另一个客户端"。

```
浏览器 ──user JWT──▶ Java (8080) ──▶ MySQL 8 / Redis 7
   │                     ▲
   └──user JWT──▶ Agent (8000) ──service JWT + X-On-Behalf-Of──┘
```

![任务台](docs/images/board.png)

## 界面

| 编辑弹窗（状态可选值来自后端 /transitions） | Agent 对话：每一步工具调用可展开 |
| --- | --- |
| ![编辑弹窗](docs/images/dialog.png) | ![工具调用](docs/images/agent-tools.png) |

| 高危操作确认卡（关闭/取消必须人工确认） | 详情抽屉 + 审计时间线 |
| --- | --- |
| ![确认卡](docs/images/agent-confirm.png) | ![时间线](docs/images/detail.png) |

> 截图由真实浏览器 E2E 脚本（`node scripts/e2e-frontend.mjs`）自动生成，不是手画的。

## 目录

| 路径 | 内容 |
| --- | --- |
| [backend](backend) | Spring Boot 3.2.5 + MyBatis-Plus 3.5.5：7 张表、5 态状态机、双通道鉴权、幂等、审计 |
| [agent](agent) | FastAPI 手写 Function Calling（不套 LangChain）：7 工具、九步执行、三道预算闸、确认门 |
| [frontend](frontend) | Vue 3 + Vite 6 + Element Plus：登录 / 任务台 / 编辑弹窗 / 详情时间线 / Agent 对话面板 |
| [eval](eval) | 60 条用例 8 类 + 指标脚本 + 四组消融 |
| [docs/api.md](docs/api.md) | 接口契约、状态机、错误码、鉴权 |
| [docs/docker-操作手册.md](docs/docker-操作手册.md) | 容器起停、进库、备份恢复、排错 |
| [docs/eval-results.md](docs/eval-results.md) | 评测 4 张表、指标定义、badcase 归因、口径限制 |
| [scripts](scripts) | 一键启动、验收脚本（D2/D4/D6/E2E）、数据清理 |

## 快速开始

前置：JDK 17、Maven 3.9、Node 18+、Python 3.11、Docker Desktop。

```bash
# 1) 中间件（MySQL 13306 / Redis 6380，避开本机已占用的 3306/6379）
docker compose up -d

# 2) 灌种子数据（3 用户 + 12 任务，密码统一 123456）
docker exec -i tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 tcth < backend/src/main/resources/seed.sql

# 3) 后端
cd backend && JAVA_HOME=/path/to/jdk17 mvn -DskipTests package
java -jar target/toolcall-task-hub-backend-1.0.0.jar

# 4) Agent（无 LLM key 也能跑：自动降级为确定性 Mock）
cd agent && py -3.11 -m uvicorn main:app --port 8000

# 5) 前端
cd frontend && npm install --ignore-scripts && npx vite --port 5173
```

打开 http://127.0.0.1:5173 ，用 `zhangsan / lisi / admin`（密码 `123456`）登录。

**一条命令启动全部**（推荐）：

```bash
./dev.sh          # 中间件 + 后端 + Agent + 前端；已在运行的会跳过，Ctrl+C 一起停
./dev.sh --status # 只看端口
```

也可以只拉起三个本机进程：`node scripts/dev-up.mjs`。

## 设计要点

### 1. 状态机：迁移表驱动 + 一条 SQL 定胜负

5 态（TODO / IN_PROGRESS / DONE / CLOSED / CANCELLED），CLOSED 是终态。

```java
UPDATE task SET status = ?, version = version + 1, closed_at = IF(? = 'CLOSED', NOW(3), closed_at)
 WHERE id = ? AND status = ? AND version = ?
```

不做"先查再改"：影响行数为 0 就是 409，两个客户端同时改只有一个赢。
**同状态变更按幂等成功处理**（200，不写事件、不动 version）——否则 Agent 超时重试一次就会被判"非法迁移"。

`GET /api/tasks/{id}/transitions` 是状态机的**唯一事实来源**：前端下拉、Agent 工具描述都从它派生，任何地方都不硬编码允许状态。

### 2. 双通道鉴权：Agent 无法越权的原因

| 令牌 | 签发方 | 载荷 | 有效期 |
| --- | --- | --- | --- |
| user JWT | Java | sub=userId, role, aud=user | 2h |
| service JWT | Agent（共享密钥换发） | iss=agent, aud=service | 5min |

两把**不同密钥**、不同 aud。服务令牌必须带 `X-On-Behalf-Of`，**没有有效服务令牌时该头被完全忽略**（防代理头伪造）。
权限与被代理用户完全一致，审计里的 `source=AGENT` 由鉴权模式自动推导——客户端自报不可信。

### 3. 幂等：重试与"重复下单"的分界线

`idem_key = sha256(user_id | tool_name | canonical_json(args))[:32]`，不含时间戳（加了时间戳，两分钟内重试就失效）。

- `INSERT IGNORE` 抢键 → 影响行数 0 说明已存在：DONE 直接回放响应（带 `deduplicated: true`），IN_FLIGHT 返回 409。
- **业务写入与幂等记录同事务**，不存在"业务成了但幂等没记上"的窗口。
- Agent 侧重试**必须复用同一个 idem_key**，否则重试等于重复下单。

### 4. 三层校验 + 第 0 层

| 层 | 位置 | 管什么 |
| --- | --- | --- |
| 第 0 层 | Agent validator.py | JSON Schema + 语义（发 HTTP 之前） |
| 语法层 | Bean Validation | 长度、非空、枚举、日期格式 |
| 业务层 | Service | 状态机、权限、负责人存在性 |
| 存储层 | 唯一索引 / 条件更新 | 用户名重复、版本冲突、幂等 |

错误回填必须**机器可读 + 可行动**：`{code, field, message, hint, retryable}`。
`hint` 是最值钱的一行——它把"模型自己想办法"变成"模型按提示修正"。

### 5. 确认门：把不可逆操作从模型手里拿走

| 风险 | 例子 | 处理 |
| --- | --- | --- |
| 低 | 查询、详情、找人、提醒 | 直接执行 |
| 中 | 创建、指派、单条状态变更 | 直接执行 + 审计 |
| 高 | 关闭（CLOSED）、取消（CANCELLED） | **必须人工确认** |

挂起时返回 `NEED_CONFIRMATION` + 一次性 token（120s），前端渲染确认卡；
确认后**参数以服务端挂起的那份为准**，防止确认后被换包。确认不能绕过业务规则：确认后仍然会被状态机拦住。

### 6. 预算与可观测

三道闸：6 轮迭代 / 12 次工具调用 / 45 秒墙钟；第 4 步"本轮内重复调用检测"挡模型自旋。
每轮产出 `turn_id + steps`（工具、参数、结果、耗时、错误码），异步落到 `agent_turn` + `tool_call_log`，可按 turn 回放。

## 实测结果

| 项目 | 结果 |
| --- | --- |
| D2 任务域验收（含并发/幂等/权限） | 35/35 通过 |
| D4 Agent 链路 + 双通道鉴权 | 29/29 通过 |
| D6 trace 落库 + 限流 | 11/11 通过 |
| 前端三页 E2E（真浏览器） | 15/15 通过 |
| 对话面板 E2E（含确认卡） | 12/12 通过 |
| 评测 60 条（baseline, mock 模式） | SR 95.0% / **完成率 95.0%** / TSA 98.2% / P95 113ms |
| 缺陷回归（审查发现并修复后） | **16/16** 通过（跨用户幂等、trace 长 JSON、405/415/404、分页溢出、会话越权等） |
| 并发压测 50（条件更新） | 50 个请求**恰 1 个 200**、49 个 40901，version 只 +1，审计只写 1 条 |
| 并发压测 50（同幂等键） | 50 个 200 指向**同一个 id**，库里只落 1 条 |
| 并发压测 50（独立创建） | 全部成功，墙钟 166ms、约 301 req/s、P95 159ms |

完整数字、口径与 badcase 归因见 [docs/eval-results.md](docs/eval-results.md)（含指标定义、5 profile 主表、分类表、故障注入、幂等实验）。

消融（[eval/report.md](eval/report.md)）：

| 变量 | 影响 |
| --- | --- |
| E4 单轮化（MAX_ITER=1） | SR 95.0% → 61.7%，**完成率 95.0% → 3.3%**：首跳还选得对，但连收尾话术都没机会生成，多步能力确实由循环承载 |
| E1 关校验（故障注入） | 本地 0ms 拦截 12 次 → **0 次**，12 次全部打到后端（平均 12ms） |
| E2 关幂等（同 key 两次提交） | 同 key 两次落库 1 条 → 不带 key 落库 **2 条** |
| E2 响应丢失注入（FAULT_RATE=0.5，12 次创建） | 开幂等落库 **12 条**、0 重复；关幂等落库 **17 条**（5 次重试各多建一条） |

> E1–E3 在主评测无差异，是因为确定性 Mock 不犯那三类错；只有故障注入才让防线显形。这个区别在报告里写清楚，比只报一个高分更可信。

## 已知局限

1. **默认 Mock 模式**：仓库里的 `LLM_API_KEY` 是占位符，`LLM_MODE=auto` 会自动降级为确定性 Mock。接真实模型只需填 key 并设 `LLM_MODE=live`，主循环零改动；此时上面那组绝对分数会变（Mock 只验证框架与判定逻辑，不代表模型能力）。
2. **不做流式**：`steps` 分步展示与流式是两个正交需求，先把前者做扎实。
3. **提示注入无法 100% 防住**：工程目标是把"被注入后的最大损失"压到可接受——结构隔离 + 权限兜底 + 确认门 + 来源标记四层，最终由状态机和权限决定"最坏能坏到哪"。
4. **Docker 只负责中间件**：后端与 Agent 用本机 JDK/Python 启动（已验证）；容器化应用不是本项目的验证范围。
5. 前端零构建优化（未做按需引入与代码分割），Element Plus 全量引入，主包 2.4MB（gzip 542KB）。
   配色已过 WCAG AA 自检（`node scripts/a11y-contrast.mjs`，29 组配对全绿），但深色模式仍未适配。
6. 评测口径仍有已知限制（详见 [docs/eval-results.md](docs/eval-results.md) 「口径限制与修正记录」）：multi 组 8 条只断言了首跳工具、APA 是回算而非原生指标、每个 profile 只跑 1 次不报波动。E4 的 SR 与完成率的差值就是为暴露这类问题新增的。

## 仓库约定（.gitignore）

- `handoff/`、`docs/shots/` **只在本地保留**：前者含本机绝对路径与交接记录，后者是 E2E 自动重拍的原始截图（`node scripts/e2e-frontend.mjs` 会重新写到 `docs/shots/`）。
  README 里用的图片在 `docs/images/`（压缩后约 1.6MB，会入库）。
- `.env` 不入库（LLM key 与三个 JWT/共享密钥都在里面），请从 `.env.example` 复制一份再改。
- `target/`、`node_modules/`、`dist/`、`__pycache__/` 等均为可重建产物，不入库。

## 验收脚本

```bash
node scripts/d2-acceptance.mjs      # 任务域：状态机/权限/幂等/并发
node scripts/d4-agent-acceptance.mjs # Agent：双通道鉴权/工具链路/确认门
node scripts/d6-trace-check.mjs      # trace 落库 + 限流
node scripts/e2e-frontend.mjs        # 前端三页（需先起 Edge --remote-debugging-port=9222）
node scripts/e2e-agent-panel.mjs     # 对话面板 + 确认卡
node scripts/load-test.mjs --n=50    # 并发压测：同 version 抢更新 / 同幂等键 / 独立创建
node scripts/a11y-contrast.mjs       # 前端配色对比度自检（WCAG AA，不达标退出码 1）
node scripts/regression-bugs.mjs     # 缺陷回归：16 条曾经真实失败的行为（幂等隔离/会话越权/trace 长 JSON/4xx 语义）
py -3.11 eval/run.py                 # 60 条用例 + 四组消融
py -3.11 eval/ablation_faults.py     # 故障注入消融（第 0 层校验 + 同 key 幂等）
py -3.11 eval/fault_idem.py          # E2 响应丢失注入：开/关幂等各 12 次创建，比落库条数
```
