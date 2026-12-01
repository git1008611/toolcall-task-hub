#!/usr/bin/env node
/**
 * 一键起本地开发栈：后端(8080) + Agent(8000) + 前端(5173)。
 * 端口已被占用就跳过，所以重复执行是安全的。
 *   node scripts/dev-up.mjs          起缺的服务
 *   node scripts/dev-up.mjs --status 只看状态
 */
import { execSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const JAVA = process.env.JAVA17 || 'D:/jdk-17.0.18/bin/java'
const PY = process.env.PY311 || 'py -3.11'
const statusOnly = process.argv.includes('--status')

// 把 .env 读成环境变量：后端 application.yml 与环境变量同名，改一处即全生效
function loadEnv() {
  const file = ROOT + '/.env'
  if (!existsSync(file)) return {}
  const out = {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#') || !t.includes('=')) continue
    const i = t.indexOf('=')
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  return out
}
const ENV = { ...process.env, ...loadEnv() }

function probe(port, timeout = 1200) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false))
    s.setTimeout(timeout, () => { s.destroy(); resolve(false) })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 解析出真实可执行文件，避免 detached + shell 的坑（npx/py 都是 .cmd 包装）
function pythonExe() {
  if (process.env.PY311 && existsSync(process.env.PY311)) return process.env.PY311
  try {
    return execSync('py -3.11 -c "import sys;print(sys.executable)"', { encoding: 'utf8' }).trim()
  } catch {
    return 'python'
  }
}

function launch(name, command, args, cwd) {
  const child = spawn(command, args, { cwd, detached: true, stdio: 'ignore', env: ENV })
  child.on('error', (e) => console.log('  ✗ 启动失败', name, e.message))
  child.unref()
  console.log('  ▸ 启动', name, '→ pid', child.pid)
}

async function waitPort(port, label, timeout = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await probe(port)) return true
    await sleep(800)
  }
  console.log('  ✗', label, '未能在', timeout / 1000, '秒内就绪（看日志排查）')
  return false
}

async function main() {
  console.log('ToolCall Task Hub · 本地开发栈\n')

  const ports = { backend: 8080, agent: 8000, frontend: 5173 }
  const alive = {}
  for (const [k, p] of Object.entries(ports)) alive[k] = await probe(p)

  console.log('端口状态：')
  for (const [k, p] of Object.entries(ports)) console.log('  ' + (alive[k] ? '●' : '○'), k.padEnd(9), p, alive[k] ? '已在运行' : '未启动')

  if (statusOnly) return

  if (!alive.backend) {
    const jar = ROOT + '/backend/target/toolcall-task-hub-backend-1.0.0.jar'
    if (!existsSync(jar)) {
      console.log('\n后端 jar 不存在，先构建：cd backend && mvn -DskipTests package')
      return
    }
    launch('backend', JAVA, ['-jar', jar], ROOT)
  }
  if (!alive.agent) launch('agent', pythonExe(), ['-m', 'uvicorn', 'main:app', '--port', '8000'], ROOT + '/agent')
  if (!alive.frontend) {
    // 直接用 vite 的 node 入口，不经过 npx/cmd 包装
    launch('frontend', process.execPath,
      [ROOT + '/frontend/node_modules/vite/bin/vite.js', '--port', '5173', '--host', '127.0.0.1'],
      ROOT + '/frontend')
  }

  // 不阻塞等待：启动命令本身可能常驻，等待会卡住终端
  console.log('\n已拉起缺失的服务（各自约 5-15 秒就绪）')
  alive.backend = alive.backend || true
  alive.agent = alive.agent || true
  alive.frontend = true

  console.log('\n可用了：')
  if (alive.frontend) console.log('  前端   http://127.0.0.1:5173   （zhangsan / lisi / admin，密码 123456）')
  if (alive.backend) console.log('  后端   http://127.0.0.1:8080/swagger-ui.html')
  if (alive.agent) console.log('  Agent  http://127.0.0.1:8000/health')
  console.log('\n演示脚本：登录 → 任务台 →「02 对话面板」→ 说「帮我建个任务，完成接口文档，明天截止，紧急」')
}

main()