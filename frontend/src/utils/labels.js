export const STATUS_LABEL = {
  TODO: '待办',
  IN_PROGRESS: '进行中',
  DONE: '已完成',
  CLOSED: '已关闭',
  CANCELLED: '已取消'
}

export const STATUS_ORDER = ['TODO', 'IN_PROGRESS', 'DONE', 'CLOSED', 'CANCELLED']

export const PRIORITY_LABEL = { HIGH: '高', MEDIUM: '中', LOW: '低' }

export const PRIORITY_ORDER = ['HIGH', 'MEDIUM', 'LOW']

export const EVENT_LABEL = {
  CREATE: '创建任务',
  STATUS_CHANGE: '状态流转',
  ASSIGN: '指派负责人',
  EDIT: '编辑字段',
  REMIND: '发送提醒'
}

export const FIELD_LABEL = {
  title: '标题',
  description: '描述',
  priority: '优先级',
  dueDate: '截止日',
  assigneeId: '负责人'
}

export function statusLabel(s) {
  return STATUS_LABEL[s] || s
}

/** 截止日是否已逾期（仅未完成的任务算逾期） */
export function isOverdue(task) {
  if (!task.dueDate) return false
  if (task.status === 'DONE' || task.status === 'CLOSED' || task.status === 'CANCELLED') return false
  const today = new Date()
  const d = new Date(task.dueDate + 'T23:59:59')
  return d < today
}

export function fmtDate(s) {
  return s ? String(s).slice(0, 10) : '—'
}

export function fmtDateTime(s) {
  if (!s) return '—'
  const t = String(s).replace('T', ' ')
  return t.slice(0, 16)
}
