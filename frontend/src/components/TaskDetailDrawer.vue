<template>
  <el-drawer :model-value="modelValue" size="520px" :with-header="false" @update:model-value="close">
    <div v-if="detail" class="detail">
      <div class="detail__head">
        <div class="detail__id">TASK · #{{ detail.id }} · v{{ detail.version }}</div>
        <h3 class="detail__title">{{ detail.title }}</h3>
        <span class="chip" :class="'chip--' + detail.status">
          <i></i><span>{{ statusLabel(detail.status) }}</span>
        </span>
      </div>

      <div class="detail__meta">
        <div class="meta-cell"><span>优先级</span><b>{{ PRIORITY_LABEL[detail.priority] }}</b></div>
        <div class="meta-cell"><span>负责人</span><b>{{ detail.assigneeName || '未指派' }}</b></div>
        <div class="meta-cell"><span>创建者</span><b>{{ detail.creatorName }}</b></div>
        <div class="meta-cell">
          <span>截止日</span>
          <b :class="{ overdue: isOverdue(detail) }">{{ fmtDate(detail.dueDate) }}</b>
        </div>
        <div class="meta-cell"><span>创建时间</span><b class="mono" style="font-size: 12px">{{ fmtDateTime(detail.createdAt) }}</b></div>
        <div class="meta-cell"><span>更新时间</span><b class="mono" style="font-size: 12px">{{ fmtDateTime(detail.updatedAt) }}</b></div>
      </div>

      <div class="detail__desc">{{ detail.description || '（无描述）' }}</div>

      <div class="detail__actions">
        <el-button
          v-for="s in allowed"
          :key="s"
          size="small"
          :type="s === 'CANCELLED' ? 'default' : 'primary'"
          :loading="changing === s"
          @click="changeStatus(s)"
        >
          {{ actionLabel(s) }}
        </el-button>
        <el-button size="small" @click="remind" :loading="reminding">提醒</el-button>
        <el-button v-if="canManage" size="small" @click="emit('edit', detail)">编辑</el-button>
      </div>

      <div class="detail__section">
        <h4>事件时间线</h4>
        <span class="rule"></span>
        <span class="mono muted" style="font-size: 11px">{{ events.length }} 条</span>
      </div>

      <div class="timeline">
        <div v-for="e in events" :key="e.id" class="tl-item">
          <div class="tl-time">
            <b>{{ timeOf(e.createdAt) }}</b>
            {{ dateOf(e.createdAt) }}
          </div>
          <div class="tl-rail"><span class="tl-dot" :class="{ 'is-accent': e.eventType === 'STATUS_CHANGE' }"></span></div>
          <div class="tl-body">
            <div class="tl-head">
              <span class="tl-event">{{ describe(e) }}</span>
              <span class="badge" :class="'badge--' + e.source">{{ e.source }}</span>
            </div>
            <div class="tl-meta">{{ e.operatorName || '未知' }}<template v-if="e.agentTurnId"> · 对话 {{ shortTurn(e.agentTurnId) }}</template></div>
            <div v-if="e.eventType === 'EDIT'" class="tl-detail">
              {{ FIELD_LABEL[e.fieldName] || e.fieldName }}：{{ e.oldValue || '空' }} → {{ e.newValue || '空' }}
            </div>
          </div>
        </div>
        <div v-if="!events.length" class="empty">暂无事件</div>
      </div>
    </div>

    <div v-else class="empty" style="padding-top: 120px">加载中…</div>
  </el-drawer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { taskApi } from '../api/tasks'
import { isConflictError } from '../api/http'
import { auth } from '../store/auth'
import {
  FIELD_LABEL,
  PRIORITY_LABEL,
  fmtDate,
  fmtDateTime,
  isOverdue,
  statusLabel
} from '../utils/labels'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  taskId: { type: [Number, String], default: null }
})
const emit = defineEmits(['update:modelValue', 'changed', 'edit'])

const detail = ref(null)
const events = ref([])
const allowed = ref([])
const changing = ref('')
const reminding = ref(false)

const canManage = computed(
  () => auth.user?.role === 'ADMIN' || detail.value?.creatorId === auth.user?.id
)

const ACTION_TEXT = {
  IN_PROGRESS: '开始处理',
  DONE: '标记完成',
  CLOSED: '关闭任务',
  CANCELLED: '取消任务',
  TODO: '退回待办'
}

function actionLabel(s) {
  return ACTION_TEXT[s] || statusLabel(s)
}

function dateOf(s) {
  return s ? String(s).slice(0, 10) : ''
}
function timeOf(s) {
  return s ? String(s).slice(11, 16) : ''
}
function shortTurn(id) {
  return String(id).slice(0, 8)
}

function describe(e) {
  switch (e.eventType) {
    case 'CREATE':
      return '创建了任务'
    case 'STATUS_CHANGE':
      return '状态 ' + statusLabel(e.fromStatus) + ' → ' + statusLabel(e.toStatus)
    case 'ASSIGN':
      return '指派给 ' + (e.newValue || '未指派')
    case 'EDIT':
      return '修改' + (FIELD_LABEL[e.fieldName] || e.fieldName || '字段')
    case 'REMIND':
      return '发送提醒'
    default:
      return e.eventType
  }
}

async function load() {
  if (!props.taskId) return
  detail.value = null
  try {
    const [d, ev, tr] = await Promise.all([
      taskApi.detail(props.taskId),
      taskApi.events(props.taskId),
      taskApi.transitions(props.taskId)
    ])
    detail.value = d.data
    events.value = ev.data
    allowed.value = tr.data.allowed
  } catch (e) {
    close()
  }
}

watch(
  () => [props.modelValue, props.taskId],
  ([visible]) => {
    if (visible) load()
  }
)

async function changeStatus(to) {
  if (!detail.value || changing.value) return
  changing.value = to
  try {
    await taskApi.changeStatus(props.taskId, {
      to,
      from: detail.value.status,
      version: detail.value.version
    })
    ElMessage.success('状态已流转至 ' + statusLabel(to))
    await load()
    emit('changed')
  } catch (e) {
    // 40901/40902：detail 与 version 已是旧值，不重载会让后面每次点击都继续冲突
    if (isConflictError(e)) {
      await load()
      emit('changed')
    }
  } finally {
    changing.value = ''
  }
}

async function remind() {
  reminding.value = true
  try {
    const res = await taskApi.remind(props.taskId)
    ElMessage.success('已提醒 ' + (res.data.notified || '负责人'))
    await load()
    emit('changed')
  } catch (e) {
    /* ignore */
  } finally {
    reminding.value = false
  }
}

function close() {
  emit('update:modelValue', false)
}
</script>
