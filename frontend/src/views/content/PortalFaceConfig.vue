<template>
  <div class="portal-face-config">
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
            <span class="show-label">联系电话与企业地址</span>
            <el-switch v-model="form.portalShowContact" active-text="显示" inactive-text="隐藏" />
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
        </div>
        <div class="bg-hint">
          五项默认全部显示；隐藏只影响门户页上的呈现，已录入的资料不会删除，员工名片页也照常展示。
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
          决定企业门户页上「企业视频与简介」「资质荣誉」「精选案例」「业务服务」「员工名片墙」这五块的上下顺序；精选案例与业务服务各自独立，可分别排序与显示。企业身份信息始终在首屏，底部留资卡片始终在页尾，不参与排序。隐藏的板块不占位，重新显示时回到原来的位置。员工名片墙的显示开关在下方「访客留资」区。
        </div>
      </el-form-item>
    </el-form>

    <div class="preview-box">
      <div class="preview-label">企业门户页首屏效果示意</div>
      <div class="face-preview">
        <div v-if="form.portalHero" class="face-banner">
          <img class="face-hero" :src="form.portalHero" alt="门户页头图预览" />
          <div class="face-mask" :style="{ background: maskColor }"></div>
        </div>
        <div class="face-body">
          <div class="face-name">{{ companyName }}</div>
          <div v-if="form.portalHeadline.trim()" class="face-headline">{{ form.portalHeadline.trim() }}</div>
          <div class="face-tags">
            <span
              v-for="key in form.portalOrder"
              :key="key"
              class="face-tag"
              :class="{ 'is-hidden': !previewVisible[key] }"
            >{{ PORTAL_BLOCK_LABELS[key] }}<em v-if="!previewVisible[key]">已隐藏</em></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getHomeLayout, saveHomeLayout } from '@/api/content'
import {
  DEFAULT_PORTAL_ORDER,
  PORTAL_BLOCK_LABELS,
  normalizePortalOrder,
  samePortalOrder,
  type PortalBlockKey,
} from '@/utils/portalBlocks'
import UploadField from '@/components/UploadField.vue'

type PresetKey = 'default' | 'projects-first' | 'staff-first' | 'custom'

const ORDER_PRESETS: { key: Exclude<PresetKey, 'custom'>; label: string; order: PortalBlockKey[] }[] = [
  { key: 'default', label: '默认顺序', order: [...DEFAULT_PORTAL_ORDER] },
  { key: 'projects-first', label: '案例优先', order: ['projects', 'honors', 'intro', 'services', 'staff'] },
  { key: 'staff-first', label: '团队优先', order: ['staff', 'projects', 'services', 'honors', 'intro'] },
]

// 企业门户页专属门面与中间五块顺序：与「访客留资」各自独立保存，
// 仅提交本组件持有的九项（后端指针语义），不冲掉其它页签的任何配置。
// 精选案例与业务服务各自独立显隐，兼容列 portalShowShowcase 由后端按两者相与维护。
const props = defineProps<{ companyName?: string }>()

const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)

const form = reactive({
  portalHero: '',
  portalHeroMask: 40,
  portalHeadline: '',
  portalShowContact: true,
  portalShowIntro: true,
  portalShowHonors: true,
  portalShowProjects: true,
  portalShowServices: true,
  portalOrder: [...DEFAULT_PORTAL_ORDER] as PortalBlockKey[],
})
const savedSnapshot = ref('')

function snapshot(): string {
  return JSON.stringify({
    portalHero: form.portalHero,
    portalHeroMask: form.portalHeroMask,
    portalHeadline: form.portalHeadline,
    portalShowContact: form.portalShowContact,
    portalShowIntro: form.portalShowIntro,
    portalShowHonors: form.portalShowHonors,
    portalShowProjects: form.portalShowProjects,
    portalShowServices: form.portalShowServices,
    portalOrder: form.portalOrder,
  })
}
const dirty = computed(() => loadOk.value && snapshot() !== savedSnapshot.value)
const canSave = computed(() => loadOk.value && !loading.value)
const companyName = computed(() => props.companyName || '企业名称')
const maskColor = computed(() => `rgba(0, 0, 0, ${(form.portalHeroMask / 100).toFixed(2)})`)
const activePreset = computed<PresetKey>(() => {
  const hit = ORDER_PRESETS.find((p) => samePortalOrder(p.order, form.portalOrder))
  return hit ? hit.key : 'custom'
})
// 员工名片墙的显示开关在「访客留资」组件里，本预览不代它标「已隐藏」
const previewVisible = computed<Record<PortalBlockKey, boolean>>(() => ({
  intro: form.portalShowIntro,
  honors: form.portalShowHonors,
  projects: form.portalShowProjects,
  services: form.portalShowServices,
  staff: true,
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
    form.portalShowContact = layout?.portalShowContact !== false
    form.portalShowIntro = layout?.portalShowIntro !== false
    form.portalShowHonors = layout?.portalShowHonors !== false
    form.portalShowProjects = layout?.portalShowProjects !== false
    form.portalShowServices = layout?.portalShowServices !== false
    form.portalOrder = normalizePortalOrder(layout?.portalOrder)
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
      portalShowContact: form.portalShowContact,
      portalShowIntro: form.portalShowIntro,
      portalShowHonors: form.portalShowHonors,
      portalShowProjects: form.portalShowProjects,
      portalShowServices: form.portalShowServices,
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
.face-preview {
  position: relative;
  overflow: hidden;
  border-radius: 10px;
  background: #fff;
  border: 1px solid #ebeef5;
}
.face-banner {
  position: relative;
  height: 96px;
  overflow: hidden;
  background: linear-gradient(135deg, #1d4b78, #2c6da8);
}
.face-hero,
.face-mask {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.face-hero {
  object-fit: cover;
}
.face-body {
  position: relative;
  padding: 16px 20px;
  color: #222;
}
.face-name {
  font-size: 18px;
  font-weight: 600;
}
.face-headline {
  margin-top: 6px;
  font-size: 13px;
  color: #7a8491;
}
.face-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.face-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f2f6fa;
  color: #5c6b7a;
  font-size: 11px;
}
.face-tag.is-hidden {
  opacity: 0.5;
  text-decoration: line-through;
}
.face-tag em {
  margin-left: 4px;
  font-style: normal;
  font-size: 10px;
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
