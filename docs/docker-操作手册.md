# Docker 操作手册（本机）

> 本项目是**软件工程毕业设计**：Docker 只负责两个中间件——MySQL 8（业务库/评测库）与 Redis 7（Agent 会话）。
> Spring Boot 后端、FastAPI Agent、Vue 前端都跑在本机进程中，不在容器里。
>
> 手册里的命令都在本机实测过；标注「你自己的终端」的命令（交互式 exec）要在带 TTY 的窗口里跑。

## 0. 环境事实

| 项 | 值 |
| --- | --- |
| Docker Desktop | `D:\Docker\Docker\Docker Desktop.exe`（启动方式见第 1 节） |
| docker CLI | `D:\Docker\Docker\resources\bin\docker.exe`（约 45MB）；该目录**已在用户 Path 里**，新开的终端直接 `docker` 即可 |
| 数据盘 | `D:\DockerData\disk\docker_data.vhdx`（WSL2 后端，随镜像与数据增长） |
| 容器编排 | 项目根 [docker-compose.yml](../docker-compose.yml) |
| 数据卷 | `item_tcth-mysql-data`、`item_tcth-redis-data`（前缀 = 目录名，见第 7 节的坑） |
| 镜像加速 | `%USERPROFILE%\.docker\daemon.json` 已配国内 mirror，重拉 `mysql:8.0` 约 90 秒 |

**旧窗口找不到 docker**：环境变量只对之后启动的进程生效。已经开着的 cmd/IDE 里 `docker` 仍是旧 PATH，重开窗口即可；临时用全路径也行：

```bash
"D:/Docker/Docker/resources/bin/docker.exe" ps
```

> Git Bash 里写 `timeout 8 docker ...` 可能报 `exit 126`：`resources\bin` 下同时有无扩展名的 sh 包装脚本和 `.exe`，`timeout` 无法 exec 脚本。限时探测请写全路径：`timeout 8 /d/Docker/Docker/resources/bin/docker.exe ...`。

## 1. 启动 / 停止 Docker

**图形方式（日常）**

1. 开始菜单搜 `Docker Desktop`，或双击 `D:\Docker\Docker\Docker Desktop.exe`
2. 等托盘小鲸鱼从动画变稳定（约 20–40 秒）
3. 就绪判据：`docker version` 里出现 **Server** 段

```bash
docker version --format '{{.Server.Version}}'   # 有输出 = 引擎已就绪
docker desktop status                            # 较新版本可直接看状态
```

**命令行方式**

```bash
"D:/Docker/Docker/Docker Desktop.exe" &          # 后台拉起 GUI + 引擎
```

**停止**：托盘右键 → Quit Docker Desktop；或 `docker desktop stop`（较新版本）。

**引擎没起来时项目什么表现**：13306 / 6380 都不监听，后端启动直接报 `Communications link failure`。这不是代码问题，先把 Docker Desktop 起来。

## 2. 容器清单

| 容器 | 镜像 | 宿主端口 | 说明 |
| --- | --- | --- | --- |
| `tcth-mysql` | mysql:8.0 | **13306** → 3306 | 库 `tcth`（演示）+ `tcth_eval`（评测） |
| `tcth-redis` | redis:7-alpine | **6380** → 6379 | 会话 `session:{uid}:{sid}`、确认门 `pending:{uid}:{sid}:{token}` |

- 端口刻意避让：本机 3306 被 MySQL 5.7 占、6379 被占；3307 转发会卡死 MySQL 握手包，所以用 **13306**。
- 两个容器都是 `restart: unless-stopped`：Docker Desktop 起来后容器自动恢复（除非你 `stop`/`down` 过）。
- 健康检查 5s 一次：MySQL 用 `mysqladmin ping`，Redis 用 `redis-cli ping`。

## 3. 日常命令

先 `cd` 到项目根（compose 文件在那里，且路径决定卷名前缀）。

```bash
docker compose ps                    # 状态 / 端口 / healthy
docker compose up -d                 # 按 compose 起（已在跑则无操作）
docker compose stop                  # 停容器（保留，下次 start 恢复）
docker compose start                 # 再起
docker compose restart mysql         # 只重启 MySQL
docker compose down                  # 删容器（数据卷保留，数据不丢）
docker compose logs -f --tail 50 mysql
docker compose port mysql 3306       # 看端口映射
docker inspect --format "{{.Name}} -> {{.State.Health.Status}}" tcth-mysql tcth-redis
```

> 项目根还有 `./dev.sh`（一键起中间件 + 三个本机进程）。它**发现 13306/6380 已在监听就跳过 docker compose**，重复执行安全。

## 4. 进 MySQL

交互式（**在你自己的终端**里跑，非 TTY 环境会报 "the input device is not a TTY"）：

```bash
docker exec -it tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 tcth
```

进去之后常用检查：

```sql
SHOW TABLES;                                   -- 7 张表
SELECT id,title,status,priority FROM task;     -- 12 条种子任务
SELECT * FROM task_event ORDER BY id DESC LIMIT 5;
SELECT * FROM idem_record ORDER BY created_at DESC LIMIT 5;
SELECT * FROM agent_turn ORDER BY id DESC LIMIT 3;
SELECT * FROM tool_call_log ORDER BY id DESC LIMIT 3;
\q
```

非交互跑一句：

```bash
docker exec tcth-mysql mysql -uroot -proot --get-server-public-key \
  -e "SELECT COUNT(*) AS tasks FROM tcth.task;"
```

> 会打印 `Using a password on the command line interface can be insecure`，不影响结果。
> 不带 `--get-server-public-key` 时，MySQL 8 的 caching_sha2 认证可能报 `Public Key Retrieval is not allowed`。

## 5. 导入 / 备份 / 恢复

```bash
# 导入种子（Git Bash / cmd；含中文必须带 --default-character-set=utf8mb4）
docker exec -i tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 tcth \
  < backend/src/main/resources/seed.sql

# 备份（存到当前目录）
docker exec tcth-mysql mysqldump -uroot -proot \
  --default-character-set=utf8mb4 --databases tcth tcth_eval \
  > backup-$(date +%Y%m%d).sql

# 恢复
docker exec -i tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 < backup.sql
```

**PowerShell 里 `<` 是保留符号**，要用管道：

```powershell
Get-Content backend\src\main\resources\seed.sql -Raw |
  docker exec -i tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 tcth
```

## 6. Redis

```bash
docker exec -it tcth-redis redis-cli        # 交互式（你自己的终端）
```

```redis
DBSIZE                          -- key 总数
KEYS session:*                  -- 形如 session:1:web-1（uid:sid）
TTL  session:1:web-1            -- 剩余过期秒数（默认 1800）
GET  session:1:web-1            -- 会话 JSON：messages / last_task / last_list
KEYS pending:*                  -- 确认门挂起：pending:{uid}:{sid}:{token}
DEL  pending:1:web-1:abc123     -- 手动作废一个待确认操作
FLUSHDB                         -- 清空会话（不影响 MySQL 里的任务数据）
```

> 会话键从 2026-11-29 起带 uid 前缀（`session:{uid}:{sid}`）。看到旧格式 `session:web-1` 是升级前残留，`FLUSHDB` 清掉即可。

## 7. 数据卷与彻底重置

```bash
docker volume ls
docker volume inspect item_tcth-mysql-data --format "{{.Mountpoint}}"
```

彻底重置（**会删数据卷，不可恢复**）：

```bash
docker compose down -v
docker compose up -d
# 等 healthy 后重灌种子
docker exec -i tcth-mysql mysql -uroot -proot --default-character-set=utf8mb4 tcth \
  < backend/src/main/resources/seed.sql
```

> **卷名前缀 = compose 项目名 = 目录名**。本目录叫 `item`，所以是 `item_tcth-mysql-data`。
> 如果把文件夹改名（例如 `toolcall-task-hub`），compose 会当成新项目、建新卷，旧数据看起来"消失"（其实在旧卷里）。
> 解决：保留目录名，或显式指定项目名：`docker compose -p item ps`。

## 8. 排错

| 现象 | 原因 / 解法 |
| --- | --- |
| `docker: command not found` | 旧窗口没继承 PATH：重开终端；或临时用全路径 |
| `Cannot connect to the Docker daemon` / `pipe ... not found` | Docker Desktop 没启动或还在启动：等托盘稳定，`docker version` 出现 Server 段 |
| `permission denied ... npipe` | 受限沙箱/受管环境拦截命名管道（**不是 Docker 权限问题**）：在你自己的终端执行，别据此重装 |
| 后端报 `Communications link failure` | MySQL 容器没起：`docker compose ps` 确认，再 `docker compose up -d` |
| `Public Key Retrieval is not allowed` | MySQL 8 caching_sha2：JDBC 加 `useSSL=false&allowPublicKeyRetrieval=true`，CLI 加 `--get-server-public-key` |
| 中文变乱码 | 缺 `--default-character-set=utf8mb4`；验证 `SELECT HEX(display_name) FROM sys_user WHERE id=1` 应含 `E5BCA0E4B889`（张三） |
| 容器 Exited / 引擎空闲后失联 | Docker Desktop 的 Resource Saver 休眠：`Settings → Resources → Resource Saver` 关掉，或 `docker desktop restart` |
| 13306 连不上但容器 healthy | 端口转发异常：`docker compose restart mysql`；仍不行重启 Docker Desktop |
| 健康检查一直 `starting` | MySQL 首次初始化数据卷需要 20–30 秒，等 `healthy` 再起后端 |
| `port is already allocated` | 13306/6380 被占：`netstat -ano \| findstr :13306` 找 PID 处理 |
| WSL 报错 | Docker Desktop → Troubleshoot → Restart；确认 BIOS 虚拟化与 WSL2 已启用 |

## 9. 提醒

- `docker compose down -v` 会同时清掉 MySQL 数据与 Redis 会话，演示前别手滑。
- compose 里的 `root/root` 是**本地开发**口令，别搬到任何公网环境。
- 改端口要同步三处：`docker-compose.yml`（宿主端口）、`.env`（`DB_URL` / `REDIS_PORT`）、`backend/src/main/resources/application.yml`（默认值）。
- 演示前 30 秒检查：`docker compose ps` 两行 healthy → `./dev.sh`（或手动起三件套）→ 浏览器 http://127.0.0.1:5173 用 `zhangsan / 123456` 登录。
