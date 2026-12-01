import axios from 'axios'
import { ElMessage } from 'element-plus'
import { auth } from '../store/auth'
import { handleUnauthorized } from './session'

const agent = axios.create({ baseURL: '/agent', timeout: 60000 })

agent.interceptors.request.use((cfg) => {
  if (auth.token) cfg.headers.Authorization = 'Bearer ' + auth.token
  return cfg
})

/** FastAPI 的错误体：4xx 是字符串 detail，422 是 [{loc,msg,...}] 数组，都要转成可读文本 */
function detailText(detail) {
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (typeof d === 'string' ? d : d?.msg || d?.detail || ''))
      .filter(Boolean)
      .join('；')
  }
  if (typeof detail === 'string') return detail
  if (detail && typeof detail === 'object') return detail.msg || detail.detail || ''
  return ''
}

/** 供对话面板做行内错误提示，文案与拦截器 toast 一致，避免两处不一致 */
export function agentErrorText(err) {
  const status = err?.response?.status
  const text = detailText(err?.response?.data?.detail)
  if (text) return text
  if (status === 401) return '登录已过期，请重新登录'
  if (status === 429) return '请求过于频繁，请稍后再试'
  if (!err?.response) return err?.code === 'ECONNABORTED' ? 'Agent 响应超时（60 秒）' : 'Agent 服务未启动（默认 8000 端口）'
  return '对话失败（HTTP ' + status + '）'
}

agent.interceptors.response.use(
  (res) => res.data,
  (err) => {
    const status = err.response?.status
    if (status === 401) handleUnauthorized(agentErrorText(err))
    else if (status === 429) ElMessage.warning(agentErrorText(err))
    else if (!err.response) ElMessage.error(agentErrorText(err))
    else ElMessage.error(agentErrorText(err))
    return Promise.reject(err)
  }
)

export const chatApi = {
  send: ({ message, sessionId, confirmToken }) =>
    agent.post('/chat', { message, sessionId, confirmToken })
}
