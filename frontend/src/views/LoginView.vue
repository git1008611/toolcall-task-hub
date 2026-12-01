<template>
  <div class="login">
    <section class="login__left">
      <div class="login__top">
        <span class="mark">TCTH</span>
        <span class="rule"></span>
        <span class="mono muted" style="font-size: 11px; letter-spacing: 0.18em">TOOLCALL TASK HUB</span>
      </div>

      <h1 class="login__statement">
        <span>把一句话，</span>
        <span>变成一次<em>可靠</em>的</span>
        <span>工具调用。</span>
      </h1>

      <p class="login__sub">
        Agent 只是另一个客户端 —— 同一套 API、同一套校验、同一套权限。
        校验、重试、幂等、预算、确认，五处会坏的地方都有工程手段兜住。
      </p>

      <footer class="login__foot">
        <div><b>5 态状态机</b><span>迁移表驱动 · 条件更新</span></div>
        <div><b>幂等创建</b><span>Idempotency-Key 同事务</span></div>
        <div><b>全链路审计</b><span>task_event 可回放</span></div>
      </footer>
    </section>

    <section class="login__right">
      <form class="login__form" @submit.prevent="submit">
        <h2>登录</h2>
        <p class="hint">使用种子账号进入任务台</p>

        <div class="field">
          <label>账号 / Username</label>
          <el-input v-model="form.username" placeholder="zhangsan" size="large" autocomplete="username" />
        </div>

        <div class="field">
          <label>密码 / Password</label>
          <el-input
            v-model="form.password"
            type="password"
            show-password
            placeholder="123456"
            size="large"
            autocomplete="current-password"
          />
        </div>

        <el-button class="login__submit" type="primary" native-type="submit" :loading="loading">
          进入任务台
        </el-button>

        <div class="accounts">
          演示账号：<b>zhangsan / lisi</b>（USER）、<b>admin</b>（ADMIN）· 密码均为
          <span @click="fill('zhangsan')">123456</span>，点击填入
        </div>
      </form>
    </section>
  </div>
</template>

<script setup>
import { reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { userApi } from '../api/user'
import { auth } from '../store/auth'

const router = useRouter()
const route = useRoute()
const loading = ref(false)
const form = reactive({ username: 'zhangsan', password: '123456' })

function fill(name) {
  form.username = name
  form.password = '123456'
}

async function submit() {
  if (!form.username || !form.password) {
    ElMessage.warning('请输入账号和密码')
    return
  }
  loading.value = true
  try {
    const res = await userApi.login({ username: form.username, password: form.password })
    auth.save(res.data.user, res.data.token)
    ElMessage.success('欢迎，' + res.data.user.displayName)
    router.replace(String(route.query.redirect || '/tasks'))
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}
</script>
