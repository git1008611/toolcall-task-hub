#!/usr/bin/env bash
# ============================================================
# 一键启动：MySQL/Redis 容器 + 后端(8080) + Agent(8000) + 前端(5173)
#   用法：./dev.sh            起全部（缺什么补什么）
#         ./dev.sh --status   只看端口状态
#         Ctrl+C 一次停掉本次启动的三个进程（容器保留）
# ============================================================
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)

JAVA17=${JAVA17:-D:/jdk-17.0.18}
JAVA_BIN="$JAVA17/bin/java"
JAR=backend/target/toolcall-task-hub-backend-1.0.0.jar
API=http://127.0.0.1:8080
AGENT=http://127.0.0.1:8000
WEB=http://127.0.0.1:5173

# 端口探测用 node：Git Bash 的 /dev/tcp 在 MSYS 下不可用，而前端本来就依赖 node
port_open() {
  node -e "const s=require('net').connect({host:'127.0.0.1',port:$1});s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));s.setTimeout(1200,()=>{s.destroy();process.exit(1)})" >/dev/null 2>&1
}

if [ "${1:-}" = "--status" ]; then
  for p in 8080 8000 5173 13306 6380; do
    if port_open "$p"; then echo "  $p   listening"; else echo "  $p   -"; fi
  done
  exit 0
fi

# ---------- 0. 配置 ----------
if [ ! -f .env ]; then
  cp .env.example .env
  echo "[env] 已从 .env.example 生成 .env（LLM key 可留占位符，会自动降级 mock）"
fi

# ---------- 1. 中间件 ----------
if port_open 13306 && port_open 6380; then
  echo "[db ] MySQL/Redis 已在运行，跳过 docker compose"
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "[x] 没找到 docker：请先安装并启动 Docker Desktop" >&2
    exit 1
  fi
  docker compose up -d
fi
printf "[db ] 等待 MySQL 13306 "
for _ in $(seq 1 90); do
  port_open 13306 && break
  printf "."
  sleep 1
done
echo " ok"

# ---------- 2. 依赖与构建（只在缺失时做，避免每次等待） ----------
if [ ! -d frontend/node_modules ]; then
  echo "[web] 安装前端依赖（首次约 1-2 分钟）"
  (cd frontend && npm install --ignore-scripts)
fi
if [ ! -f "$JAR" ]; then
  echo "[api] 打包后端（首次约 1 分钟）"
  (cd backend && JAVA_HOME="$JAVA17" mvn -DskipTests -q package)
fi
if command -v py >/dev/null 2>&1 && py -3.11 -c "import fastapi" >/dev/null 2>&1; then
  AGENT_PY=(py -3.11)
elif python -c "import fastapi" >/dev/null 2>&1; then
  AGENT_PY=(python)
else
  echo "[x] 没找到装了 fastapi 的 Python 3.11：py -3.11 -m pip install -r agent/requirements.txt" >&2
  exit 1
fi

# ---------- 3. 起三个进程 ----------
pids=()
cleanup() {
  echo
  echo "[stop] 关闭本次启动的进程（容器保留，docker compose down 可停）"
  for pid in "${pids[@]:-}"; do kill "$pid" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT INT TERM

if ! port_open 8080; then
  "$JAVA_BIN" -jar "$JAR" >/tmp/tcth-backend.log 2>&1 &
  pids+=($!)
fi
if ! port_open 8000; then
  ( cd agent && exec "${AGENT_PY[@]}" -m uvicorn main:app --port 8000 ) >/tmp/tcth-agent.log 2>&1 &
  pids+=($!)
fi
if ! port_open 5173; then
  ( cd frontend && exec npm run dev -- --host 127.0.0.1 ) >/tmp/tcth-web.log 2>&1 &
  pids+=($!)
fi

printf "[api ] 等待后端就绪 "
for _ in $(seq 1 60); do
  curl -sf -o /dev/null "$API/v3/api-docs" && break
  printf "."
  sleep 1
done
echo " ok"

cat <<EOF

  前端   $WEB        （zhangsan / lisi / admin，密码 123456）
  后端   $API/swagger-ui.html
  Agent  $AGENT/health

  日志：/tmp/tcth-backend.log  /tmp/tcth-agent.log  /tmp/tcth-web.log
  Ctrl+C 停止本次启动的进程；容器用 docker compose down 停（不要加 -v，会清库）

EOF

wait
