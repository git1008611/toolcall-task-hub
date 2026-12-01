import { ElMessage } from 'element-plus'
import { auth } from '../store/auth'
import router from '../router'

// 并发 401 时只跳转一次：同一批请求返回后不再重复 replace
let redirecting = false

/**
 * 任务接口（/api）与 Agent 接口（/agent）共用的 401 处理：
 * 清本地登录态 → 跳登录页并保留来源 → 提示原因。
 */
export function handleUnauthorized(message) {
  auth.clear()
  const current = router.currentRoute.value
  if (!redirecting && current.name !== 'login') {
    redirecting = true
    Promise.resolve(router.replace({ path: '/login', query: { redirect: current.fullPath } }))
      .catch(() => {})
      .finally(() => {
        redirecting = false
      })
  }
  ElMessage({ message: message || '登录已过期，请重新登录', type: 'error', grouping: true })
}
