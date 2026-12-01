// D6 验收：trace 落库 + 排查接口 + 限流
const AGENT = 'http://127.0.0.1:8000'
const API = 'http://127.0.0.1:8080'
const results = []
let n = 0
const check = (name, ok, extra = '') => {
  n++; results.push({ name, ok: !!ok })
  console.log((ok ? 'PASS' : 'FAIL') + ' #' + n + ' ' + name + (ok ? '' : '  << ' + extra))
}
async function req(url, { method = 'GET', token, body, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = 'Bearer ' + token
  if (body !== undefined) h['Content-Type'] = 'application/json'
  const r = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, j }
}
const login = async (u) => (await req(API + '/api/auth/login', { method: 'POST', body: { username: u, password: '123456' } })).j.data
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const zhang = await login('zhangsan')
const li = await login('lisi')
const sid = 'd6-' + Date.now()

const r = await req(AGENT + '/chat', {
  method: 'POST', token: zhang.token,
  body: { message: '列出我的待办任务', sessionId: sid }
})
const turnId = r.j?.data?.turn_id
check('对话返回 turn_id', !!turnId, JSON.stringify(r.j).slice(0, 120))

// trace 是异步上报的，给它一点时间
let trace = null
for (let i = 0; i < 15; i++) {
  const q = await req(API + '/api/agent/turns/' + turnId, { token: zhang.token })
  if (q.status === 200 && q.j?.code === 0) { trace = q.j.data; break }
  await sleep(300)
}
check('trace 已落库（GET /api/agent/turns/{id}）', !!trace, 'timeout')
check('记录了用户输入与状态', trace?.userInput?.includes('待办') && trace?.status === 'OK', JSON.stringify(trace && { s: trace.status, i: trace.userInput }))
check('记录了调用次数与延迟', trace?.toolCallCnt >= 1 && trace?.latencyMs >= 0, JSON.stringify(trace && { c: trace.toolCallCnt, ms: trace.latencyMs }))
check('tool_call_log 含工具名与参数', !!trace?.toolCalls?.[0]?.toolName && !!trace?.toolCalls?.[0]?.argsJson, JSON.stringify(trace?.toolCalls?.[0]))
check('tool_call_log 含 resultJson 与耗时', !!trace?.toolCalls?.[0]?.resultJson && trace?.toolCalls?.[0]?.latencyMs >= 0, '')
check('usage 有 token 统计', (trace?.usage?.promptTokens || 0) > 0, JSON.stringify(trace?.usage))

// 权限：他人看不到我的 trace
const other = await req(API + '/api/agent/turns/' + turnId, { token: li.token })
check('他人查询 trace → 404', other.status === 404, String(other.status))
const admin = await login('admin')
const adm = await req(API + '/api/agent/turns/' + turnId, { token: admin.token })
check('ADMIN 可查任意 trace', adm.status === 200 && adm.j?.code === 0, String(adm.status))

// 上报只接受服务令牌
const forged = await req(API + '/internal/turns', {
  method: 'POST', token: zhang.token,
  body: { turnId: 't_forged_' + Date.now(), sessionId: 'x', userId: 1, status: 'OK' }
})
check('user 令牌伪造 trace 上报 → 403', forged.status === 403, String(forged.status))

// 限流：单独起一个 RATE_LIMIT_PER_MIN=10 的实例验证（不影响主实例的联调体验）
{
  const { spawn } = await import('node:child_process')
  const proc = spawn('py', ['-3.11', '-m', 'uvicorn', 'main:app', '--port', '8060'], {
    cwd: 'agent', env: { ...process.env, RATE_LIMIT_PER_MIN: '10' }, stdio: 'ignore', shell: true
  })
  let limited = false
  try {
    for (let i = 0; i < 40; i++) {
      const ok = await fetch('http://127.0.0.1:8060/health').then((r) => r.ok).catch(() => false)
      if (ok) break
      await sleep(500)
    }
    for (let i = 0; i < 13; i++) {
      const x = await req('http://127.0.0.1:8060/chat', { method: 'POST', token: zhang.token, body: { message: '列出我的待办任务', sessionId: sid + '-rl' } })
      if (x.status === 429) { limited = true; break }
    }
  } finally {
    proc.kill()
  }
  check('单用户每分钟 10 次 → 第 11 次 429', limited, 'not limited')
}

console.log('\n==== D6 验收: ' + results.filter((x) => x.ok).length + '/' + results.length + ' 通过 ====')
if (results.some((x) => !x.ok)) process.exit(1)
