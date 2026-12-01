import axios from 'axios'
import { ElMessage } from 'element-plus'
import { auth } from '../store/auth'
import { handleUnauthorized } from './session'

const http = axios.create({ baseURL: '/api', timeout: 8000 })

http.interceptors.request.use((cfg) => {
  if (auth.token) cfg.headers.Authorization = 'Bearer ' + auth.token
  return cfg
})

/** 40901 版本冲突 / 40902 幂等键处理中：属于「重试即可」，不当成错误告警 */
export function isConflictError(err) {
  const code = err?.bizCode ?? err?.code
  return code === 40901 || code === 40902
}

// 后端统一信封 {code, message, data, requestId}：code!==0 弹错并抛出，调用方只处理成功分支
http.interceptors.response.use(
  (res) => {
    const body = res.data
    if (body && typeof body.code === 'number' && body.code !== 0) {
      ElMessage({
        message: body.message || '请求失败',
        type: isConflictError({ code: body.code }) ? 'warning' : 'error',
        grouping: true
      })
      return Promise.reject(Object.assign(new Error(body.message), { code: body.code, bizCode: body.code, data: body.data }))
    }
    return body
  },
  (err) => {
    const status = err.response?.status
    const body = err.response?.data
    // 后端业务错误走 4xx：把业务码也挂到 Error 上（不覆盖 axios 自己的 err.code），
    // 调用方才能按 40901/40902 分支处理，而不是只能看到 HTTP 409
    if (body && typeof body.code === 'number') {
      err.bizCode = body.code
      err.data = body.data
    }
    if (status === 401) {
      handleUnauthorized(body?.message)
    } else if (status === 403) {
      ElMessage.error(body?.message || '无权限')
    } else if (!err.response) {
      ElMessage.error(
        err.code === 'ECONNABORTED' ? '请求超时（8 秒），后端可能繁忙，请稍后重试' : '网络异常，后端是否已启动？'
      )
    } else if (isConflictError(err)) {
      ElMessage({ message: body?.message || '操作冲突，请重试', type: 'warning', grouping: true })
    } else {
      ElMessage.error(body?.message || '请求失败')
    }
    return Promise.reject(err)
  }
)

export default http
