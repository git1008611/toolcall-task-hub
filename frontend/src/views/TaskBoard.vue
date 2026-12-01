<template>
  <div class="shell">
    <header class="masthead">
      <div class="masthead__brand">
        <span class="mark">TCTH</span>
        <span class="rule" style="width: 26px; flex: none"></span>
        <span class="masthead__title">工具调用任务中枢</span>
      </div>
      <nav class="masthead__nav">
        <span class="nav-item is-active">01 任务台</span>
        <span class="nav-item nav-item--btn" @click="panelVisible = true">02 对话面板</span>
      </nav>
      <div class="masthead__user">
        <span>{{ auth.user?.displayName || '未登录' }}</span>
        <span class="role">{{ auth.user?.role }}</span>
        <button class="link" @click="logout">退出</button>
      </div>
    </header>

    <main class="board">
      <div class="board__head">
        <div>
          <div class="eyebrow">01 / 任务台</div>
          <h1 class="board__title">任务清单</h1>
        </div>
        <div class="stats">
          <div class="stat" v-for="s in statCards" :key="s.key" :class="{ 'is-accent': s.accent }">
            <b>{{ s.value }}</b>
            <span>{{ s.label }}</span>
          </div>
        </div>
      </div>

      <div class="toolbar">
        <el-select v-model="query.status" placeholder="全部状态" clearable style="width: 128px" @change="reload">
          <el-option v-for="s in STATUS_ORDER" :key="s" :label="STATUS_LABEL[s]" :value="s" />
        </el-select>

        <el-select v-model="query.priority" placeholder="全部优先级" clearable style="width: 128px" @change="reload">
          <el-option v-for="p in PRIORITY_ORDER" :key="p" :label="PRIORITY_LABEL[p] + '优先级'" :value="p" />
        </el-select>

        <el-select v-model="query.assigneeId" placeholder="全部负责人" clearable style="width: 140px" @change="reload">
          <el-option v-for="u in users" :key="u.id" :label="u.displayName" :value="u.id" />
        </el-select>

        <el-date-picker
          v-model="query.dueRange"
          type="daterange"
          range-separator="→"
          start-placeholder="截止起"
          end-placeholder="截止止"
          value-format="YYYY-MM-DD"
          style="width: 240px"
          @change="reload"
        />

        <el-input
          v-model="query.keyword"
          placeholder="搜索标题或描述"
          clearable
          style="width: 200px"
          @keyup.enter="reload"
          @clear="reload"
        />

        <div class="toolbar__spacer"></div>

        <el-button @click="reload" :loading="loading">刷新</el-button>
        <el-button type="primary" @click="openCreate">新建任务</el-button>
      </div>

      <div class="panel">
        <div v-if="loadError" class="load-error">
          <span>{{ loadError }}</span>
          <button class="link" @click="load">重试</button>
        </div>

        <el-table
          :data="rows"
          v-loading="loading"
          style="width: 100%"
          :empty-text="' '"
          @row-click="openDetail"
        >
          <el-table-column label="编号" width="82">
            <template #default="{ row }">
              <span class="mono muted">#{{ row.id }}</span>
            </template>
          </el-table-column>

          <el-table-column label="任务" min-width="280">
            <template #default="{ row }">
              <span class="task-title">{{ row.title }}</span>
              <span v-if="row.description" class="task-desc">{{ row.description }}</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="104">
            <template #default="{ row }">
              <span class="chip" :class="'chip--' + row.status"><i></i><span>{{ STATUS_LABEL[row.status] }}</span></span>
            </template>
          </el-table-column>

          <el-table-column label="优先级" width="86">
            <template #default="{ row }">
              <span class="prio" :class="'prio--' + row.priority">{{ PRIORITY_LABEL[row.priority] }}</span>
            </template>
          </el-table-column>

          <el-table-column label="负责人" width="104">
            <template #default="{ row }">
              <span :class="{ muted: !row.assigneeName }">{{ row.assigneeName || '未指派' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="截止" width="118">
            <template #default="{ row }">
              <span class="mono" :class="{ overdue: isOverdue(row) }">{{ fmtDate(row.dueDate) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="128" align="right">
            <template #default="{ row }">
              <div class="row-actions" @click.stop>
                <button class="link" @click="openDetail(row)">详情</button>
                <button v-if="canManage(row)" class="link" @click="openEdit(row)">编辑</button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="!loading && !loadError && !rows.length" class="empty">这里还没有任务</div>

        <div class="panel__foot">
          <span class="mono">共 {{ total }} 条 · 第 {{ query.page }} 页</span>
          <el-pagination
            v-model:current-page="query.page"
            v-model:page-size="query.size"
            :total="total"
            :page-sizes="[10, 20, 50]"
            layout="sizes, prev, pager, next"
            background
            @current-change="load"
            @size-change="reload"
          />
        </div>
      </div>
    </main>

    <TaskFormDialog v-model="formVisible" :task="editing" @saved="onSaved" />
    <TaskDetailDrawer v-model="detailVisible" :task-id="detailId" @changed="onChanged" @edit="onEditFromDrawer" />
    <AgentPanel v-model="panelVisible" @completed="onChanged" />
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { taskApi } from '../api/tasks'
import { userApi } from '../api/user'
import { auth } from '../store/auth'
import { STATUS_LABEL, STATUS_ORDER, PRIORITY_LABEL, PRIORITY_ORDER, isOverdue, fmtDate } from '../utils/labels'
import TaskFormDialog from '../components/TaskFormDialog.vue'
import TaskDetailDrawer from '../components/TaskDetailDrawer.vue'
import AgentPanel from '../components/AgentPanel.vue'

const router = useRouter()

const rows = ref([])
const total = ref(0)
const loading = ref(false)
const loadError = ref('')
const users = ref([])
// 请求序号：快速切筛选/翻页时只接受最后一次发出的响应
let loadSeq = 0
const counts = reactive({ TODO: 0, IN_PROGRESS: 0, DONE: 0, TOTAL: 0 })

const query = reactive({
  status: '',
  priority: '',
  assigneeId: null,
  dueRange: null,
  keyword: '',
  page: 1,
  size: 10
})

const formVisible = ref(false)
const editing = ref(null)
const detailVisible = ref(false)
const detailId = ref(null)
const panelVisible = ref(false)

const statCards = computed(() => [
  { key: 'TODO', label: '待办', value: counts.TODO },
  { key: 'IN_PROGRESS', label: '进行中', value: counts.IN_PROGRESS, accent: true },
  { key: 'DONE', label: '已完成', value: counts.DONE },
  { key: 'TOTAL', label: '总计', value: counts.TOTAL }
])

function params() {
  const p = { page: query.page, size: query.size }
  if (query.status) p.status = query.status
  if (query.priority) p.priority = query.priority
  if (query.assigneeId) p.assigneeId = query.assigneeId
  if (query.keyword) p.keyword = query.keyword.trim()
  if (query.dueRange && query.dueRange.length === 2) {
    p.dueAfter = query.dueRange[0]
    p.dueBefore = query.dueRange[1]
  }
  return p
}

async function load() {
  const my = ++loadSeq
  loading.value = true
  loadError.value = ''
  try {
    const res = await taskApi.list(params())
    if (my !== loadSeq) return // 已有更新的请求，丢弃这次结果
    rows.value = res.data.list
    total.value = res.data.total
    if (!rows.value.length && total.value > 0 && query.page > 1) {
      // 当前页已被清空：回到第一页重新取（inner 请求会接管 loading/序号）
      query.page = 1
      await load()
      return
    }
  } catch (e) {
    if (my !== loadSeq) return
    // 不要用空数组冒充「没有任务」：保留上一次成功的数据，只提示失败并给重试入口
    const reason = e?.response?.data?.message || (e?.response ? '请求失败' : '网络异常，请检查后端是否可用')
    loadError.value = '加载失败：' + reason
    if (!rows.value.length) total.value = 0
  } finally {
    if (my === loadSeq) loading.value = false
  }
}

async function loadCounts() {
  const keys = ['TODO', 'IN_PROGRESS', 'DONE']
  const res = await Promise.all(keys.map((s) => taskApi.list({ status: s, page: 1, size: 1 }).catch(() => null)))
  keys.forEach((k, i) => {
    counts[k] = res[i]?.data?.total ?? 0
  })
  counts.TOTAL = counts.TODO + counts.IN_PROGRESS + counts.DONE + (counts.CLOSED || 0) + (counts.CANCELLED || 0)
  const [closed, cancelled] = await Promise.all([
    taskApi.list({ status: 'CLOSED', page: 1, size: 1 }).catch(() => null),
    taskApi.list({ status: 'CANCELLED', page: 1, size: 1 }).catch(() => null)
  ])
  counts.CLOSED = closed?.data?.total ?? 0
  counts.CANCELLED = cancelled?.data?.total ?? 0
  counts.TOTAL = counts.TODO + counts.IN_PROGRESS + counts.DONE + counts.CLOSED + counts.CANCELLED
}

async function loadUsers() {
  try {
    const res = await userApi.search('')
    users.value = res.data
  } catch (e) {
    users.value = []
  }
}

function reload() {
  query.page = 1
  load()
}

function canManage(row) {
  return auth.user?.role === 'ADMIN' || row.creatorId === auth.user?.id
}

function openCreate() {
  editing.value = null
  formVisible.value = true
}

function openEdit(row) {
  editing.value = { ...row }
  formVisible.value = true
}

function openDetail(row) {
  detailId.value = row.id
  detailVisible.value = true
}

function onSaved() {
  load()
  loadCounts()
}

function onChanged() {
  load()
  loadCounts()
}

function onEditFromDrawer(task) {
  detailVisible.value = false
  openEdit(task)
}

function logout() {
  auth.clear()
  ElMessage.success('已退出')
  router.replace('/login')
}

onMounted(() => {
  load()
  loadCounts()
  loadUsers()
})
</script>

<style scoped>
.load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 12px;
  padding: 9px 12px;
  border-left: 2px solid var(--accent);
  background: var(--accent-soft);
  color: var(--ink);
  font-size: 12.5px;
}
</style>
