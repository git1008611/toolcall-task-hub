// D3 浏览器端到端验收：node scripts/e2e-frontend.mjs
// 通过 CDP 驱动本机 Edge（已以 --remote-debugging-port=9222 启动），零依赖。
// 覆盖：登录 → 创建 → 详情时间线 → 改状态 → 筛选，并收集控制台错误。
import { writeFileSync, mkdirSync } from 'node:fs'

const CDP = 'http://127.0.0.1:9222'
const results = []
let seq = 0
function check(name, ok, extra = '') {
  seq++
  results.push({ name, ok: !!ok })
  console.log((ok ? 'PASS' : 'FAIL') + ' #' + seq + ' ' + name + (ok ? '' : '  << ' + extra))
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
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text)
  }
}
function send(method, params = {}) {
  const mid = ++id
  return new Promise((resolve, reject) => {
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}
async function waitFor(expression, timeout = 8000, label = expression) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await evaluate('!!(' + expression + ')')) return true
    await sleep(120)
  }
  throw new Error('waitFor timeout: ' + label)
}
async function shot(name) {
  mkdirSync('docs/shots', { recursive: true })
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync('docs/shots/' + name + '.png', Buffer.from(r.data, 'base64'))
}
async function goto(url) {
  await send('Page.navigate', { url })
  await sleep(900)
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })

// ---------- 1. 登录页 ----------
// 先清掉上次会话残留的 token，否则路由守卫会直接跳任务台
await goto('http://127.0.0.1:5173/login')
await evaluate('localStorage.clear()')
await goto('http://127.0.0.1:5173/login')
await waitFor("document.querySelector('.login__statement')")
check('登录页渲染（标题 + 表单）', await evaluate("!!document.querySelector('.login__form') && document.body.innerText.includes('工具调用')"))
await shot('01-login')

await evaluate(`(() => {
  const i = document.querySelector('input[autocomplete="username"]');
  const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  s.call(i, 'zhangsan'); i.dispatchEvent(new Event('input', { bubbles: true }));
  const p = document.querySelector('input[type="password"]');
  s.call(p, '123456'); p.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`)
await evaluate("document.querySelector('.login__submit').click()")
await waitFor("document.querySelector('.board__title')")
check('登录成功进入任务台', (await evaluate("document.querySelector('.board__title').innerText")).includes('任务清单'))
check('token 已写入 localStorage', await evaluate("!!localStorage.getItem('tcth.token')"))

// ---------- 2. 列表 ----------
await sleep(900)
const rowCount = await evaluate("document.querySelectorAll('.el-table__body tbody tr').length")
check('列表渲染出任务行', rowCount > 0, 'rows=' + rowCount)
const statsText = await evaluate("document.querySelector('.stats').innerText.replace(/\\s+/g,' ')")
check('统计卡片有数字', /\d/.test(statsText), statsText)
await shot('02-board')

// ---------- 3. 创建 ----------
const title = 'E2E验收_' + Date.now()
await evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '新建任务').click()`)
await waitFor("document.querySelector('.el-dialog')")
// 幂等键元素是立即渲染的，必须等它有内容，才算组件初始化完成（此时表单才可安全写入）
await waitFor("(document.querySelector('.idem__key')?.textContent || '').length > 8", 6000, '幂等键就绪')
check('新建弹窗打开且显示 Idempotency-Key', await evaluate("document.querySelector('.idem__key').textContent.length > 8"))
await evaluate(`(() => {
  const i = document.querySelector('.el-dialog input[placeholder^="例如"]');
  const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  s.call(i, '${title}'); i.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`)
await sleep(200)
check('标题已写入表单', await evaluate("document.querySelector('.el-dialog input[placeholder^=\"例如\"]').value === '" + title + "'"))
await shot('03-dialog')
await evaluate(`[...document.querySelectorAll('.el-dialog button')].find(b => b.innerText.includes('创建任务')).click()`)
await waitFor(`document.body.innerText.includes('${title}')`, 10000, '新任务出现在列表')
check('创建成功并出现在列表', true)

// ---------- 4. 详情 + 时间线 ----------
await evaluate(`[...document.querySelectorAll('.el-table__body tbody tr')].find(tr => tr.innerText.includes('${title}')).querySelector('.task-title').click()`)
await waitFor("document.querySelector('.detail__title')")
check('详情抽屉打开', (await evaluate("document.querySelector('.detail__title').innerText")).includes(title))
await sleep(400)
const tlCount = await evaluate("document.querySelectorAll('.tl-item').length")
check('时间线至少 1 条（CREATE）', tlCount >= 1, 'items=' + tlCount)
check('时间线含 WEB 来源徽标', await evaluate("!!document.querySelector('.badge--WEB')"))
await shot('04-detail')

// ---------- 5. 改状态 ----------
await evaluate(`[...document.querySelectorAll('.detail__actions button')].find(b => b.innerText.includes('开始处理')).click()`)
await waitFor("document.querySelector('.detail__head .chip').innerText.includes('进行中')", 8000, '状态变为进行中')
check('抽屉内流转 TODO→IN_PROGRESS', true)
const tlAfter = await evaluate("document.querySelectorAll('.tl-item').length")
check('状态变更写入时间线', tlAfter > tlCount, tlCount + ' -> ' + tlAfter)
await shot('05-status-changed')

// 关闭抽屉
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await sleep(700)

// ---------- 6. 筛选 ----------
await evaluate("document.querySelectorAll('.toolbar .el-select')[0].querySelector('.el-select__wrapper').click()")
await sleep(500)
await evaluate(`[...document.querySelectorAll('.el-select-dropdown__item')].find(li => li.innerText.trim() === '进行中').click()`)
await sleep(1200)
const statuses = await evaluate("[...document.querySelectorAll('.el-table__body .chip')].map(c => c.innerText.trim())")
check('按状态筛选后全部为进行中', statuses.length > 0 && statuses.every((s) => s === '进行中'), JSON.stringify(statuses))
await shot('06-filtered')

// ---------- 7. 控制台 ----------
const realErrors = consoleErrors.filter((e) => e && !/favicon|Download the Vue Devtools/i.test(e))
check('无前端控制台错误', realErrors.length === 0, realErrors.slice(0, 3).join(' | '))

const passed = results.filter((r) => r.ok).length
console.log('\n==== D3 浏览器 E2E: ' + passed + '/' + results.length + ' 通过 ====')
ws.close()
if (passed !== results.length) process.exit(1)
