#!/usr/bin/env node
/**
 * scripts/a11y-contrast.mjs —— 前端配色对比度自检（WCAG 2.1 AA）
 * ================================================================
 * 做什么
 *   1. 解析 frontend/src/style.css 的 :root 设计令牌（支持 var() 链式引用、rgba 叠加与渐变底色）；
 *   2. 用内置的「实际使用的配对清单」逐条算 WCAG 2.1 相对亮度对比度，打印表格；
 *   3. 审计 frontend/src 下 .vue / .css 里散落的硬编码文字色（应当全部走令牌）；
 *   4. 任一正文配对 < 4.5:1（大字/非文字 < 3:1）→ process.exit(1)。
 *
 * 用法
 *   node scripts/a11y-contrast.mjs                    # 人类可读表格，不达标时退出码 1
 *   node scripts/a11y-contrast.mjs --json             # 机器可读 JSON（CI 采集用，退出码同样生效）
 *   node scripts/a11y-contrast.mjs --css=other.css    # 指定别的样式文件（默认 frontend/src/style.css）
 *
 * 判定阈值（WCAG 2.1 SC 1.4.3 对比度 / SC 1.4.11 非文字对比度）
 *   text    正文与正文级小字（含 10–11px 辅助字、占位符）  >= 4.5:1
 *   large   大字（>=24px，或 >=18.66px 粗体）              >= 3:1
 *   nontext 非文字元素（控件边界 / 焦点环 / 状态点）        >= 3:1
 *
 * 配对清单从哪些组件来的（逐条 grep 过 frontend/src，不是照抄规范）
 *   - body / .task-title / .tl-event / .stat b / .board__title / .detail__title / .masthead__user
 *   - .chip .chip--TODO/IN_PROGRESS/DONE/CLOSED/CANCELLED、.prio--HIGH/LOW、.badge--AGENT/SYSTEM
 *   - .nav-item / .stat span / .panel__foot / .empty / .muted / .task-desc / .tl-time / .tl-meta
 *   - .el-table th.el-table__cell（10px 全大写表头）、.el-form-item__label、.meta-cell span
 *   - .masthead__title / .login__sub / .tl-detail / .kv__v / .msg--assistant .msg__text
 *   - .eyebrow / .overdue / .step__err / .confirm__title（朱红）
 *   - .step__state.is-ok / .chip--DONE / .badge--SYSTEM（玉绿）；.step__state.is-blocked（琥珀）
 *   - .msg--user .msg__text / .confirm（朱红 8% 半透明底，按真实叠加后计算）
 *   - 登录页 .login__left：linear-gradient(卡片 0.7 → 纸 1) + radial-gradient(朱红 7%) 的叠加底色
 *   - Element Plus：主按钮 #fff 压 --accent、--el-text-color-secondary/placeholder、
 *     --el-border-color（默认按钮与输入框边界）、.is-focus 的朱红焦点环、::selection
 *
 * 刻意不纳入门禁的（见文件末尾 DECORATIVE 注释）
 *   - --line / --line-2 这类 1px 分隔线：只做版式分隔，不承载状态信息，SC 1.4.11 不适用；
 *   - --el-border-color-light / -lighter（Element Plus 自带分隔线，表格边框已被 --el-table-border-color 覆盖）；
 *   - 禁用态控件与纯装饰图形（body::after 的 5% 纸纹、阴影、遮罩）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_DIR = join(ROOT, 'frontend/src')

const THRESHOLD = { text: 4.5, large: 3, nontext: 3 }
const LEVEL_LABEL = { text: '', large: '〔大字〕', nontext: '〔非文字〕' }

/* ---------------------------------------------------------------- 颜色工具 */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

function parseColor(input) {
  if (input == null) return null
  const s = String(input).trim()
  const hex = s.match(/^#([0-9a-f]{3,8})$/i)
  if (hex) {
    const h = hex[1]
    if (h.length === 3 || h.length === 4) {
      const [r, g, b, a] = h.split('').map((c) => parseInt(c + c, 16))
      return { r, g, b, a: h.length === 4 ? a / 255 : 1 }
    }
    if (h.length === 6 || h.length === 8) {
      const n = (i) => parseInt(h.slice(i, i + 2), 16)
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 }
    }
    return null
  }
  const rgb = s.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? clamp(parts[3], 0, 1) : 1 }
  }
  if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 }
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 }
  return null
}

/** 把带 alpha 的颜色压到不透明背景上（WCAG 计算必须是实色） */
function flatten(color, bg) {
  if (!color) throw new Error('颜色解析失败')
  if (color.a >= 1) return { r: color.r, g: color.g, b: color.b, a: 1 }
  const base = bg ?? { r: 255, g: 255, b: 255, a: 1 }
  return {
    r: color.r * color.a + base.r * (1 - color.a),
    g: color.g * color.a + base.g * (1 - color.a),
    b: color.b * color.a + base.b * (1 - color.a),
    a: 1
  }
}

function relativeLuminance({ r, g, b }) {
  const channel = (v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a, b) {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function toHex(color) {
  if (!color) return '—'
  const h = (v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0').toUpperCase()
  return '#' + h(color.r) + h(color.g) + h(color.b)
}

/* ------------------------------------------------------------ 令牌解析（CSS） */

/** 取出第一个 :root 块（按花括号配对，块内含注释与多行值） */
function extractRootBlock(css) {
  const anchor = css.indexOf(':root')
  if (anchor < 0) throw new Error('样式文件里找不到 :root 块')
  const open = css.indexOf('{', anchor)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') {
      depth--
      if (depth === 0) return { block: css.slice(open + 1, i), start: open, end: i }
    }
  }
  throw new Error(':root 块没有闭合')
}

function parseTokens(block) {
  const tokens = new Map()
  const re = /--([a-zA-Z0-9-]+)\s*:\s*([^;]+);/g
  let m
  while ((m = re.exec(block))) {
    const value = m[2].replace(/\/\*[\s\S]*?\*\//g, '').trim()
    tokens.set('--' + m[1], value)
  }
  return tokens
}

/** 递归展开 var(--x) / var(--x, fallback) */
function resolveToken(name, tokens, seen = []) {
  if (seen.includes(name)) throw new Error('var() 循环引用：' + [...seen, name].join(' → '))
  const raw = tokens.get(name)
  if (raw === undefined) return null
  return raw.replace(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/g, (_all, ref, fallback) => {
    if (tokens.has(ref)) return resolveToken(ref, tokens, [...seen, name])
    if (fallback != null && fallback.trim()) return fallback.trim()
    throw new Error('未定义的令牌：' + ref + '（引用链 ' + [...seen, name].join(' → ') + '）')
  })
}

/* ---------------------------------------------------------------- 配对清单 */

/**
 * bg 三种写法：
 *   '--paper'                                    —— 直接引用令牌
 *   { color: '--accent', over: '--paper-card' }  —— 半透明色压在某个底色上（真实渲染即如此）
 *   { base: '--paper', layers: [{ color, alpha }] } —— 渐变叠加，从底往上压
 */
const PAIRS = [
  // —— 纸底（body 背景）上的文字 ——
  { fg: '--ink', bg: '--paper', use: '正文默认（body / .task-title / .tl-event / .stat b / .detail__title）', level: 'text' },
  { fg: '--ink-2', bg: '--paper', use: '次级正文（.chip / .prio / .masthead__title / .tl-detail / .login__sub）', level: 'text' },
  { fg: '--ink-3', bg: '--paper', use: '辅助小字 10–11px（.nav-item / .stat span / .panel__foot / .empty / .tl-time / .badge）', level: 'text' },
  { fg: '--accent', bg: '--paper', use: '朱红强调（.eyebrow / .overdue / .prio--HIGH / .link:hover）', level: 'text' },
  { fg: '--jade', bg: '--paper', use: '完成绿（.chip--DONE）', level: 'text' },
  { fg: '--amber', bg: '--paper', use: '待确认琥珀（.step__state.is-blocked）', level: 'text' },
  { fg: '--accent', bg: '--paper', use: '大字朱红（.stat.is-accent b 26px 粗体 / .board__title em / .login__statement em）', level: 'large' },

  // —— 卡片 / 弹窗 / 抽屉底上的文字 ——
  { fg: '--ink', bg: '--paper-card', use: '卡片内正文（.panel / .el-dialog / .el-drawer）', level: 'text' },
  { fg: '--ink-2', bg: '--paper-card', use: '卡片内次级正文（.tl-detail / .msg--assistant .msg__text / .kv__v）', level: 'text' },
  { fg: '--ink-3', bg: '--paper-card', use: '卡片内辅助小字（.task-desc / .el-table th / .idem / .kv__k / .msg__meta / .tl-time）', level: 'text' },
  { fg: '--accent', bg: '--paper-card', use: '卡片内朱红（.badge--AGENT / .step__err / .step__state.is-error）', level: 'text' },
  { fg: '--jade', bg: '--paper-card', use: '卡片内玉绿（.step__state.is-ok / .badge--SYSTEM）', level: 'text' },
  { fg: '--amber', bg: '--paper-card', use: '卡片内琥珀（.step__state.is-blocked 在抽屉里）', level: 'text' },
  { fg: '--el-text-color-placeholder', bg: '--paper-card', use: 'Element Plus 占位符（登录页 / 工具栏 / 弹窗的输入框）', level: 'text' },
  { fg: '--el-text-color-secondary', bg: '--paper-card', use: 'Element Plus secondary 文字（分页、空态等走该别名）', level: 'text' },

  // —— 半透明叠加底（必须压平后再算） ——
  { fg: '--ink', bg: { color: '--accent-soft', over: '--paper-card' }, use: '.msg--user .msg__text 正文（朱红 8% 底）', level: 'text' },
  { fg: '--ink-2', bg: { color: '--accent-soft', over: '--paper-card' }, use: '.confirm 确认卡正文（朱红 8% 底）', level: 'text' },
  { fg: '--accent', bg: { color: '--accent-soft', over: '--paper-card' }, use: '.confirm__title 标题（朱红压在朱红 8% 底上）', level: 'text' },

  // —— 反白文字：彩色底压浅色字 ——
  { fg: '--paper-card', bg: '--ink', use: '.btn-ink 文字（墨底反白）', level: 'text' },
  { fg: '#FFFFFF', bg: '--accent', use: 'Element Plus 主按钮文字（默认 #fff 压在 --accent 上）', level: 'text' },
  { fg: '--paper-card', bg: '--accent', use: '::selection 选中态文字（朱红底压纸白字）', level: 'text' },

  // —— 登录页左栏：渐变纸底 + 7% 朱红径向晕染（全站最暗的纸色背景） ——
  {
    fg: '--ink-2',
    bg: { base: '--paper', layers: [{ color: '--paper-card', alpha: 0.7 }, { color: '--accent', alpha: 0.07 }] },
    use: '登录页 .login__sub（渐变纸底最暗处）',
    level: 'text'
  },
  {
    fg: '--ink-3',
    bg: { base: '--paper', layers: [{ color: '--paper-card', alpha: 0.7 }, { color: '--accent', alpha: 0.07 }] },
    use: '登录页 .login__foot span / .muted（渐变纸底最暗处）',
    level: 'text'
  },

  // —— 非文字元素：控件边界、焦点环、状态点（SC 1.4.11，>= 3:1） ——
  { fg: '--line-field', bg: '--paper', use: '工具栏输入框/下拉的 1px 边界（.el-input__wrapper inset）', level: 'nontext' },
  { fg: '--line-field', bg: '--paper-card', use: '弹窗/抽屉里的输入框与默认按钮外框（--el-border-color）', level: 'nontext' },
  { fg: '--line-field-hover', bg: '--paper', use: '输入框悬停边界', level: 'nontext' },
  { fg: '--accent', bg: '--paper', use: '焦点环（.is-focus inset）+ 导航激活态下划线', level: 'nontext' },
  { fg: '--line-field', bg: '--paper-card', use: '时间线圆点 .tl-dot 的描边', level: 'nontext' },
  { fg: '--jade', bg: '--paper-card', use: '状态点 .chip i（currentColor 跟随状态色）', level: 'nontext' }
]

/* --------------------------------------------------- 配色描述 → 实色（含叠加） */

function colorFromSpec(spec, tokens) {
  const solid = (name) => {
    const key = name.startsWith('--') ? name : '--' + name
    const raw = tokens.has(key) ? resolveToken(key, tokens) : name
    const parsed = parseColor(raw)
    if (!parsed) throw new Error('无法解析颜色：' + name + ' → ' + raw)
    return { color: parsed, name: key, raw }
  }
  const paperBg = () => flatten(parseColor(resolveToken('--paper', tokens)), null)

  if (typeof spec === 'string') {
    const { color, raw } = solid(spec)
    return { color: flatten(color, paperBg()), label: spec, raw }
  }
  if (spec && spec.color && spec.over) {
    const top = solid(spec.color).color
    const base = colorFromSpec(spec.over, tokens).color
    return { color: flatten(top, base), label: spec.color + '/' + spec.over }
  }
  if (spec && spec.base && Array.isArray(spec.layers)) {
    let current = colorFromSpec(spec.base, tokens).color
    const names = [spec.base]
    for (const layer of spec.layers) {
      const top = solid(layer.color)
      const alpha = layer.alpha != null ? layer.alpha : top.color.a
      current = flatten({ r: top.color.r, g: top.color.g, b: top.color.b, a: alpha }, current)
      names.push(layer.color + '@' + alpha)
    }
    return { color: current, label: names.join('+') }
  }
  throw new Error('无法识别的配色描述：' + JSON.stringify(spec))
}

/* ------------------------------------------------------------ 硬编码色审计 */

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

/** 找「color: #hex / rgb()」这类硬编码文字色（排除 background-color / border-color） */
function auditHardcodedTextColors(files, rootBlock) {
  const findings = []
  const re = /(?<![-\w])color\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))/gi
  for (const file of files) {
    let text = readFileSync(file, 'utf8')
    if (rootBlock && file.endsWith('style.css')) {
      // :root 里定义令牌是允许的；用等长空白抹掉，行号保持不变
      const blank = (chunk) => chunk.replace(/[^\n]/g, ' ')
      text = text.slice(0, rootBlock.start) + blank(text.slice(rootBlock.start, rootBlock.end + 1)) + text.slice(rootBlock.end + 1)
    }
    text.split(/\r?\n/).forEach((line, i) => {
      re.lastIndex = 0
      let m
      while ((m = re.exec(line))) findings.push({ file: relative(ROOT, file).replace(/\\/g, '/'), line: i + 1, value: m[1], text: line.trim() })
    })
  }
  return findings
}

/* ------------------------------------------------------------------ 主流程 */

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n/, ''))
    return 0
  }
  const jsonMode = argv.includes('--json')
  const cssArg = argv.find((a) => a.startsWith('--css=')) || (argv.includes('--css') ? argv[argv.indexOf('--css') + 1] : null)
  const cssPath = cssArg ? resolve(ROOT, String(cssArg).replace(/^--css=/, '')) : join(SRC_DIR, 'style.css')

  const cssText = readFileSync(cssPath, 'utf8')
  const { block, start, end } = extractRootBlock(cssText)
  const tokens = parseTokens(block)

  // 1) 逐条配对计算
  const rows = []
  for (const pair of PAIRS) {
    const fg = colorFromSpec(pair.fg, tokens)
    const bg = colorFromSpec(pair.bg, tokens)
    const fgFlat = flatten(fg.color, bg.color)
    const ratio = contrast(fgFlat, bg.color)
    const threshold = THRESHOLD[pair.level]
    rows.push({
      fg: pair.fg,
      bg: typeof pair.bg === 'string' ? pair.bg : bg.label,
      use: pair.use,
      level: pair.level,
      levelLabel: LEVEL_LABEL[pair.level],
      ratio: Math.round(ratio * 100) / 100,
      threshold,
      pass: ratio + 1e-9 >= threshold,
      fgHex: toHex(fgFlat),
      bgHex: toHex(bg.color)
    })
  }
  const sorted = [...rows].sort((a, b) => a.ratio - b.ratio)
  const failures = rows.filter((r) => !r.pass)

  // 2) 层级自检：ink > ink-2 > ink-3，且 ink-3 仍达正文 AA
  const paper = flatten(parseColor(resolveToken('--paper', tokens)), null)
  const ladder = ['--ink', '--ink-2', '--ink-3'].map((name) => {
    const c = flatten(parseColor(resolveToken(name, tokens)), paper)
    return { name, hex: toHex(c), ratio: Math.round(contrast(c, paper) * 100) / 100 }
  })
  const monotonic = ladder.every((step, i) => i === 0 || ladder[i - 1].ratio > step.ratio)
  const ladderOk = monotonic && ladder[2].ratio >= THRESHOLD.text

  // 3) 硬编码文字色审计（.vue + style.css，排除 :root 定义区）
  const cssFiles = walk(SRC_DIR).filter((f) => /\.(vue|css)$/.test(f))
  const hardcoded = auditHardcodedTextColors(cssFiles, { start, end }).map((f) => {
    const c = parseColor(f.value)
    if (!c) return { ...f, hex: null, ratio: null, pass: true }
    const flat = flatten(c, paper)
    const ratio = contrast(flat, paper)
    return { ...f, hex: toHex(flat), ratio: Math.round(ratio * 100) / 100, pass: ratio + 1e-9 >= THRESHOLD.text }
  })
  const hardcodedFailures = hardcoded.filter((h) => !h.pass)
  const ok = failures.length === 0 && ladderOk && hardcodedFailures.length === 0

  // 4) 输出
  if (jsonMode) {
    console.log(JSON.stringify({
      ok,
      cssFile: relative(ROOT, cssPath).replace(/\\/g, '/'),
      wcag: '2.1 AA (SC 1.4.3 / SC 1.4.11)',
      thresholds: THRESHOLD,
      stats: {
        pairs: rows.length,
        passed: rows.length - failures.length,
        failed: failures.length,
        weakest: sorted[0] ? { fg: sorted[0].fg, bg: sorted[0].bg, ratio: sorted[0].ratio, use: sorted[0].use } : null
      },
      tokens: Object.fromEntries([...tokens.keys()].map((k) => {
        const resolved = resolveToken(k, tokens)
        const c = parseColor(resolved)
        return [k, { raw: tokens.get(k), resolved, hex: c ? toHex(flatten(c, paper)) : null }]
      })),
      pairs: rows,
      failures,
      hierarchy: { monotonic, ladderOk, ladder },
      hardcoded: { scannedFiles: cssFiles.length, total: hardcoded.length, failures: hardcodedFailures, items: hardcoded }
    }, null, 2))
    return ok ? 0 : 1
  }

  // —— 表格排版（中日韩字符按 2 列宽计算） ——
  const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/
  const dispWidth = (s) => [...String(s)].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0)
  const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - dispWidth(s)))
  const truncate = (s, w) => {
    if (dispWidth(s) <= w) return String(s)
    let out = ''
    let used = 0
    for (const ch of [...String(s)]) {
      const cw = WIDE.test(ch) ? 2 : 1
      if (used + cw > w - 1) break
      out += ch
      used += cw
    }
    return out + '…'
  }
  const cellText = (label, hex, w) => {
    const suffix = hex && hex !== label ? ' ' + hex : ''
    return pad(truncate(label, w - dispWidth(suffix)) + suffix, w)
  }

  const head = ['前景', '背景', '用途', '比值', '判定']
  const widths = [26, 26, 54, 8, 7]
  const render = (cells) => '  ' + cells.map((c, i) => pad(c, widths[i])).join('  ')
  const sep = '  ' + widths.map((w) => '─'.repeat(w)).join('  ')

  console.log('')
  console.log('配色对比度自检 · WCAG 2.1 AA')
  console.log('  样式文件   ' + relative(ROOT, cssPath).replace(/\\/g, '/'))
  console.log('  判定阈值   正文 >= 4.5:1 ｜ 大字 >= 3:1 ｜ 非文字元素 >= 3:1')
  console.log('')
  console.log(sep)
  console.log(render(head))
  console.log(sep)
  for (const r of sorted) {
    const tag = r.levelLabel
    console.log(render([
      cellText(r.fg, r.fgHex, widths[0]),
      cellText(r.bg, r.bgHex, widths[1]),
      pad(truncate(r.use, widths[2] - dispWidth(tag)) + tag, widths[2]),
      pad(r.ratio.toFixed(2) + ':1', widths[3]),
      r.pass ? '通过' : '不达标'
    ]))
  }
  console.log(sep)
  console.log('')
  console.log('墨色层级（ink > ink-2 > ink-3 单调递减，且 ink-3 仍达正文 4.5:1）')
  for (const step of ladder) console.log('  ' + pad(step.name, 9) + pad(step.hex, 10) + step.ratio.toFixed(2) + ':1')
  console.log('  ' + (ladderOk ? '层级单调且达 AA ✓' : '层级被破坏或 ink-3 未达 AA ✗'))
  console.log('')
  console.log('令牌（解析后的实色）')
  for (const name of ['--paper', '--paper-card', '--ink', '--ink-2', '--ink-3', '--accent', '--jade', '--amber', '--line-field']) {
    const resolved = resolveToken(name, tokens)
    const c = parseColor(resolved)
    console.log('  ' + pad(name, 14) + pad(c ? toHex(flatten(c, paper)) : '—', 10) + (c ? resolved : ''))
  }
  console.log('')
  console.log('硬编码文字色审计（frontend/src 下 .vue / .css，:root 令牌定义除外）')
  if (!hardcoded.length) {
    console.log('  扫描 ' + cssFiles.length + ' 个文件，0 处硬编码文字色 ✓（组件层全部走令牌）')
  } else {
    for (const h of hardcoded) {
      console.log('  ' + pad(h.file + ':' + h.line, 46) + pad(h.value, 12) + (h.ratio == null ? '—' : h.ratio.toFixed(2) + ':1') + (h.pass ? ' ✓' : ' ✗ 低于 4.5:1'))
    }
  }
  console.log('')
  if (ok) {
    const weakest = sorted[0]
    const count = (lv) => rows.filter((r) => r.level === lv).length
    console.log('结论：' + rows.length + '/' + rows.length + ' 条配对全部达标（正文 ' + count('text') + ' 条 / 大字 ' + count('large') + ' 条 / 非文字 ' + count('nontext') + ' 条），最弱 ' + weakest.fg + '/' + weakest.bg + ' = ' + weakest.ratio.toFixed(2) + ':1')
  } else {
    console.log('结论：不达标 — ' + failures.length + ' 条配对 / 层级 ' + (ladderOk ? 'OK' : 'FAIL') + ' / 硬编码 ' + hardcodedFailures.length + ' 处')
    for (const f of failures) console.log('  ✗ ' + f.fg + ' on ' + f.bg + ' = ' + f.ratio.toFixed(2) + ':1 (< ' + f.threshold + ') — ' + f.use)
    for (const h of hardcodedFailures) console.log('  ✗ 硬编码 ' + h.value + ' @ ' + h.file + ':' + h.line + ' = ' + (h.ratio == null ? '?' : h.ratio.toFixed(2)) + ':1')
  }
  console.log('')
  return ok ? 0 : 1
}

process.exit(main())

/* ---------------------------------------------- DECORATIVE（不纳入门禁）
 * --line（0.14 alpha ≈1.33:1）与 --line-2（0.32 alpha ≈2.01:1）：px 级分隔线、卡片描边、
 *   表格行线、装饰下划线。它们不携带状态信息，去掉后界面语义不变，属 SC 1.4.11 的例外，
 *   因此保留以维持「低饱和纸底 + 细线」的版式方向；真正用来识别控件的边界改用 --line-field。
 * --el-border-color-light / -lighter：Element Plus 自带分隔线，表格边框已被 --el-table-border-color 覆盖。
 * 禁用态控件（.el-button.is-disabled 等）：SC 1.4.3 明确豁免。
 * body::after 的 5% 纸纹：乘算噪点，对明暗两端同比压暗，不改变对比度方向。
 */
