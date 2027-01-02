<template>
  <el-card class="share-materials-card" :class="{ 'phone-mode': isPhone }">
    <!-- 拉取失败时表单停在空值上，而本页保存会提交 shareCover / shareTitleTemplate，
         若此时照常提交会把企业已配好的转发缩略图与标题模板清空，故禁用保存。 -->
    <el-alert
      v-if="!loadOk && !loading"
      type="error"
      :closable="false"
      show-icon
      class="sm-load-fail"
      title="分享设置未加载成功，已禁用保存"
    >
      页面上现在显示的是未配置状态，不是该企业的实际设置。此时保存会清空已配置的转发缩略图与标题模板。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <el-form label-width="120px" class="sm-form">
      <el-divider content-position="left">转发给朋友时的呈现</el-divider>
      <p class="sm-desc">员工把名片 / 企业门户转发到微信时展示的缩略图与聊天标题；留空沿用默认。</p>

      <el-form-item label="转发缩略图">
        <UploadField
          v-model="shareCover"
          library-type="background"
          :multiple="false"
          tip="建议 5:4 横幅（如 750×600），JPG/PNG，≤10MB"
        />
        <div class="sm-hint">
          只影响「转发给朋友 / 群」时的封面图（微信按 5:4 裁切），不改名片页本身；配置后对全部员工生效，员工自选样式不覆盖它。
        </div>
      </el-form-item>

      <el-form-item label="转发标题模板">
        <el-input
          v-model="shareTitleTemplate"
          maxlength="60"
          show-word-limit
          :placeholder="shareTitlePlaceholder"
        />
        <div class="sm-hint">
          可用占位符：<code v-pre>{{name}}</code> 姓名、<code v-pre>{{title}}</code> 职位、<code v-pre>{{company}}</code>
          企业简称（无简称时用全称）。留空使用默认模板；某个字段为空时会自动去掉旁边多余的分隔符。
          企业门户页 / 团队成员页没有员工上下文，模板里只替换企业名。
        </div>
        <div class="sm-preview">示例：{{ shareTitlePreview }}</div>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref, computed, onMounted } from 'vue'
import { getHomeLayout, saveHomeLayout } from '@/api/content'
import UploadField from '@/components/UploadField.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

// embedded=true：在「小程序设置 → 对外物料」内嵌时，保存由父组件页签栏统一提供。
defineProps<{ embedded?: boolean }>()
const { isPhone } = useBreakpoint()

const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)
const shareCover = ref('')
const shareTitleTemplate = ref('')
const savedSnapshot = ref('')

// 0116：转发标题模板（空串 = 端上用内置默认模板「姓名 · 职位 | 企业简称」）
const DEFAULT_SHARE_TITLE_TEMPLATE = '{{name}} · {{title}} | {{company}}'
const shareTitlePlaceholder = '留空使用默认：' + DEFAULT_SHARE_TITLE_TEMPLATE
// 与小程序 utils/share.ts 同口径的占位符替换（示例值固定，不用真实员工数据）
function previewShareTitle(tpl: string): string {
  const src = String(tpl || '').trim() || DEFAULT_SHARE_TITLE_TEMPLATE
  return src
    .replace(/\{\{\s*name\s*\}\}/g, '张伟')
    .replace(/\{\{\s*title\s*\}\}/g, '销售总监')
    .replace(/\{\{\s*company\s*\}\}/g, '朗汇机电')
    .trim()
}
const shareTitlePreview = computed(() => previewShareTitle(shareTitleTemplate.value))

function formSnapshot(): string {
  return JSON.stringify({ shareCover: shareCover.value, shareTitleTemplate: shareTitleTemplate.value })
}
const dirty = computed(() => loadOk.value && formSnapshot() !== savedSnapshot.value)
const canSave = computed(() => loadOk.value && !loading.value)

async function load() {
  loading.value = true
  try {
    const d = await getHomeLayout()
    shareCover.value = d?.shareCover || ''
    shareTitleTemplate.value = d?.shareTitleTemplate || ''
    savedSnapshot.value = formSnapshot()
    loadOk.value = true
  } catch {
    /* 拦截器已提示；loadOk 保持 false，禁止保存以免清空已配置内容 */
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!loadOk.value) {
    ElMessage.warning('分享设置未加载成功，已阻止保存以免清空已有配置，请先重新加载')
    return
  }
  saving.value = true
  try {
    // 只提交对外分享两项；后端 PUT 是指针语义，不会冲掉风格、板块顺序等其它页签的配置。
    await saveHomeLayout({
      shareCover: shareCover.value,
      shareTitleTemplate: shareTitleTemplate.value,
    })
    savedSnapshot.value = formSnapshot()
    ElMessage.success('已保存对外分享设置')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({ load, save, loading, saving, loadOk, canSave, dirty })
</script>

<style scoped>
.share-materials-card {
  margin-top: 14px;
}
.share-materials-card :deep(.el-card__body) {
  overflow: visible;
}
.sm-load-fail {
  margin-bottom: 12px;
}
.sm-form {
  max-width: 720px;
}
.sm-desc {
  margin: 0 0 8px;
  color: #606266;
  font-size: 13px;
  line-height: 1.7;
}
.sm-hint {
  flex: 0 0 100%;
  margin-top: 6px;
  color: #909399;
  font-size: 12px;
  line-height: 1.6;
}
.sm-preview {
  flex: 0 0 100%;
  margin-top: 8px;
  font-size: 13px;
  color: #606266;
}
.phone-mode .sm-form {
  max-width: 100%;
}
</style>
