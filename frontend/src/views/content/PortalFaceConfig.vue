<template>
  <div class="portal-face-config">
    <!-- 手机端预览改全屏浮层：表单较长，不能让用户滚到页尾才能看效果。 -->
    <div v-if="isPhone" class="pv-phone-bar">
      <el-button type="primary" plain @click="previewOpen = !previewOpen">
        {{ previewOpen ? '收起预览' : '实时预览' }}
      </el-button>
    </div>

    <div class="face-workbench">
    <div class="face-form-col">
    <h4 class="section-title">企业门户页形象</h4>
    <p class="desc desc-tight">
      决定访客打开小程序企业门户页时看到的首屏门面，以及页面上展示哪些企业内容。
      全部留空或保持默认时与调整前完全一致；这里的所有设置只作用于企业门户页，不改变员工名片页。
    </p>
    <el-form :model="form" label-width="110px" style="max-width: 640px">
      <el-form-item label="门户页头图">
        <UploadField
          v-model="form.portalHero"
          library-type="background"
          :multiple="false"
          tip="建议横幅 750×360 以上，JPG/PNG，≤10MB"
        />
        <div class="bg-hint">
          留空则沿用默认顶部样式，不额外铺图；可从素材库「背景」分类直接选用。
        </div>
      </el-form-item>

      <el-form-item v-if="form.portalHero" label="头图遮罩">
        <el-slider v-model="form.portalHeroMask" :min="0" :max="80" :step="5" style="flex: 1; max-width: 360px" />
        <span class="mask-val">{{ form.portalHeroMask }}%</span>
        <div class="bg-hint">
          图片上叠一层深色蒙层，调节头图明暗使其与页面自然融合；0% 为原图，数值越大越暗。头图只加在身份卡上方，不会隐藏 LOGO、企业全称与一句话介绍。
        </div>
      </el-form-item>

      <el-form-item label="一句话介绍">
        <el-input
          v-model="form.portalHeadline"
          maxlength="40"
          show-word-limit
          clearable
          placeholder="如：专注车间除尘 20 年，服务 300+ 工厂"
        />
        <div class="bg-hint">
          显示在门户页企业名称下方，最多 40 字；留空不展示这一行。
        </div>
      </el-form-item>

      <el-form-item label="展示内容">
        <div class="show-switches">
          <div class="show-row">
            <span class="show-label">联系电话</span>
            <el-switch v-model="form.portalShowTel" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">企业地址</span>
            <el-switch v-model="form.portalShowAddress" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">企业视频与简介</span>
            <el-switch v-model="form.portalShowIntro" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">资质荣誉</span>
            <el-switch v-model="form.portalShowHonors" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">精选案例</span>
            <el-switch v-model="form.portalShowProjects" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">业务服务</span>
            <el-switch v-model="form.portalShowServices" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">精选案例分类胶囊</span>
            <el-switch v-model="form.portalShowProjectCategories" active-text="显示" inactive-text="隐藏" />
          </div>
          <div class="show-row">
            <span class="show-label">业绩分类导航</span>
            <el-switch v-model="form.portalShowCategories" active-text="显示" inactive-text="隐藏" />
          </div>
        </div>
        <div class="bg-hint">
          前六项默认全部显示，联系电话与企业地址各自独立；「精选案例分类胶囊」在精选案例卡内按分类筛选案例，「业绩分类导航」是可单独排序的独立板块，两项默认关闭、互不联动，可按客户需要任选其一或都开。隐藏只影响门户页上的呈现，已录入的资料不会删除，员工名片页也照常展示。
        </div>
      </el-form-item>

      <el-form-item label="板块标题">
        <div class="title-row" v-for="t in TITLE_FIELDS" :key="t.key">
          <span class="show-label">{{ t.label }}</span>
          <el-switch v-model="form[t.showKey]" active-text="显示" inactive-text="隐藏" />
          <el-input
            v-model="form[t.textKey]"
            maxlength="32"
            clearable
            :placeholder="`默认：${t.defaultName}`"
            :disabled="!form[t.showKey]"
            class="title-input"
          />
        </div>
        <div class="bg-hint">
          五块标题可改名或单独隐藏；留空使用默认名，隐藏只收标题、内容照常显示。企业身份信息与底部留资卡片标题固定不参与。
        </div>
      </el-form-item>

      <el-form-item label="板块顺序">
        <div class="order-presets">
          <button
            v-for="p in ORDER_PRESETS"
            :key="p.key"
            type="button"
            class="order-preset"
            :class="{ active: activePreset === p.key }"
            @click="applyPreset(p.order)"
          >{{ p.label }}</button>
          <button type="button" class="order-reset" @click="resetOrder">恢复默认</button>
        </div>
        <div class="order-list">
          <div v-for="(key, idx) in form.portalOrder" :key="key" class="order-row">
            <span class="order-index">{{ idx + 1 }}</span>
            <span class="order-label">{{ PORTAL_BLOCK_LABELS[key] }}</span>
            <button
              type="button"
              class="order-move"
              :disabled="idx === 0"
              @click="moveBlock(idx, -1)"
            >上移</button>
            <button
              type="button"
              class="order-move"
              :disabled="idx === form.portalOrder.length - 1"
              @click="moveBlock(idx, 1)"
            >下移</button>
          </div>
        </div>
        <div class="bg-hint">
          决定企业门户页上「企业视频与简介」「资质荣誉」「精选案例」「业务服务」「员工名片墙」「业绩分类导航」这六块的上下顺序；精选案例与业务服务各自独立，可分别排序与显示。企业身份信息始终在首屏，底部留资卡片始终在页尾，不参与排序。隐藏的板块不占位，重新显示时回到原来的位置。业绩分类导航默认关闭，开启后可拖到任意位置；员工名片墙的显示开关在下方「访客留资」区。
        </div>
      </el-form-item>
    </el-form>
    </div>

    <!-- 与「内容与展示」同款右侧吸顶预览栏：宽度 302px，桌面常驻右侧，
         窄屏堆叠到表单下方，手机端点「实时预览」全屏浮层。 -->
    <aside v-if="!isPhone || previewOpen" class="pv-pane" :class="{ 'pv-overlay': isPhone }">
      <div class="pv-head">
        <span class="pv-title">企业门户页实时预览</span>
        <el-button v-if="isPhone" link type="primary" size="small" @click="previewOpen = false">关闭预览</el-button>
      </div>
      <div class="pv-stage">
        <iframe
          class="pv-frame"
          :srcdoc="liveHtml"
          :style="pvFrameStyle"
          title="企业门户页实时预览"
          sandbox="allow-same-origin"
          @load="onPreviewFrameLoad"
        />
      </div>
      <span class="pv-badge">实时预览 · 非真机截图</span>
      <div class="pv-foot">
        <div class="pv-foot-line">与真机同序同显隐，随表单即时更新；点「保存本页」后才会生效。</div>
        <div class="pv-foot-note">含身份卡、电话与地址、五块可调序内容及底部留资卡片；图片与交互以真机为准。</div>
      </div>
    </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { getHomeLayout, saveHomeLayout } from '@/api/content'
import {
  DEFAULT_PORTAL_ORDER,
  PORTAL_BLOCK_LABELS,
  normalizePortalOrder,
  samePortalOrder,
  type PortalBlockKey,
} from '@/utils/portalBlocks'
import {
  buildPortalPreviewHtml,
  PORTAL_PREVIEW_DEFAULT_TITLES,
  type PortalPreviewCompany,
} from '@/utils/portalLivePreview'
import UploadField from '@/components/UploadField.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

const { isPhone } = useBreakpoint()
const previewOpen = ref(false)

type PresetKey = 'default' | 'projects-first' | 'staff-first' | 'custom'

const ORDER_PRESETS: { key: Exclude<PresetKey, 'custom'>; label: string; order: PortalBlockKey[] }[] = [
  { key: 'default', label: '默认顺序', order: [...DEFAULT_PORTAL_ORDER] },
  { key: 'projects-first', label: '案例优先', order: ['projects', 'categories', 'honors', 'intro', 'services', 'staff'] },
  { key: 'staff-first', label: '团队优先', order: ['staff', 'projects', 'services', 'categories', 'honors', 'intro'] },
]

type TitleField = {
  key: keyof typeof PORTAL_PREVIEW_DEFAULT_TITLES
  label: string
  defaultName: string
  showKey: 'portalShowHonorsTitle' | 'portalShowProjectsTitle' | 'portalShowServicesTitle' | 'portalShowStaffTitle' | 'portalShowCategoriesTitle'
  textKey: 'portalHonorsTitle' | 'portalProjectsTitle' | 'portalServicesTitle' | 'portalStaffTitle' | 'portalCategoriesTitle'
}
const TITLE_FIELDS: TitleField[] = [
  { key: 'honors', label: '资质荣誉', defaultName: PORTAL_PREVIEW_DEFAULT_TITLES.honors, showKey: 'portalShowHonorsTitle', textKey: 'portalHonorsTitle' },
  { key: 'projects', label: '精选案例', defaultName: PORTAL_PREVIEW_DEFAULT_TITLES.projects, showKey: 'portalShowProjectsTitle', textKey: 'portalProjectsTitle' },
  { key: 'services', label: '业务服务', defaultName: PORTAL_PREVIEW_DEFAULT_TITLES.services, showKey: 'portalShowServicesTitle', textKey: 'portalServicesTitle' },
  { key: 'staff', label: '员工名片墙', defaultName: PORTAL_PREVIEW_DEFAULT_TITLES.staff, showKey: 'portalShowStaffTitle', textKey: 'portalStaffTitle' },
  { key: 'categories', label: '业绩分类导航', defaultName: PORTAL_PREVIEW_DEFAULT_TITLES.categories, showKey: 'portalShowCategoriesTitle', textKey: 'portalCategoriesTitle' },
]

// 企业门户页专属门面与中间六块顺序 / 标题：与「访客留资」各自独立保存，
// 仅提交本组件持有的二十三项（后端指针语义），不冲掉其它页签的任何配置。
// 联系两开关与案例/服务两开关各自独立，兼容列由后端按相与维护。
const props = defineProps<{ company?: PortalPreviewCompany; companyName?: string }>()

const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)
// 只读的预览上下文（来自 home-layout 与企业信息），不进入本组件的保存 payload
const previewStyleId = ref('default')
const previewBrandColorId = ref<string | null>(null)
const previewShowTeamWall = ref(true)
const previewLeadVisible = ref(true)
const previewLeadTitle = ref('')
const previewLeadPromiseDays = ref(0)

const form = reactive({
  portalHero: '',
  portalHeroMask: 40,
  portalHeadline: '',
  portalShowTel: true,
  portalShowAddress: true,
  portalShowIntro: true,
  portalShowHonors: true,
  portalShowProjects: true,
  portalShowServices: true,
  portalShowHonorsTitle: true,
  portalHonorsTitle: '',
  portalShowProjectsTitle: true,
  portalProjectsTitle: '',
  portalShowServicesTitle: true,
  portalServicesTitle: '',
  portalShowStaffTitle: true,
  portalStaffTitle: '',
  portalShowProjectCategories: false,
  portalShowCategories: false,
  portalShowCategoriesTitle: true,
  portalCategoriesTitle: '',
  portalOrder: [...DEFAULT_PORTAL_ORDER] as PortalBlockKey[],
})
const savedSnapshot = ref('')

function snapshot(): string {
  return JSON.stringify({
    portalHero: form.portalHero,
    portalHeroMask: form.portalHeroMask,
    portalHeadline: form.portalHeadline,
    portalShowTel: form.portalShowTel,
    portalShowAddress: form.portalShowAddress,
    portalShowIntro: form.portalShowIntro,
    portalShowHonors: form.portalShowHonors,
    portalShowProjects: form.portalShowProjects,
    portalShowServices: form.portalShowServices,
    portalShowHonorsTitle: form.portalShowHonorsTitle,
    portalHonorsTitle: form.portalHonorsTitle,
    portalShowProjectsTitle: form.portalShowProjectsTitle,
    portalProjectsTitle: form.portalProjectsTitle,
    portalShowServicesTitle: form.portalShowServicesTitle,
    portalServicesTitle: form.portalServicesTitle,
    portalShowStaffTitle: form.portalShowStaffTitle,
    portalStaffTitle: form.portalStaffTitle,
    portalShowProjectCategories: form.portalShowProjectCategories,
    portalShowCategories: form.portalShowCategories,
    portalShowCategoriesTitle: form.portalShowCategoriesTitle,
    portalCategoriesTitle: form.portalCategoriesTitle,
    portalOrder: form.portalOrder,
  })
}
const dirty = computed(() => loadOk.value && snapshot() !== savedSnapshot.value)
const canSave = computed(() => loadOk.value && !loading.value)
const activePreset = computed<PresetKey>(() => {
  const hit = ORDER_PRESETS.find((p) => samePortalOrder(p.order, form.portalOrder))
  return hit ? hit.key : 'custom'
})

// ---- 375px 手机画布实时预览：与真机同序、同显隐、同字段口径 ----
const previewCompany = computed<PortalPreviewCompany>(() => ({
  fullName: props.company?.fullName || props.companyName || '企业名称',
  shortName: props.company?.shortName || '',
  logo: props.company?.logo || '',
  tel: props.company?.tel || '',
  address: props.company?.address || '',
  introText: props.company?.introText || '',
}))
const liveHtml = computed(() => buildPortalPreviewHtml({
  face: {
    hero: form.portalHero,
    heroMask: form.portalHeroMask,
    headline: form.portalHeadline,
    showTel: form.portalShowTel,
    showAddress: form.portalShowAddress,
    showIntro: form.portalShowIntro,
    showHonors: form.portalShowHonors,
    showProjects: form.portalShowProjects,
    showServices: form.portalShowServices,
    showProjectCategories: form.portalShowProjectCategories,
    showCategories: form.portalShowCategories,
    blocks: form.portalOrder,
    titles: TITLE_FIELDS.reduce((acc, t) => {
      acc[t.key] = { visible: form[t.showKey], text: form[t.textKey] }
      return acc
    }, {} as Record<keyof typeof PORTAL_PREVIEW_DEFAULT_TITLES, { visible: boolean; text: string }>),
  },
  company: previewCompany.value,
  styleId: previewStyleId.value,
  brandColorId: previewBrandColorId.value,
  showTeamWall: previewShowTeamWall.value,
  leadEntryVisible: previewLeadVisible.value,
  leadEntryTitle: previewLeadTitle.value,
  leadPromiseDays: previewLeadPromiseDays.value,
}))
const PV_ZOOM = 278 / 375
const pvMeasured = ref(0)
watch(liveHtml, () => { pvMeasured.value = 0 })
function onPreviewFrameLoad(e: Event): void {
  const frame = e.target as HTMLIFrameElement | null
  let doc: Document | null = null
  try { doc = frame?.contentDocument || null } catch { return }
  const blocks = Array.from(doc?.querySelectorAll('.cc-hero, .cc-profile, .cc-honors, .cc-projects, .cc-services, .cc-staff, .cc-categories, .cc-lead-entry') || [])
  const bottom = blocks.reduce((max, el) => Math.max(max, (el as HTMLElement).offsetTop + (el as HTMLElement).offsetHeight), 0)
  if (!bottom || !doc) return
  const height = Math.ceil(bottom + 28)
  doc.documentElement.style.height = `${height}px`
  doc.body.style.height = `${height}px`
  pvMeasured.value = height
}
const pvFrameStyle = computed(() => ({
  width: '375px',
  height: `${pvMeasured.value || 960}px`,
  zoom: String(PV_ZOOM),
}))

function applyPreset(order: PortalBlockKey[]) {
  form.portalOrder = [...order]
}
function resetOrder() {
  form.portalOrder = [...DEFAULT_PORTAL_ORDER]
}
function moveBlock(idx: number, delta: number) {
  const next = idx + delta
  if (next < 0 || next >= form.portalOrder.length) return
  const arr = [...form.portalOrder]
  const [moved] = arr.splice(idx, 1)
  arr.splice(next, 0, moved)
  form.portalOrder = arr
}

async function load() {
  loading.value = true
  try {
    const layout = await getHomeLayout()
    form.portalHero = layout?.portalHero || ''
    const mask = Number(layout?.portalHeroMask)
    form.portalHeroMask = Number.isFinite(mask) ? Math.min(80, Math.max(0, mask)) : 40
    form.portalHeadline = layout?.portalHeadline || ''
    const contactCompat = layout?.portalShowContact !== false
    form.portalShowTel = layout?.portalShowTel !== undefined ? layout.portalShowTel !== false : contactCompat
    form.portalShowAddress = layout?.portalShowAddress !== undefined ? layout.portalShowAddress !== false : contactCompat
    form.portalShowIntro = layout?.portalShowIntro !== false
    form.portalShowHonors = layout?.portalShowHonors !== false
    form.portalShowProjects = layout?.portalShowProjects !== false
    form.portalShowServices = layout?.portalShowServices !== false
    form.portalShowHonorsTitle = layout?.portalShowHonorsTitle !== false
    form.portalHonorsTitle = layout?.portalHonorsTitle || ''
    form.portalShowProjectsTitle = layout?.portalShowProjectsTitle !== false
    form.portalProjectsTitle = layout?.portalProjectsTitle || ''
    form.portalShowServicesTitle = layout?.portalShowServicesTitle !== false
    form.portalServicesTitle = layout?.portalServicesTitle || ''
    form.portalShowStaffTitle = layout?.portalShowStaffTitle !== false
    form.portalStaffTitle = layout?.portalStaffTitle || ''
    form.portalShowProjectCategories = layout?.portalShowProjectCategories === true
    form.portalShowCategories = layout?.portalShowCategories === true
    form.portalShowCategoriesTitle = layout?.portalShowCategoriesTitle !== false
    form.portalCategoriesTitle = layout?.portalCategoriesTitle || ''
    form.portalOrder = normalizePortalOrder(layout?.portalOrder)
    // 只读的预览上下文：不进入保存 payload，只让预览与真机同色、同员工墙与留资卡片口径
    previewStyleId.value = layout?.styleId || 'default'
    previewBrandColorId.value = layout?.brandColorId ?? null
    previewShowTeamWall.value = layout?.showTeamWall !== false
    previewLeadVisible.value = layout?.showLeadEntry !== false
    previewLeadTitle.value = layout?.leadEntryTitle || ''
    previewLeadPromiseDays.value = Math.max(0, Math.min(30, Number(layout?.leadPromiseDays) || 0))
    savedSnapshot.value = snapshot()
    loadOk.value = true
  } catch {
    /* 拦截器已提示；loadOk 保持 false，防止未加载就保存覆盖已有配置 */
  } finally {
    loading.value = false
  }
}

async function save(silent = false) {
  if (!canSave.value) {
    ElMessage.warning('配置未加载成功，已阻止保存以免覆盖已有设置，请先重新加载')
    return
  }
  saving.value = true
  try {
    await saveHomeLayout({
      portalHero: form.portalHero,
      portalHeroMask: form.portalHeroMask,
      portalHeadline: form.portalHeadline,
      portalShowTel: form.portalShowTel,
      portalShowAddress: form.portalShowAddress,
      portalShowIntro: form.portalShowIntro,
      portalShowHonors: form.portalShowHonors,
      portalShowProjects: form.portalShowProjects,
      portalShowServices: form.portalShowServices,
      portalShowHonorsTitle: form.portalShowHonorsTitle,
      portalHonorsTitle: form.portalHonorsTitle,
      portalShowProjectsTitle: form.portalShowProjectsTitle,
      portalProjectsTitle: form.portalProjectsTitle,
      portalShowServicesTitle: form.portalShowServicesTitle,
      portalServicesTitle: form.portalServicesTitle,
      portalShowStaffTitle: form.portalShowStaffTitle,
      portalStaffTitle: form.portalStaffTitle,
      portalShowProjectCategories: form.portalShowProjectCategories,
      portalShowCategories: form.portalShowCategories,
      portalShowCategoriesTitle: form.portalShowCategoriesTitle,
      portalCategoriesTitle: form.portalCategoriesTitle,
      portalOrder: [...form.portalOrder],
    })
    savedSnapshot.value = snapshot()
    if (!silent) ElMessage.success('已保存企业门户页形象，访客下次进入小程序即可看到')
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
.section-title {
  margin: 20px 0 12px;
  padding-left: 8px;
  border-left: 3px solid var(--el-color-primary);
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  line-height: 1.4;
}
.desc-tight {
  margin: 0 0 14px;
  font-size: 12.5px;
  color: #909399;
  line-height: 1.6;
}
.bg-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.mask-val {
  margin-left: 10px;
  font-size: 13px;
  color: #606266;
  min-width: 42px;
}
.show-switches {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.show-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  max-width: 360px;
}
.show-label {
  font-size: 13px;
  color: #606266;
}
.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 460px;
  margin-bottom: 8px;
}
.title-row .show-label {
  width: 84px;
  flex: none;
}
.title-input {
  flex: 1;
  max-width: 220px;
}
/* 表单 + 实时预览两栏：与「内容与展示」同口径，预览贴右、滚动时吸顶；
   卡片外壳放开 overflow，否则 sticky 会被卡片裁掉。窄屏（<1180px）堆叠成一列。 */
.portal-face-config {
  overflow: visible;
}
.face-workbench {
  display: flex;
  align-items: flex-start;
  gap: 20px;
}
.face-form-col {
  flex: 1;
  min-width: 0;
}
.pv-pane {
  flex: none;
  width: 302px;
  position: sticky;
  top: calc(var(--tabs-bar-h, 45px) - 16px + 8px);
  max-height: calc(100vh - 150px);
  overflow-y: auto;
  z-index: 1;
  padding: 12px 12px 10px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.05);
}
.pv-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 8px;
}
.pv-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.pv-stage {
  position: relative;
  width: 278px;
  max-height: 560px;
  overflow: auto;
  border: 1px solid #ebeef5;
  border-radius: 12px;
  background: #f5f7fa;
}
.pv-frame {
  display: block;
  border: 0;
  /* width / height / zoom 由 inline style 按 375px 画布 + 实测高度给出 */
  transform-origin: top left;
}
.pv-badge {
  display: block;
  margin-top: 6px;
  font-size: 11px;
  color: #b1b3b8;
  text-align: center;
}
.pv-foot {
  margin-top: 6px;
}
.pv-foot-line {
  font-size: 12px;
  color: #606266;
  line-height: 1.6;
}
.pv-foot-note {
  margin-top: 2px;
  font-size: 11px;
  color: #909399;
  line-height: 1.6;
}
@media (max-width: 1179px) {
  .face-workbench {
    flex-direction: column;
  }
  .pv-pane {
    position: static;
    width: 100%;
    max-width: 302px;
    max-height: none;
    overflow: visible;
  }
}
/* 手机端预览浮层：表单较长，预览落到页尾等于看不见；点「实时预览」全屏打开。 */
.pv-phone-bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.pv-pane.pv-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  width: 100%;
  max-width: none;
  height: 100vh;
  max-height: none;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  overflow-y: auto;
}
.pv-overlay .pv-head .el-button {
  margin-left: auto;
}
.pv-overlay .pv-stage {
  max-width: 100%;
  overflow-x: auto;
}
.order-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.order-preset,
.order-reset,
.order-move {
  padding: 4px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: #fff;
  color: var(--el-text-color-regular);
  font-size: 12px;
  cursor: pointer;
}
.order-preset.active {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.order-reset {
  margin-left: auto;
}
.order-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 420px;
}
.order-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: #fafbfc;
}
.order-index {
  width: 18px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.order-label {
  flex: 1;
  font-size: 13px;
  color: var(--el-text-color-primary);
}
.order-move:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
