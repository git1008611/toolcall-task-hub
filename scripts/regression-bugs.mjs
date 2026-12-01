// 缺陷回归脚本：node scripts/regression-bugs.mjs
// 覆盖 2026-11-29 代码审查发现并修复的缺陷（每条对应一个曾经真实失败的行为）。
// 依赖：后端 8080 + Agent 8000 在跑；会写入少量 REVIEW- 前缀数据，跑完用 CleanupEval.java 清场。
import { readFileSync } from 'node:fs'

const API = 'http://127.0.0.1:8080'
const AGENT = 'http://127.0.0.1:8000'
const results = []
let seq = 0
const check = (name, ok, extra = '') => {
  seq++
  results.push({ name, ok: !!ok, extra })
  console.log((ok ? 'PASS' : 'FAIL') + ' #' + seq + ' ' + name + (ok ? '' : '  << ' + extra))
}
const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/)
  .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))

async function req(base, method, path, { token, body, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = 'Bearer ' + token
  if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json'
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let j = null
  try { j = JSON.parse(text) } catch {}
  return { status: r.status, j, text }
}
// 登录信封是 { data: { token, user: { id, ... } } }：id 在 data.user 里，别写成 data.id
const login = async (u) => {
  const d = (await req(API, 'POST', '/api/auth/login', { body: { username: u, password: '123456' } })).j.data
  return { token: d.token, id: d.user.id }
}

const zhang = await login('zhangsan')
const li = await login('lisi')
const admin = await login('admin')
const RUN = 'REVIEW-' + Date.now()

// 1) 幂等键按用户隔离：B 用 A 的键不应拿到 A 的任务
{
  const key = RUN + '-idem'
  const a = await req(API, 'POST', '/api/tasks', { token: zhang.token, body: { title: RUN + '-A' }, headers: { 'Idempotency-Key': key } })
  const b = await req(API, 'POST', '/api/tasks', { token: li.token, body: { title: RUN + '-B' }, headers: { 'Idempotency-Key': key } })
  const creatorOfB = b.j?.data?.creatorId
  const liSeesB = await req(API, 'GET', '/api/tasks?keyword=' + encodeURIComponent(RUN + '-B'), { token: li.token })
  check('幂等键跨用户隔离：同键不返回他人任务', b.j?.code === 0 && creatorOfB === li.id,
    'creatorId=' + creatorOfB + ' zhang=' + zhang.id + ' li=' + li.id)
  check('幂等键跨用户隔离：B 的建单真实落库', liSeesB.j?.data?.total === 1, 'total=' + liSeesB.j?.data?.total)
}

// 2) trace 长 JSON 不再 500（原本 2000 字符截断写坏 JSON 列）
{
  const t = await req(API, 'POST', '/internal/token', { headers: { 'X-Service-Secret': env.INTERNAL_SECRET } })
  const svc = t.j?.data?.token
  const big = JSON.stringify({ description: 'x'.repeat(3000), zh: '中文'.repeat(500) })
  const turnId = 't_rg_' + Date.now()
  const r = await req(API, 'POST', '/internal/turns', {
    token: svc, headers: { 'X-On-Behalf-Of': String(zhang.id) },
    body: { turnId, sessionId: 'rg', userId: zhang.id, status: 'OK', userInput: '长参数回归',
      toolCalls: [{ seq: 1, toolName: 'create_task', ok: true, argsJson: big, resultJson: big }] }
  })
  check('trace 超长合法 JSON 落库 → 200', r.status === 200 && r.j?.code === 0, r.status + ' ' + r.text.slice(0, 120))
  const back = await req(API, 'GET', '/api/agent/turns/' + turnId, { token: zhang.token })
  check('trace 回读参数未被截断成非法 JSON', back.j?.code === 0 && back.j?.data?.toolCalls?.[0]?.argsJson?.length > 2000,
    'len=' + (back.j?.data?.toolCalls?.[0]?.argsJson || '').length)
}

// 3) 框架 4xx 不应变 500
{
  const m = await req(API, 'DELETE', '/api/tasks/1', { token: zhang.token })
  check('不支持的方法 → 405（不是 500）', m.status === 405, String(m.status))
  const ct = await req(API, 'PUT', '/api/tasks/1', { token: zhang.token, headers: { 'Content-Type': 'text/plain' }, body: 'x' })
  check('不支持的 Content-Type → 415（不是 500）', ct.status === 415, String(ct.status))
  const nf = await req(API, 'GET', '/api/nope', { token: zhang.token })
  check('不存在的路径 → 404（不是 500）', nf.status === 404, String(nf.status))
}

// 4) 分页偏移溢出
{
  const r = await req(API, 'GET', '/api/tasks?page=2147483647&size=100', { token: zhang.token })
  check('page 极大 → 400 或空页，不是 500', r.status < 500, String(r.status))
}

// 5) X-Turn-Id 超长不应 500 且业务不回滚
{
  const c = await req(API, 'POST', '/api/tasks', { token: zhang.token, body: { title: RUN + '-turn' } })
  const id = c.j?.data?.id
  const r = await req(API, 'PATCH', '/api/tasks/' + id + '/status', {
    token: zhang.token, headers: { 'X-Turn-Id': 'x'.repeat(120) }, body: { to: 'IN_PROGRESS', from: 'TODO', version: 0 }
  })
  check('超长 X-Turn-Id → 不 500 且变更生效', r.status === 200 && r.j?.data?.status === 'IN_PROGRESS', r.status + ' ' + r.text.slice(0, 120))
}

// 6) 同 turnId 并发上报 → 都 200，一次 deduplicated
{
  const t = await req(API, 'POST', '/internal/token', { headers: { 'X-Service-Secret': env.INTERNAL_SECRET } })
  const svc = t.j?.data?.token
  const turnId = 't_race_' + Date.now()
  const body = { turnId, sessionId: 'rg', userId: zhang.id, status: 'OK' }
  const hdr = { 'X-On-Behalf-Of': String(zhang.id) }
  const [a, b] = await Promise.all([
    req(API, 'POST', '/internal/turns', { token: svc, headers: hdr, body }),
    req(API, 'POST', '/internal/turns', { token: svc, headers: hdr, body })
  ])
  const codes = [a.status, b.status]
  const dedup = [a.j?.data?.deduplicated, b.j?.data?.deduplicated]
  check('同 turnId 并发上报 → 两个都 200', codes.every((s) => s === 200), codes.join(','))
  check('同 turnId 并发上报 → 恰好一次 deduplicated', dedup.filter(Boolean).length === 1, JSON.stringify(dedup))
}

// 7) clearDueDate 清空截止日
{
  const c = await req(API, 'POST', '/api/tasks', { token: zhang.token, body: { title: RUN + '-due', dueDate: '2026-12-31' } })
  const id = c.j?.data?.id
  const r = await req(API, 'PUT', '/api/tasks/' + id, {
    token: zhang.token,
    body: { title: RUN + '-due', description: null, priority: 'MEDIUM', dueDate: null, clearDueDate: true }
  })
  check('clearDueDate:true → 截止日被清空', r.j?.code === 0 && r.j?.data?.dueDate === null, JSON.stringify(r.j?.data?.dueDate))
}

// 8) Agent 会话必须绑定用户
{
  const noAuth = await req(AGENT, 'GET', '/sessions/web-' + zhang.id)
  check('无 token 读 /sessions → 401/403', noAuth.status === 401 || noAuth.status === 403, String(noAuth.status))
  const liReadsZhang = await req(AGENT, 'GET', '/sessions/web-' + zhang.id, { token: li.token })
  check('lisi 读 zhangsan 的 session → 拒绝', liReadsZhang.status === 403 || liReadsZhang.status === 404, String(liReadsZhang.status))
  const liChat = await req(AGENT, 'POST', '/chat', { token: li.token, body: { message: '列出我的待办任务', sessionId: 'web-' + zhang.id } })
  check('lisi 用 zhangsan 的 sessionId 对话 → 拒绝', liChat.status === 403 || liChat.status === 404, String(liChat.status))
}

// 9) 同参两次创建：不能用幂等吞掉第二次
{
  const msg = '新建任务「' + RUN + '-dup」'
  const a = await req(AGENT, 'POST', '/chat', { token: zhang.token, body: { message: msg, sessionId: 'rg-' + Date.now() } })
  const b = await req(AGENT, 'POST', '/chat', { token: zhang.token, body: { message: msg, sessionId: 'rg-' + Date.now() } })
  const rows = await req(API, 'GET', '/api/tasks?keyword=' + encodeURIComponent(RUN + '-dup'), { token: admin.token })
  check('同参两次创建 → 落库 2 条', rows.j?.data?.total === 2, 'total=' + rows.j?.data?.total + ' a=' + a.j?.data?.status + ' b=' + b.j?.data?.status)
}

const failed = results.filter((r) => !r.ok).length
console.log('\n==== 缺陷回归：' + (results.length - failed) + '/' + results.length + ' 通过 ====')
process.exit(failed === 0 ? 0 : 1)
