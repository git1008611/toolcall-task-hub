import { createRouter, createWebHistory } from 'vue-router'
import { auth } from '../store/auth'

const routes = [
  { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), meta: { public: true } },
  { path: '/tasks', name: 'tasks', component: () => import('../views/TaskBoard.vue') },
  { path: '/', redirect: '/tasks' },
  { path: '/:pathMatch(.*)*', redirect: '/tasks' }
]

const router = createRouter({ history: createWebHistory(), routes })

router.beforeEach((to) => {
  // 仅开发期便利：支持 /tasks?token=xxx 直接进入（用于截图与联调）
  if (import.meta.env.DEV && to.query.token) {
    auth.saveToken(String(to.query.token))
    const q = { ...to.query }
    delete q.token
    return { path: to.path, query: q, replace: true }
  }
  if (!to.meta.public && !auth.token) return { path: '/login', query: { redirect: to.fullPath } }
  if (to.name === 'login' && auth.token) return { path: '/tasks' }
  return true
})

export default router
