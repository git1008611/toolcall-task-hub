// 并发压测：node scripts/load-test.mjs [--n 50] [--keep]
// 三个场景（都是「同一毫秒大量请求打同一条数据」这类真实故障源）：
//   A 同一任务 n 并发状态变更（同 from/version）→ 条件更新只允许一条赢
//   B 同一 Idempotency-Key n 并发创建        → 幂等键只允许落一条
//   C n 并发独立创建                        → 测吞吐与延迟分位（无冲突基线）
// 断言不通过时退出码 1；--keep 保留压测数据（默认也不删，由 scripts/CleanupEval.java 统一清场）
const BASE = 'http://127.0.0.1:8080'
const N = Number((process.argv.find((a) => a.startsWith('--n=')) || '--n=50').split('=')[1]) || 50
const RUN = 'load' + Date.now()

const pct = (arr, p) => {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]
}
async function req(method, path, { token, body, headers } = {}) {
  const h = { ...(headers || {}) }
  if (token) h.Authorization = 'Bearer ' + token
  if (body !== undefined) h['Content-Type'] = 'application/json'
  const t0 = performance.now()
  const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const ms = performance.now() - t0
  let j = null
  try { j = await r.json() } catch {}
  return { status: r.status, j, ms }
}
const login = async (u) => {
  const r = await req('POST', '/api/auth/login', { body: { username: u, password: '123456' } })
  return r.j.data
}
const tally = (list, key = (x) => x.j?.code) => {
  const m = new Map()
  for (const x of list) m.set(key(x), (m.get(key(x)) || 0) + 1)
  return Object.fromEntries([...m.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
}

const zhang = await login('zhangsan')
const admin = await login('admin')
const rows = []
let failed = 0
const check = (name, ok, detail) => {
  rows.push({ name, ok, detail })
  if (!ok) failed++
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + '  ' + detail)
}

// ---------- A. 条件更新：n 并发同 version 抢同一次迁移 ----------
{
  const c = await req('POST', '/api/tasks', { token: zhang.token, body: { title: '压测A_状态竞争_' + RUN } })
  const id = c.j.data.id
  const body = { to: 'IN_PROGRESS', from: 'TODO', version: 0 }
  const t0 = performance.now()
  const rs = await Promise.all(Array.from({ length: N }, () =>
    req('PATCH', '/api/tasks/' + id + '/status', { token: zhang.token, body })))
  const wall = Math.round(performance.now() - t0)
  const t = tally(rs)
  const wins = rs.filter((r) => r.j?.code === 0).length
  const detail = await req('GET', '/api/tasks/' + id, { token: zhang.token })
  check('A ' + N + ' 并发状态变更 → 恰 1 成功', wins === 1, JSON.stringify(t))
  check('A 最终状态 IN_PROGRESS / version=1', detail.j?.data?.status === 'IN_PROGRESS' && detail.j?.data?.version === 1,
    'status=' + detail.j?.data?.status + ' v=' + detail.j?.data?.version)
  const ev = await req('GET', '/api/tasks/' + id + '/events', { token: zhang.token })
  const changes = (ev.j?.data || []).filter((e) => e.eventType === 'STATUS_CHANGE').length
  check('A 审计只写 1 条 STATUS_CHANGE（失败请求不留痕）', changes === 1, 'events=' + changes)
  rows.push({ note: 'A 用时 ' + wall + 'ms，p95 ' + Math.round(pct(rs.map((r) => r.ms), 0.95)) + 'ms' })
}

// ---------- B. 幂等键：n 并发同一个键 ----------
{
  const title = '压测B_幂等_' + RUN
  const key = 'load-idem-' + RUN
  const body = { title, priority: 'LOW' }
  const t0 = performance.now()
  const rs = await Promise.all(Array.from({ length: N }, () =>
    req('POST', '/api/tasks', { token: zhang.token, body, headers: { 'Idempotency-Key': key } })))
  const wall = Math.round(performance.now() - t0)
  const t = tally(rs)
  const ids = new Set(rs.filter((r) => r.j?.code === 0).map((r) => r.j?.data?.id))
  const okCount = rs.filter((r) => r.j?.code === 0).length
  const cnt = await req('GET', '/api/tasks?keyword=' + encodeURIComponent(title) + '&size=100', { token: admin.token })
  check('B ' + N + ' 并发同幂等键 → 落库仅 1 条', cnt.j?.data?.total === 1, JSON.stringify(t) + ' rows=' + cnt.j?.data?.total)
  check('B 成功响应指向同一 id', ids.size === 1, 'ids=' + [...ids].join(',') + ' ok=' + okCount)
  rows.push({ note: 'B 用时 ' + wall + 'ms' })
}

// ---------- C. 无冲突基线：n 并发独立创建 ----------
{
  const t0 = performance.now()
  const rs = await Promise.all(Array.from({ length: N }, (_, i) =>
    req('POST', '/api/tasks', { token: zhang.token, body: { title: '压测C_独立_' + RUN + '_' + i, priority: 'LOW' } })))
  const wall = Math.round(performance.now() - t0)
  const lat = rs.map((r) => r.ms)
  const ok = rs.filter((r) => r.j?.code === 0).length
  check('C ' + N + ' 并发独立创建全部成功', ok === N, 'ok=' + ok + '/' + N)
  rows.push({ note: 'C 墙钟 ' + wall + 'ms，吞吐 ' + Math.round((N / wall) * 1000) + ' req/s，p50 ' +
    Math.round(pct(lat, 0.5)) + 'ms，p95 ' + Math.round(pct(lat, 0.95)) + 'ms，max ' + Math.round(Math.max(...lat)) + 'ms' })
}

console.log('\n==== 压测汇总 N=' + N + ' ====')
for (const r of rows) console.log(r.note ? '· ' + r.note : (r.ok ? 'PASS ' : 'FAIL ') + r.name)
console.log(failed === 0 ? '\n==== 全部通过 ====' : '\n==== ' + failed + ' 项失败 ====')
process.exit(failed === 0 ? 0 : 1)
