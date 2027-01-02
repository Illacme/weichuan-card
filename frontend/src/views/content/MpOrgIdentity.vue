<template>
  <el-card :class="{ 'phone-mode': isPhone }">
    <el-alert type="info" :closable="false" show-icon class="scope-tip">
      <template #title>企业门面展示</template>
      <div class="scope-tip-body">
        这一页集中配置企业对外露出的门面信息：独立版小程序「我的」首屏的一行门面副标题，
        以及平台版小程序门户首页「选择企业」列表里的企业卡片展示（行业标签 / 一句话简介 /
        区域地址），和企业门户页「资质荣誉」区块展示哪个业绩分类。各自独立生效，都有兜底或隐藏处理。
      </div>
    </el-alert>

    <h4 class="section-title">独立版「我的」首屏</h4>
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
          <code>{{ DEFAULT_ORG_TAGLINE }}</code>；平台版由企业切换条承担身份选择，不展示这一行。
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
      <div class="preview-label">平台版「选择企业」列表里的企业卡片效果（仅平台版小程序展示）</div>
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

    <!-- 0121：企业门户页「资质荣誉」区块。0120 先按分类名关键词在端上猜，属实现细节
         泄漏成产品行为（改名即失明、后台不可发现）；改为企业显式配置展示哪个分类，
         自动识别档保留为缺省，存量企业零回归。 -->
    <h4 class="section-title">企业门户页「资质荣誉」区块</h4>
    <el-form :model="form" label-width="110px" style="max-width: 640px">
      <el-form-item label="展示分类">
        <el-select v-model="form.portalHonorCategoryID" :disabled="saving" style="width: 100%">
          <el-option label="自动识别（分类名含「资质 / 荣誉」）" :value="0" />
          <el-option label="关闭（不展示资质荣誉区块）" :value="-1" />
          <el-option
            v-for="cat in honorCategories"
            :key="cat.id"
            :label="`指定分类：${cat.name}`"
            :value="cat.id"
          />
        </el-select>
        <div class="field-tip">
          企业门户页（扫企业码 / 从平台门户点进来）的实力摘要卡会展示该分类下的项目，最多 3 条，
          点击进项目详情；分类下没有项目时整块隐藏。选「自动识别」时按分类名含「资质」或
          「荣誉」匹配；想换名或用别的分类承载资质荣誉，就选「指定分类」。
        </div>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getCompanyInfo, listCategories, saveCompanyInfo } from '@/api/content'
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
  // 0121：企业门户页「资质荣誉」区块分类（0=自动识别 / -1=关闭 / >0=分类 ID）
  portalHonorCategoryID: 0,
})
// 已保存快照：任何一项门面字段与快照不一致即视为有未保存修改（父级切换栏据此提示）
const saved = reactive({
  mpOrgTagline: '',
  portalIndustry: '',
  portalTagline: '',
  portalAddress: '',
  portalHonorCategoryID: 0,
})

// 0121：可指定的业绩分类（来自 /api/admin/categories）。只列启用中的分类——
// 公开项目列表不会返回停用分类下的项目，选了也只会整块隐藏，不给管理员挖坑。
const honorCategories = ref<{ id: number; name: string }[]>([])

const canSave = computed(() => loadOk.value)
const dirty = computed(
  () =>
    loadOk.value &&
    (form.mpOrgTagline !== saved.mpOrgTagline ||
      form.portalIndustry !== saved.portalIndustry ||
      form.portalTagline !== saved.portalTagline ||
      form.portalAddress !== saved.portalAddress ||
      form.portalHonorCategoryID !== saved.portalHonorCategoryID)
)
// 预览卡 LOGO 位：与小程序无 LOGO 占位一致，取企业名首字
const logoMark = computed(() => (form.shortName || form.fullName || '企').slice(0, 1))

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
    // 老后端 / 兜底对象没有这三项时回落空串，受控输入框不出现 undefined
    form.portalIndustry = d?.portalIndustry || ''
    form.portalTagline = d?.portalTagline || ''
    form.portalAddress = d?.portalAddress || ''
    // 0121：老后端没有该列时回落 0（自动识别），与后端缺省一致
    form.portalHonorCategoryID = typeof d?.portalHonorCategoryID === 'number' ? d.portalHonorCategoryID : 0
    saved.mpOrgTagline = form.mpOrgTagline
    saved.portalIndustry = form.portalIndustry
    saved.portalTagline = form.portalTagline
    saved.portalAddress = form.portalAddress
    saved.portalHonorCategoryID = form.portalHonorCategoryID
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
      portalHonorCategoryID: form.portalHonorCategoryID,
    })
    saved.mpOrgTagline = form.mpOrgTagline
    saved.portalIndustry = form.portalIndustry
    saved.portalTagline = form.portalTagline
    saved.portalAddress = form.portalAddress
    saved.portalHonorCategoryID = form.portalHonorCategoryID
    ElMessage.success('已保存企业门面设置，访客下次进入小程序即可看到')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  load()
  // 0121：分类下拉数据源。拉取失败静默降级为只剩「自动识别 / 关闭」两档，
  // 不挡整页配置的加载与保存。
  listCategories()
    .then((rows: any[]) => {
      honorCategories.value = (rows || [])
        .filter((r) => r && r.id && r.enabled !== false)
        .map((r) => ({ id: Number(r.id), name: String(r.name || '') }))
    })
    .catch(() => {})
})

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
</style>
