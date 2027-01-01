<template>
  <el-card :class="{ 'phone-mode': isPhone }">
    <el-alert type="info" :closable="false" show-icon class="scope-tip">
      <template #title>独立版小程序「我的」首屏</template>
      <div class="scope-tip-body">
        企业 LOGO 与企业名下方的一行门面副标题，用于交代企业身份。留空使用默认文案
        <code>{{ DEFAULT_ORG_TAGLINE }}</code>；平台版由企业切换条承担身份选择，不展示这一行。
      </div>
    </el-alert>

    <el-form :model="form" label-width="110px" style="max-width: 640px">
      <el-form-item label="门面副标题">
        <el-input
          v-model="form.mpOrgTagline"
          maxlength="40"
          show-word-limit
          :disabled="saving"
          placeholder="默认：企业专属数字名片 · 连接每一次商务相遇"
        />
        <div class="field-tip">最多 40 字；留空即恢复默认一行文案，保存后小程序下次进入生效</div>
      </el-form-item>
    </el-form>

    <div class="preview-box">
      <div class="preview-label">小程序「我的」首屏效果</div>
      <div class="preview-line">{{ form.shortName || form.fullName || '企业名称' }}</div>
      <div class="preview-sub">{{ form.mpOrgTagline.trim() || DEFAULT_ORG_TAGLINE }}</div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getCompanyInfo, saveCompanyInfo } from '@/api/content'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 0113：门面副标题归「小程序设置 → 企业门面」页签（与 model.DefaultMPOrgTagline /
// 小程序 DEFAULT_ORG_SUBTITLE 同文案）。后台留空 = 回落默认，存量租户零视觉突变。
const DEFAULT_ORG_TAGLINE = '企业专属数字名片 · 连接每一次商务相遇'

// embedded=true：内嵌在「小程序设置」页签里，保存 / 重新加载由父组件切换栏统一提供。
const props = defineProps<{ embedded?: boolean }>()
void props

const { isPhone } = useBreakpoint()
const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)

// 与 /admin/company-info 共用一份数据：该接口是全量覆盖写，所以其余字段必须原样带回，
// 只把 mpOrgTagline 当成本页唯一可编辑项，保存时不能只提交这一个字段。
const form = reactive({
  fullName: '',
  shortName: '',
  mpOrgTagline: '',
  address: '',
  tel: '',
  logo: '',
})
const savedTagline = ref('')

const canSave = computed(() => loadOk.value)
const dirty = computed(() => loadOk.value && form.mpOrgTagline !== savedTagline.value)

async function load() {
  loading.value = true
  try {
    const d = await getCompanyInfo()
    form.fullName = d?.fullName || ''
    form.shortName = d?.shortName || ''
    form.mpOrgTagline = d?.mpOrgTagline || ''
    form.address = d?.address || ''
    form.tel = d?.tel || ''
    form.logo = d?.logo || ''
    savedTagline.value = form.mpOrgTagline
    loadOk.value = true
  } catch {
    /* 拦截器已提示；loadOk 保持 false，防止未加载就保存覆盖旧配置 */
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!canSave.value) {
    ElMessage.warning('配置未加载成功，已阻止保存以免覆盖已有设置，请先重新加载')
    return
  }
  saving.value = true
  try {
    await saveCompanyInfo({
      fullName: form.fullName,
      shortName: form.shortName,
      mpOrgTagline: form.mpOrgTagline,
      address: form.address,
      tel: form.tel,
      logo: form.logo,
    })
    savedTagline.value = form.mpOrgTagline
    ElMessage.success('已保存门面副标题，访客下次进入小程序即可看到')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(load)

defineExpose({ load, save, loading, saving, canSave, dirty })
</script>

<style scoped>
.scope-tip {
  margin-bottom: 16px;
}
.scope-tip-body {
  font-size: 12px;
  line-height: 1.7;
}
.field-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.preview-box {
  margin-top: 12px;
  padding: 16px 20px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafbfc;
}
.preview-label {
  font-size: 12px;
  color: #909399;
  margin-bottom: 10px;
}
.preview-line {
  font-size: 18px;
  font-weight: 600;
  color: #303133;
}
.preview-sub {
  margin-top: 6px;
  font-size: 13px;
  color: #8a94a0;
}
.phone-mode :deep(.el-form) {
  max-width: 100%;
}
</style>
