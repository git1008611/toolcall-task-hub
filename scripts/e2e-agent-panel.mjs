// D9 验收：对话面板（steps 折叠 + 确认卡）真实浏览器验证
import { writeFileSync, mkdirSync } from 'node:fs'

const CDP = 'http://127.0.0.1:9222'
const results = []
let n = 0
const check = (name, ok, extra = '') => {
  n++; results.push({ name, ok: !!ok })
  console.log((ok ? 'PASS' : 'FAIL') + ' #' + n + ' ' + name + (ok ? '' : '  << ' + extra))
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const list = await (await fetch(CDP + '/json/list')).json()
const page = list.find((t) => t.type === 'page')
if (!page) throw new Error('no page target')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0
const pending = new Map()
const consoleErrors = []
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
}
const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })) })
async function ev_(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}
async function waitFor(expr, timeout = 10000, label = expr) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await ev_('!!(' + expr + ')')) return true
    await sleep(150)
  }
  throw new Error('waitFor timeout: ' + label)
}
const shot = async (name) => {
  mkdirSync('docs/shots', { recursive: true })
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync('docs/shots/' + name + '.png', Buffer.from(r.data, 'base64'))
}

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })

const login = await (await fetch('http://127.0.0.1:8080/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'zhangsan', password: '123456' })
})).json()
const token = login.data.token

await send('Page.navigate', { url: 'http://127.0.0.1:5173/tasks?token=' + token })
await waitFor("document.querySelector('.board__title')")
check('登录态进入任务台', true)

await ev_("[...document.querySelectorAll('.nav-item')].find(e => e.innerText.includes('对话面板')).click()")
await waitFor("document.querySelector('.ap__title')")
check('对话面板打开', (await ev_("document.querySelector('.ap__title').innerText")).includes('Agent'))

const type = async (text) => {
  await ev_(`(() => {
    const ta = document.querySelector('.ap__foot textarea');
    const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    s.call(ta, '${text}'); ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  await sleep(150)
  await ev_("[...document.querySelectorAll('.ap__foot button')].find(b => b.innerText.includes('发送')).click()")
}

// 1. 查询
await type('列出我的待办任务')
await waitFor("document.querySelectorAll('.msg--assistant').length >= 1")
await sleep(600)
check('第一轮返回助手消息', (await ev_("document.querySelectorAll('.msg--assistant').length")) >= 1)
check('渲染了工具调用步骤', (await ev_("document.querySelectorAll('.step').length")) >= 1)
check('步骤默认展示工具名 query_tasks', (await ev_("document.querySelector('.step__tool').innerText")) === 'query_tasks')
await ev_("document.querySelector('.step__head').click()")
await sleep(300)
check('点开步骤能看到参数键值行', (await ev_("document.querySelectorAll('.kv').length")) >= 1)
await shot('07-agent-query')

// 2. 创建
const title = '面板验收_' + Date.now()
await type('帮我创建一个任务：' + title + '，明天截止，紧急')
await waitFor("document.body.innerText.includes('已创建任务')", 15000, '创建回复')
check('创建走通 create_task', (await ev_("[...document.querySelectorAll('.step__tool')].map(e=>e.innerText).includes('create_task')")))
check('对话后任务台自动刷新', await ev_("document.body.innerText.includes('" + title + "')"))
await shot('08-agent-create')

// 3. 确认卡：关闭任务（HIGH 风险）
await type('把「' + title + '」关闭')
await waitFor("document.querySelector('.confirm')", 15000, '确认卡')
check('高风险操作出现确认卡', (await ev_("document.querySelector('.confirm__preview').innerText")).includes('关闭'))
{
  // 「已关闭」在页面里是状态标签文案，不能拿来当断言：直接查接口
  const q = await (await fetch('http://127.0.0.1:8080/api/tasks?keyword=' + encodeURIComponent(title) + '&size=5', {
    headers: { Authorization: 'Bearer ' + token }
  })).json()
  const st = q.data.list[0]?.status
  check('未确认前任务仍未被关闭', st !== 'CLOSED', 'status=' + st)
}
await shot('09-agent-confirm')

await ev_("[...document.querySelectorAll('.confirm__actions button')].find(b => b.innerText.includes('确认执行')).click()")
await sleep(2500)
check('确认后后端拒绝非法迁移并解释（TODO→CLOSED）',
  /不允许|不能|先/.test(await ev_("document.querySelectorAll('.msg--assistant')[document.querySelectorAll('.msg--assistant').length-1].innerText")))
await shot('10-agent-confirm-result')

const realErrors = consoleErrors.filter((e) => e && !/favicon|Vue Devtools/i.test(e))
check('无控制台报错', realErrors.length === 0, realErrors.slice(0, 3).join(' | '))

console.log('\n==== D9 对话面板 E2E: ' + results.filter(r => r.ok).length + '/' + results.length + ' 通过 ====')
ws.close()
if (results.some(r => !r.ok)) process.exit(1)
