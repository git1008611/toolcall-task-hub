<template>
  <el-drawer :model-value="modelValue" size="560px" :with-header="false" @update:model-value="close">
    <div class="ap">
      <header class="ap__head">
        <div>
          <div class="eyebrow">02 / 对话面板</div>
          <h3 class="ap__title">Agent 助手</h3>
        </div>
        <span class="mono muted ap__mode">{{ modeText }}</span>
      </header>

      <div class="ap__body" ref="bodyRef">
        <div v-if="!messages.length" class="ap__empty">
          <p>「帮我建个任务，完成接口文档，明天截止，紧急」</p>
          <p>「把刚才那个改成进行中」</p>
          <p>「列出我的待办任务」</p>
          <span class="muted">Agent 会通过工具调用来完成，每一步都会显示在这里。</span>
        </div>

        <div v-for="(m, i) in messages" :key="i" class="msg" :class="'msg--' + m.role">
          <div class="msg__who">{{ m.role === 'user' ? '你' : '助手' }}</div>

          <div v-if="m.steps && m.steps.length" class="steps">
            <div v-for="s in m.steps" :key="s.seq" class="step">
              <div class="step__head" @click="toggle(i, s.seq)">
                <span class="step__caret" :class="{ 'is-open': isOpen(i, s.seq) }">▸</span>
                <span class="step__tool">{{ s.tool }}</span>
                <span class="step__state" :class="'is-' + s.status">
                  {{ statusText(s.status) }}
                </span>
                <span class="mono muted step__ms">{{ s.latency_ms }}ms</span>
              </div>
              <div v-if="isOpen(i, s.seq)" class="step__body">
                <div v-for="(v, k) in s.args" :key="k" class="kv">
                  <span class="kv__k">{{ k }}</span>
                  <span class="kv__v">{{ formatValue(v) }}</span>
                </div>
                <div v-if="s.error_code" class="step__err">{{ s.error_code }}</div>
                <div v-else class="step__sum">{{ s.summary }}</div>
              </div>
            </div>
          </div>

          <div v-if="m.reply" class="msg__text">{{ m.reply }}</div>
          <div v-if="m.error" class="msg__err">{{ m.error }}</div>

          <div v-if="m.confirmation" class="confirm">
            <div class="confirm__title">需要确认</div>
            <div class="confirm__preview">{{ m.confirmation.preview }}</div>
            <div class="confirm__actions">
              <el-button size="small" @click="cancelConfirm(i)">取消</el-button>
              <el-button size="small" type="primary" :loading="sending" @click="confirm(i)">确认执行</el-button>
            </div>
          </div>

          <div v-if="m.meta" class="msg__meta mono">{{ m.meta }}</div>
        </div>
      </div>

      <footer class="ap__foot">
        <el-input
          v-model="input"
          type="textarea"
          :rows="2"
          resize="none"
          maxlength="1000"
          show-word-limit
          placeholder="用一句话告诉我要做什么…（Enter 发送，Shift+Enter 换行）"
          @keydown.enter.exact.prevent="send"
        />
        <el-button type="primary" :loading="sending" @click="send">发送</el-button>
      </footer>
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { agentErrorText, chatApi } from '../api/agent'
import { auth } from '../store/auth'

const props = defineProps({
  modelValue: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue', 'completed'])

const input = ref('')
const sending = ref(false)
const messages = ref([])
const bodyRef = ref(null)
const modeText = ref('')
const openSteps = ref(new Set())
const MAX_LEN = 1000

const sessionId = computed(() => 'web-' + (auth.user?.id || 'anon'))

function close() {
  emit('update:modelValue', false)
}

function toggle(i, seq) {
  const key = i + ':' + seq
  const s = new Set(openSteps.value)
  s.has(key) ? s.delete(key) : s.add(key)
  openSteps.value = s
}
function isOpen(i, seq) {
  return openSteps.value.has(i + ':' + seq)
}

function statusText(s) {
  return { ok: '成功', error: '失败', blocked: '待确认', deduplicated: '去重' }[s] || s
}

function formatValue(v) {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

async function scrollToBottom() {
  await nextTick()
  if (bodyRef.value) bodyRef.value.scrollTop = bodyRef.value.scrollHeight
}

/** 把一次返回渲染成一条助手消息（steps 原样透传，前端不做解释） */
function pushAssistant(data, originalText) {
  messages.value.push({
    role: 'assistant',
    reply: data.reply || '',
    steps: data.steps || [],
    status: data.status,
    confirmation: data.confirmation || null,
    meta: data.usage && data.usage.prompt_tokens
      ? data.turn_id + ' · ' + data.iterations + ' 轮 · ' + (data.usage.prompt_tokens + data.usage.completion_tokens) + ' tokens · ' + data.latency_ms + 'ms'
      : data.turn_id,
    originalText
  })
  // 默认展开失败步骤，成功的折叠起来（演示时"错在哪"一眼可见）
  const idx = messages.value.length - 1
  ;(data.steps || []).forEach((s) => {
    if (s.status !== 'ok') openSteps.value.add(idx + ':' + s.seq)
  })
  scrollToBottom()
}

async function send() {
  const text = input.value.trim()
  if (!text || sending.value) return
  if (text.length > MAX_LEN) {
    ElMessage.warning('单条消息最多 ' + MAX_LEN + ' 字')
    return
  }
  const msg = { role: 'user', reply: text, steps: [], error: '' }
  messages.value.push(msg)
  input.value = ''
  await scrollToBottom()
  sending.value = true
  try {
    const res = await chatApi.send({ message: text, sessionId: sessionId.value })
    pushAssistant(res.data, text)
    emit('completed')
  } catch (e) {
    // 失败：气泡里给出可读原因，草稿回填，输入框立刻恢复可用
    msg.error = agentErrorText(e)
    if (!input.value.trim()) input.value = text
    await scrollToBottom()
  } finally {
    sending.value = false
  }
}

/** 确认卡：带上 token 重新发同一句话，参数以服务端挂起的那份为准 */
async function confirm(i) {
  const m = messages.value[i]
  if (!m?.confirmation || sending.value) return
  sending.value = true
  m.error = ''
  try {
    const res = await chatApi.send({
      message: m.originalText,
      sessionId: sessionId.value,
      confirmToken: m.confirmation.token
    })
    m.confirmation = null
    pushAssistant(res.data, m.originalText)
    emit('completed')
  } catch (e) {
    // 保留确认卡以便重试；服务端 token 若已被消费，重试会提示「确认已过期」
    m.error = agentErrorText(e)
    await scrollToBottom()
  } finally {
    sending.value = false
  }
}

function cancelConfirm(i) {
  const m = messages.value[i]
  if (!m) return
  m.confirmation = null
  m.error = ''
  ElMessage.info('已取消这次操作')
}

watch(
  () => props.modelValue,
  (v) => {
    if (v) modeText.value = 'POST /chat'
  }
)
</script>

<style scoped>
.ap { display: flex; flex-direction: column; height: 100%; }
.ap__head {
  display: flex; align-items: flex-end; justify-content: space-between;
  padding: 20px 22px 14px; border-bottom: 1px solid var(--line);
}
.ap__title { margin: 4px 0 0; font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: 0.04em; }
.ap__mode { font-size: 10.5px; letter-spacing: 0.12em; }
.ap__body { flex: 1; overflow-y: auto; padding: 18px 22px 8px; }
.ap__empty { color: var(--ink-2); font-size: 13px; line-height: 1.9; }
.ap__empty p { margin: 0 0 4px; font-family: var(--font-display); }
.ap__empty span { display: block; margin-top: 12px; font-size: 12px; }

.msg { margin-bottom: 22px; }
.msg__who {
  font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.2em;
  color: var(--ink-3); text-transform: uppercase; margin-bottom: 6px;
}
.msg--user .msg__text {
  background: var(--accent-soft); border-left: 2px solid var(--accent);
  padding: 8px 12px; font-size: 13.5px;
}
.msg--assistant .msg__text {
  border: 1px solid var(--line); padding: 10px 12px; font-size: 13.5px;
  white-space: pre-wrap; background: var(--paper-card);
}
.msg__meta { margin-top: 6px; font-size: 10px; color: var(--ink-3); letter-spacing: 0.06em; }
.msg__err {
  margin-top: 6px; padding: 6px 10px; font-size: 12px;
  color: var(--accent-ink); border-left: 2px solid var(--accent);
  background: var(--accent-soft);
}

.steps { margin-bottom: 8px; border-left: 1px dashed var(--line-2); padding-left: 10px; }
.step { margin-bottom: 2px; }
.step__head {
  display: flex; align-items: center; gap: 8px; cursor: pointer;
  padding: 4px 0; font-size: 12.5px;
}
.step__caret { color: var(--ink-3); transition: transform 0.15s; font-size: 10px; }
.step__caret.is-open { transform: rotate(90deg); }
.step__tool { font-family: var(--font-mono); color: var(--ink); }
.step__state { font-size: 10.5px; padding: 0 5px; border: 1px solid var(--line-2); color: var(--ink-3); }
.step__state.is-ok { color: var(--jade); border-color: var(--jade); }
.step__state.is-error { color: var(--accent); border-color: var(--accent); }
.step__state.is-blocked { color: var(--amber); border-color: var(--amber); }
.step__ms { margin-left: auto; font-size: 10.5px; }
.step__body { padding: 2px 0 8px 18px; }
.kv { display: flex; gap: 10px; font-size: 11.5px; line-height: 1.7; }
.kv__k { color: var(--ink-3); min-width: 84px; font-family: var(--font-mono); }
.kv__v { color: var(--ink-2); word-break: break-all; }
.step__sum { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }
.step__err { font-size: 11.5px; color: var(--accent); margin-top: 2px; font-family: var(--font-mono); }

.confirm {
  margin-top: 10px; border: 1px solid var(--accent); background: var(--accent-soft); padding: 12px;
}
.confirm__title { font-size: 11px; letter-spacing: 0.16em; color: var(--accent); text-transform: uppercase; }
.confirm__preview { margin: 6px 0 10px; font-size: 13px; }
.confirm__actions { display: flex; justify-content: flex-end; gap: 8px; }

.ap__foot {
  display: flex; gap: 8px; align-items: flex-end;
  padding: 12px 22px 18px; border-top: 1px solid var(--line);
}
.ap__foot .el-textarea { flex: 1; }
</style>
