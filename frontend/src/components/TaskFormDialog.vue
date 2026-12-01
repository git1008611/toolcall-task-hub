<template>
  <el-dialog
    :model-value="modelValue"
    :title="task ? '编辑任务 · #' + task.id : '新建任务'"
    width="560px"
    align-center
    :close-on-click-modal="false"
    @update:model-value="close"
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent>
      <el-form-item label="标题" prop="title">
        <el-input v-model="form.title" maxlength="120" show-word-limit placeholder="例如：完成接口文档" />
      </el-form-item>

      <el-form-item label="描述">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="3"
          maxlength="2000"
          show-word-limit
          placeholder="补充上下文、验收标准"
        />
      </el-form-item>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px">
        <el-form-item label="优先级">
          <el-select v-model="form.priority" style="width: 100%">
            <el-option v-for="p in PRIORITY_ORDER" :key="p" :label="PRIORITY_LABEL[p] + '优先级'" :value="p" />
          </el-select>
        </el-form-item>

        <el-form-item label="截止日">
          <el-date-picker
            v-model="form.dueDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择日期"
            style="width: 100%"
          />
        </el-form-item>
      </div>

      <el-form-item label="负责人">
        <el-select v-model="form.assigneeId" placeholder="未指派" clearable style="width: 100%">
          <el-option v-for="u in users" :key="u.id" :label="u.displayName" :value="u.id" />
        </el-select>
      </el-form-item>

      <el-form-item v-if="task" label="状态流转（候选来自 GET /transitions）">
        <el-select v-model="statusTo" :placeholder="'保持 ' + statusLabel(statusInfo.current) + ' 不变'" style="width: 100%">
          <el-option
            v-for="s in statusInfo.allowed"
            :key="s"
            :label="statusLabel(statusInfo.current) + ' → ' + statusLabel(s)"
            :value="s"
          />
        </el-select>
      </el-form-item>

      <div v-if="!task" class="idem">
        <span class="mono">Idempotency-Key</span>
        <span class="mono idem__key">{{ idemKey }}</span>
      </div>
    </el-form>

    <template #footer>
      <el-button @click="close(false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">
        {{ task ? '保存' : '创建任务' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { taskApi } from '../api/tasks'
import { userApi } from '../api/user'
import { PRIORITY_LABEL, PRIORITY_ORDER, statusLabel } from '../utils/labels'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  task: { type: Object, default: null }
})
const emit = defineEmits(['update:modelValue', 'saved'])

const formRef = ref(null)
const saving = ref(false)
const users = ref([])
const statusTo = ref('')
const statusInfo = reactive({ current: '', allowed: [] })
const idemKey = ref('')
const idemFingerprint = ref('')
// 打开弹窗时服务端的截止日：用来判断「原来有、现在被清空」，清空要走 clearDueDate 而不是 dueDate:null
const originalDueDate = ref(null)

const form = reactive({ title: '', description: '', priority: 'MEDIUM', dueDate: null, assigneeId: null })

function newIdemKey() {
  return 'web-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2))
}

/** 幂等键跟表单内容绑定：同内容重试复用同一个键，内容改了立刻换键，避免后端回放上一次的结果 */
function fingerprintOf(f) {
  return JSON.stringify([f.title, f.description, f.priority, f.dueDate, f.assigneeId])
}

/** 保存后以服务端返回的任务为准，避免界面显示与库内不一致 */
function syncFormFrom(task) {
  Object.assign(form, {
    title: task.title,
    description: task.description || '',
    priority: task.priority,
    dueDate: task.dueDate || null,
    assigneeId: task.assigneeId ?? null
  })
  originalDueDate.value = task.dueDate || null
  statusInfo.current = task.status
}

const rules = {
  title: [{ required: true, message: '标题不能为空', trigger: 'blur' }]
}

watch(
  () => props.modelValue,
  async (visible) => {
    if (!visible) return
    statusTo.value = ''
    statusInfo.current = ''
    statusInfo.allowed = []
    if (!users.value.length) {
      try {
        users.value = (await userApi.search('')).data
      } catch (e) {
        users.value = []
      }
    }
    if (props.task) {
      originalDueDate.value = props.task.dueDate || null
      Object.assign(form, {
        title: props.task.title,
        description: props.task.description || '',
        priority: props.task.priority,
        dueDate: props.task.dueDate || null,
        assigneeId: props.task.assigneeId ?? null
      })
      try {
        const res = await taskApi.transitions(props.task.id)
        statusInfo.current = res.data.current
        statusInfo.allowed = res.data.allowed
      } catch (e) {
        statusInfo.current = props.task.status
      }
    } else {
      originalDueDate.value = null
      Object.assign(form, { title: '', description: '', priority: 'MEDIUM', dueDate: null, assigneeId: null })
      idemKey.value = newIdemKey()
      idemFingerprint.value = fingerprintOf(form)
    }
  }
)

function close(v = false) {
  emit('update:modelValue', false)
}

async function submit() {
  try {
    await formRef.value.validate()
  } catch {
    return
  }
  saving.value = true
  try {
    if (!props.task) {
      // 键与内容绑定：同内容重试复用（幂等重放），改了内容就换新键
      const fp = fingerprintOf(form)
      if (fp !== idemFingerprint.value) {
        idemKey.value = newIdemKey()
        idemFingerprint.value = fp
      }
      const res = await taskApi.create(
        {
          title: form.title,
          description: form.description || null,
          priority: form.priority,
          dueDate: form.dueDate,
          assigneeId: form.assigneeId
        },
        idemKey.value
      )
      ElMessage.success('已创建任务 #' + res.data.id)
    } else {
      // 清空截止日必须显式告知后端：dueDate:null 在契约里是「不修改」
      const clearingDueDate = !!originalDueDate.value && !form.dueDate
      let latest = (
        await taskApi.update(props.task.id, {
          title: form.title,
          description: form.description,
          priority: form.priority,
          dueDate: form.dueDate,
          ...(clearingDueDate ? { clearDueDate: true } : {})
        })
      ).data

      if ((latest.assigneeId ?? null) !== (form.assigneeId ?? null)) {
        latest = (await taskApi.assign(props.task.id, form.assigneeId)).data
      }
      if (statusTo.value) {
        latest = (
          await taskApi.changeStatus(props.task.id, {
            to: statusTo.value,
            from: latest.status,
            version: latest.version
          })
        ).data
      }
      // 以服务端返回为准回填，界面不领先于库
      syncFormFrom(latest)
      if (clearingDueDate && latest.dueDate) {
        // 后端未上线 clearDueDate 时不能谎报「已保存」：日期事实上还在
        ElMessage.warning('已保存，但服务端未清空截止日（清空契约尚未生效）')
      } else if (statusTo.value) {
        ElMessage.success('状态已流转至 ' + statusLabel(latest.status))
      } else {
        ElMessage.success('已保存')
      }
    }
    emit('saved')
    emit('update:modelValue', false)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.idem {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 10.5px;
  color: var(--ink-3);
  letter-spacing: 0.08em;
  border-top: 1px dashed var(--line);
  padding-top: 12px;
}
.idem__key {
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 62%;
}
</style>
