<template>
  <el-card :class="{ 'phone-mode': isPhone }">
    <el-alert type="info" :closable="false" show-icon class="scope-tip">
      <template #title>企业门户页设置</template>
      <div class="scope-tip-body">
        这一页按访客第一眼的顺序配置：企业门户页的门面形象与内容取舍、访客留资由谁承接、是否展示员工名片墙。
        员工「我的」页首屏与平台门户企业卡片在页末「其他展示位置」展开。副标题留空会用默认文案，企业卡片的三项留空则不展示。
        员工在个人名片页自选的风格不会影响门户页；企业统一的风格与配色同时作用于员工名片页与企业门户页。
      </div>
    </el-alert>

    <!-- 访客第一眼优先：门面形象 → 访客留资 → 员工名片墙；
         低频的员工「我的」页首屏与平台门户企业卡片收进页末折叠区。 -->
    <PortalFaceConfig
      ref="faceRef"
      :company="{
        fullName: form.fullName,
        shortName: form.shortName,
        logo: form.logo,
        tel: form.tel,
        address: form.address,
      }"
      :company-name="form.fullName || form.shortName"
    />
    <PortalVisitorConfig ref="visitorRef" embedded />

    <div class="other-fold">
      <button type="button" class="fold-head" :aria-expanded="otherOpen" @click="otherOpen = !otherOpen">
        <span class="fold-caret" :class="{ open: otherOpen }"></span>
        <span>其他展示位置</span>
        <span class="fold-sub">员工「我的」页首屏 · 平台门户企业卡片</span>
      </button>
      <div v-show="otherOpen" class="fold-body">
        <h4 class="section-title">小程序「我的」页首屏</h4>
        <el-form :model="form" label-width="110px" style="max-width: 640px">
          <el-form-item label="门面副标题">
            <el-input
              v-model="form.mpOrgTagline"
              maxlength="40"
              show-word-limit
              :disabled="saving"
              placeholder="默认：企业专属数字名片 · 连接每一次商务相遇"
            />
            <div class="field-tip">
              企业 LOGO 与企业名下方的一行副标题，用于交代企业身份。留空使用默认文案
              <code>{{ DEFAULT_ORG_TAGLINE }}</code>；在平台门户里，访客身份由顶部企业切换条承担，不展示这一行。
            </div>
          </el-form-item>
        </el-form>

        <div class="preview-box">
          <div class="preview-label">小程序「我的」首屏效果</div>
          <div class="preview-line">{{ form.shortName || form.fullName || '企业名称' }}</div>
          <div class="preview-sub">{{ form.mpOrgTagline.trim() || DEFAULT_ORG_TAGLINE }}</div>
        </div>

        <!-- 0117：平台门户企业卡片展示（原在「公司信息」页）。与门面副标题同属企业对外露出的
             门面信息，收在同一页签统一配置；三项各自独立留空即不展示，卡片退回「名称 + LOGO」。 -->
        <h4 class="section-title">平台门户企业卡片展示</h4>
        <el-form :model="form" label-width="110px" style="max-width: 640px">
          <el-form-item label="行业标签">
            <el-input
              v-model="form.portalIndustry"
              maxlength="20"
              show-word-limit
              placeholder="如：工业除尘"
            />
            <div class="field-tip">显示在卡片名称右侧的小徽标，最多 20 字；留空不显示</div>
          </el-form-item>
          <el-form-item label="一句话简介">
            <el-input
              v-model="form.portalTagline"
              maxlength="40"
              show-word-limit
              placeholder="如：专注车间除尘 20 年"
            />
            <div class="field-tip">展示在卡片名称下方一行，最多 40 字；留空不显示</div>
          </el-form-item>
          <el-form-item label="区域地址">
            <el-input
              v-model="form.portalAddress"
              maxlength="40"
              show-word-limit
              placeholder="如：江苏苏州"
            />
            <div class="field-tip">建议填城市 / 区域，门户列表里一行展示；留空不显示</div>
          </el-form-item>
        </el-form>

          <div class="preview-box">
          <div class="preview-label">平台门户「选择企业」列表里的企业卡片效果</div>
          <div class="portal-card">
            <div class="portal-card-logo">{{ logoMark }}</div>
            <div class="portal-card-body">
              <div class="portal-card-head">
                <span class="portal-card-name">{{ form.shortName || form.fullName || '企业名称' }}</span>
                <span class="portal-card-industry" v-if="form.portalIndustry.trim()">
                  {{ form.portalIndustry.trim() }}
                </span>
              </div>
              <div class="portal-card-tagline" v-if="form.portalTagline.trim()">
                {{ form.portalTagline.trim() }}
              </div>
              <div
                class="portal-card-sub"
                v-if="form.shortName && form.fullName && form.fullName !== form.shortName"
              >
                {{ form.fullName }}
              </div>
              <div class="portal-card-address" v-if="form.portalAddress.trim()">
                {{ form.portalAddress.trim() }}
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getCompanyInfo, saveCompanyInfo } from '@/api/content'
import { useBreakpoint } from '@/composables/useBreakpoint'
import PortalVisitorConfig from './PortalVisitorConfig.vue'
import PortalFaceConfig from './PortalFaceConfig.vue'

// 门面副标题归「小程序设置 → 企业门户页」页签的「其他展示位置」（与
// model.DefaultMPOrgTagline / 小程序 DEFAULT_ORG_SUBTITLE 同文案）。
// 后台留空 = 回落默认，存量企业零视觉突变。
const DEFAULT_ORG_TAGLINE = '企业专属数字名片 · 连接每一次商务相遇'

// embedded=true：内嵌在「小程序设置」页签里，保存 / 重新加载由父组件切换栏统一提供。
const props = defineProps<{ embedded?: boolean }>()
void props

const { isPhone } = useBreakpoint()
const visitorRef = ref<InstanceType<typeof PortalVisitorConfig> | null>(null)
const faceRef = ref<InstanceType<typeof PortalFaceConfig> | null>(null)
const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)
// 低频的两处展示位置默认收起，管理员打开页签先看到门户页形象与访客接待设置
const otherOpen = ref(false)

// 与 /admin/company-info 共用一份数据：门面副标题与门户卡片三项（0117）都归本页维护，
// 保存时把公司信息其余字段原样带回（后端虽已是指针语义，这里保持整单提交的习惯，
// 避免日后接口语义回退时静默丢数据）。
const form = reactive({
  fullName: '',
  shortName: '',
  mpOrgTagline: '',
  address: '',
  tel: '',
  logo: '',
  // 0117：平台门户企业卡片展示三项（空串 = 不展示）
  portalIndustry: '',
  portalTagline: '',
  portalAddress: '',
})
// 已保存快照：任何一项门面字段与快照不一致即视为有未保存修改（父级切换栏据此提示）
const saved = reactive({
  mpOrgTagline: '',
  portalIndustry: '',
  portalTagline: '',
  portalAddress: '',
})

const canSave = computed(
  () =>
    loadOk.value &&
    (visitorRef.value as any)?.canSave !== false &&
    (faceRef.value as any)?.canSave !== false,
)
const dirty = computed(
  () =>
    (loadOk.value &&
      (form.mpOrgTagline !== saved.mpOrgTagline ||
        form.portalIndustry !== saved.portalIndustry ||
        form.portalTagline !== saved.portalTagline ||
        form.portalAddress !== saved.portalAddress)) ||
    (visitorRef.value as any)?.dirty === true ||
    (faceRef.value as any)?.dirty === true
)
// 预览卡 LOGO 位：与小程序无 LOGO 占位一致，取企业名首字
const logoMark = computed(() => (form.shortName || form.fullName || '企').slice(0, 1))

async function load() {
  loading.value = true
  try {
    const [d] = await Promise.all([
      getCompanyInfo(),
      visitorRef.value?.load?.(),
      faceRef.value?.load?.(),
    ])
    form.fullName = d?.fullName || ''
    form.shortName = d?.shortName || ''
    form.mpOrgTagline = d?.mpOrgTagline || ''
    form.address = d?.address || ''
    form.tel = d?.tel || ''
    form.logo = d?.logo || ''
    // 老后端 / 兜底对象没有这三项时回落空串，受控输入框不出现 undefined
    form.portalIndustry = d?.portalIndustry || ''
    form.portalTagline = d?.portalTagline || ''
    form.portalAddress = d?.portalAddress || ''
    saved.mpOrgTagline = form.mpOrgTagline
    saved.portalIndustry = form.portalIndustry
    saved.portalTagline = form.portalTagline
    saved.portalAddress = form.portalAddress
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
      portalIndustry: form.portalIndustry,
      portalTagline: form.portalTagline,
      portalAddress: form.portalAddress,
    })
    saved.mpOrgTagline = form.mpOrgTagline
    saved.portalIndustry = form.portalIndustry
    saved.portalTagline = form.portalTagline
    saved.portalAddress = form.portalAddress
    await visitorRef.value?.save?.(true)
    await faceRef.value?.save?.(true)
    ElMessage.success('已保存企业门户页设置，访客下次进入小程序即可看到')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(load)

const isLoading = computed(
  () =>
    loading.value ||
    (visitorRef.value as any)?.loading === true ||
    (faceRef.value as any)?.loading === true,
)
const isSaving = computed(
  () =>
    saving.value ||
    (visitorRef.value as any)?.saving === true ||
    (faceRef.value as any)?.saving === true,
)
defineExpose({ load, save, loading: isLoading, saving: isSaving, canSave, dirty })
</script>

<style scoped>
/* 与「内容与展示」同口径：放开卡片 overflow，门户页右侧吸顶预览栏才能随滚动吸顶。 */
.el-card {
  overflow: visible;
}
.el-card :deep(.el-card__body) {
  overflow: visible;
}
.scope-tip {
  margin-bottom: 16px;
}
.scope-tip-body {
  font-size: 12px;
  line-height: 1.7;
}
.section-title {
  margin: 20px 0 12px;
  padding-left: 8px;
  border-left: 3px solid var(--el-color-primary);
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  line-height: 1.4;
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
/* 门户卡片预览：对齐小程序 portal.wxml 的「LOGO + 名称/行业徽标/简介/全称/地址」结构 */
.portal-card {
  display: flex;
  align-items: center;
  padding: 12px 14px;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 2px 8px rgba(31, 45, 61, 0.06);
}
.portal-card-logo {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-right: 12px;
  border-radius: 8px;
  background: #eef3fb;
  color: var(--el-color-primary);
  font-size: 16px;
  font-weight: 600;
}
.portal-card-body {
  flex: 1;
  min-width: 0;
}
.portal-card-head {
  display: flex;
  align-items: center;
  min-width: 0;
}
.portal-card-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 15px;
  font-weight: 600;
  color: #2b3745;
}
.portal-card-industry {
  flex: none;
  max-width: 40%;
  margin-left: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  background: #eef3fb;
  color: var(--el-color-primary);
  font-size: 11px;
  line-height: 1.6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.portal-card-tagline {
  margin-top: 4px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  color: #4a5563;
}
.portal-card-sub {
  margin-top: 3px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  color: #a9b4c0;
}
.portal-card-address {
  margin-top: 3px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 11px;
  color: #8b98a6;
}
.phone-mode :deep(.el-form) {
  max-width: 100%;
}
/* 低频展示位置折叠区：默认收起，点开后与上方设置同一套表单节奏 */
.other-fold {
  margin-top: 24px;
  border-top: 1px solid #ebeef5;
}
.fold-head {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  padding: 10px 12px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafbfc;
  cursor: pointer;
  font-size: 13px;
  color: #303133;
  text-align: left;
}
.fold-head:hover {
  background: #f5f7fa;
}
.fold-caret {
  flex: none;
  width: 0;
  height: 0;
  border-left: 5px solid #909399;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform .18s ease;
}
.fold-caret.open {
  transform: rotate(90deg);
}
.fold-sub {
  margin-left: auto;
  font-size: 12px;
  color: #909399;
}
.fold-body {
  padding-top: 4px;
}
</style>
