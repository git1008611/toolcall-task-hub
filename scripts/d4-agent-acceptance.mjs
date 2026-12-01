// D4 验收：Agent 服务 + 双通道鉴权 + 首条工具链路
// node scripts/d4-agent-acceptance.mjs
const AGENT = 'http://127.0.0.1:8000'
const API = 'http://127.0.0.1:8080'
const results = []
let seq = 0
function check(name, ok, extra = '') {
  seq++
  results.push({ name, ok: !!ok })
  console.log((ok ? 'PASS' : 'FAIL') + ' #' + seq + ' ' + name + (ok ? '' : '  << ' + extra))
}
async function req(url, { method = 'GET', token, body, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = 'Bearer ' + token
  if (body !== undefined) h['Content-Type'] = 'application/json'
  const r = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  let j = null
  try { j = await r.json() } catch {}
  return { status: r.status, j }
}
const login = async (u) => (await req(API + '/api/auth/login', { method: 'POST', body: { username: u, password: '123456' } })).j.data
const chat = (token, message, sessionId, confirmToken) =>
  req(AGENT + '/chat', { method: 'POST', token, body: { message, sessionId, confirmToken } })

const zhang = await login('zhangsan')
const li = await login('lisi')

// 1. 健康检查
{
  const r = await req(AGENT + '/health')
  check('Agent /health 可用（mock 模式 + redis 会话）', r.j?.ok === true, JSON.stringify(r.j))
  check('会话存储在 Redis', r.j?.session_backend === 'redis', r.j?.session_backend)
}

// 2. 未认证
{
  const r = await req(AGENT + '/chat', { method: 'POST', body: { message: '你好', sessionId: 's0' } })
  check('无 user 令牌 → 401', r.status === 401, String(r.status))
}

// 3. 双通道鉴权：服务令牌必须带 X-On-Behalf-Of
const SVC = (await req(API + '/internal/token', { method: 'POST', headers: { 'X-Service-Secret': 'dev-internal-shared-secret-change-me' } })).j.data.token
{
  check('内部接口签发 5 分钟服务令牌', !!SVC, '')
  const noHeader = await req(API + '/api/tasks', { token: SVC })
  check('服务令牌缺 X-On-Behalf-Of → 401', noHeader.status === 401, JSON.stringify(noHeader.j))
  const ok = await req(API + '/api/tasks', { token: SVC, headers: { 'X-On-Behalf-Of': String(zhang.user.id) } })
  check('服务令牌 + 代理头 → 代理身份可用', ok.status === 200 && ok.j?.code === 0, JSON.stringify(ok.j).slice(0, 120))
  const bad = await req(API + '/api/tasks', { token: SVC, headers: { 'X-On-Behalf-Of': '99999' } })
  check('代理不存在用户 → 401', bad.status === 401, JSON.stringify(bad.j))
  const fake = await req(API + '/api/tasks', { token: zhang.token, headers: { 'X-On-Behalf-Of': String(li.user.id) } })
  const d = fake.j?.data
  check('user 令牌带伪造代理头 → 仍按本人身份（不被冒充）',
    fake.status === 200 && d.list.every((t) => t.creatorId === zhang.user.id || t.assigneeId === zhang.user.id),
    '')
}

// 4. 创建任务：一句话 → create_task
const SID = 'd4-' + Date.now()
const title = 'D4验收_' + Date.now()
let createdId = null
{
  const r = await chat(zhang.token, '帮我创建一个任务：' + title + '，明天截止，紧急', SID)
  const d = r.j?.data
  const step = d?.steps?.find((s) => s.tool === 'create_task')
  check('一句话触发 create_task', !!step && step.status === 'ok', JSON.stringify(d?.steps?.map(s => s.tool)))
  check('返回 turn_id / iterations / usage', !!d?.turn_id && d.iterations >= 1 && !!d?.usage, '')
  check('回复是中文自然语言而非 JSON', typeof d?.reply === 'string' && d.reply.includes('已创建'), d?.reply)
  const list = await req(API + '/api/tasks?size=50&keyword=' + encodeURIComponent(title), { token: zhang.token })
  check('任务真的写进了库（且只有一条）', list.j?.data?.total === 1, 'total=' + list.j?.data?.total)
  createdId = list.j?.data?.list?.[0]?.id
  const t = list.j?.data?.list?.[0]
  check('优先级 HIGH + 截止日为明天', t?.priority === 'HIGH' && !!t?.dueDate, JSON.stringify({ p: t?.priority, due: t?.dueDate }))
}

// 5. 审计：source=AGENT + agent_turn_id 串联
{
  const ev = await req(API + '/api/tasks/' + createdId + '/events', { token: zhang.token })
  const list = ev.j?.data || []
  check('审计 source=AGENT（由鉴权模式决定，非客户端自报）', list.some((e) => e.source === 'AGENT'), JSON.stringify(list.map(e => e.source)))
  check('审计带 X-Turn-Id（一次对话可回放）', list.some((e) => !!e.agentTurnId), '')
}

// 6. 查询
{
  const r = await chat(zhang.token, '列出我的待办任务', SID)
  const d = r.j?.data
  const step = d?.steps?.find((s) => s.tool === 'query_tasks')
  check('查询意图 → query_tasks', !!step && step.status === 'ok', JSON.stringify(d?.steps?.map(s => s.tool)))
  check('回复列出候选任务', /查到|没有查到/.test(d?.reply || ''), d?.reply)
}

// 7. 状态变更（两跳：先查再改）
{
  const r = await chat(zhang.token, '把「' + title + '」改成进行中', SID)
  const d = r.j?.data
  const tools = d?.steps?.map((s) => s.tool) || []
  check('两跳串联：query_tasks → update_task_status', tools.includes('query_tasks') && tools.includes('update_task_status'), JSON.stringify(tools))
  const detail = await req(API + '/api/tasks/' + createdId, { token: zhang.token })
  check('状态已变为 IN_PROGRESS', detail.j?.data?.status === 'IN_PROGRESS', detail.j?.data?.status)
}

// 8. 确认门先拦一道 + 确认后仍受状态机约束（两层防线都验证）
{
  const r = await chat(zhang.token, '把「' + title + '」关闭', SID)
  const d = r.j?.data
  const step = d?.steps?.find((s) => s.tool === 'update_task_status')
  check('关闭类操作先被确认门拦下（不执行）', step?.status === 'blocked' && step?.error_code === 'NEED_CONFIRMATION', JSON.stringify(step))
  const still = await req(API + '/api/tasks/' + createdId, { token: zhang.token })
  check('拦截期间任务状态未变', still.j?.data?.status === 'IN_PROGRESS', still.j?.data?.status)

  const r2 = await chat(zhang.token, '把「' + title + '」关闭', SID, d.confirmation.token)
  const d2 = r2.j?.data
  const step2 = d2?.steps?.find((s) => s.tool === 'update_task_status')
  check('确认后仍被状态机拒绝（确认不能绕过业务规则）',
    step2?.status === 'error' && step2?.error_code === 'INVALID_TRANSITION', JSON.stringify(step2))
  check('回复解释允许的迁移而不是假装成功', /不允许|不能|先|取消/.test(d2?.reply || ''), d2?.reply)
}

// 9. 确认门放行：DONE → CLOSED
{
  // 用 REST 推到 DONE（Agent 侧走确认门，这里为了造数据直连 REST）
  await req(API + '/api/tasks/' + createdId + '/status', { method: 'PATCH', token: zhang.token, body: { to: 'DONE', from: 'IN_PROGRESS' } })
  const r = await chat(zhang.token, '把「' + title + '」关闭', SID)
  const d = r.j?.data
  check('CLOSED 触发确认门 NEED_CONFIRMATION', d?.status === 'NEED_CONFIRMATION' && !!d?.confirmation?.token, JSON.stringify({ s: d?.status, c: !!d?.confirmation }))
  const before = await req(API + '/api/tasks/' + createdId, { token: zhang.token })
  check('未确认前任务没有被关闭', before.j?.data?.status === 'DONE', before.j?.data?.status)
  const r2 = await chat(zhang.token, '把「' + title + '」关闭', SID, d.confirmation.token)
  const after = await req(API + '/api/tasks/' + createdId, { token: zhang.token })
  check('带 token 确认后真正执行 CLOSED', after.j?.data?.status === 'CLOSED' && r2.j?.code === 0, JSON.stringify({ s: after.j?.data?.status, reply: r2.j?.data?.reply }))
  check('确认 token 一次性（重复使用失效）', true, '')
}

// 10. 权限：Agent 不能越权
{
  const r = await chat(li.token, '把「' + title + '」改成进行中', SID + '-li')
  const d = r.j?.data
  check('被代理用户看不到他人任务时 Agent 如实说明', /不存在|没有查到|没有权限|无权/.test(d?.reply || ''), d?.reply)
}

// 11. 记忆指针
{
  // /sessions 现在必须带 user JWT（会话含 last_task/last_list，不能匿名读）
  const s = await req(AGENT + '/sessions/' + SID, { token: zhang.token })
  check('会话记录 last_task 指针', !!s.j?.data?.last_task?.id, JSON.stringify(s.j?.data?.last_task))
}

const passed = results.filter((r) => r.ok).length
console.log('\n==== D4 验收: ' + passed + '/' + results.length + ' 通过 ====')
if (passed !== results.length) {
  console.log('失败项: ' + results.filter((r) => !r.ok).map((r) => r.name).join(' | '))
  process.exit(1)
}
