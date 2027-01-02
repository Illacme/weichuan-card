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
            <span class="show-label">精选案例与服务</span>
            <el-switch v-model="form.portalShowShowcase" active-text="显示" inactive-text="隐藏" />
          </div>
        </div>
        <div class="bg-hint">
          四项默认全部显示；隐藏只影响门户页上的呈现，已录入的资料不会删除，员工名片页也照常展示。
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
            <span v-if="form.portalShowContact" class="face-tag">联系电话与企业地址</span>
            <span v-if="form.portalShowIntro" class="face-tag">企业视频与简介</span>
            <span v-if="form.portalShowHonors" class="face-tag">资质荣誉</span>
            <span v-if="form.portalShowShowcase" class="face-tag">精选案例与服务</span>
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
import UploadField from '@/components/UploadField.vue'

// 企业门户页专属门面：与「企业门面」页签的门面副标题 / 平台门户企业卡片 /
// 访客留资各自独立保存，仅提交本组件持有的七项（后端指针语义），
// 不冲掉「内容与展示」「外观风格」「访客留资」的任何配置。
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
  portalShowShowcase: true,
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
    portalShowShowcase: form.portalShowShowcase,
  })
}
const dirty = computed(() => loadOk.value && snapshot() !== savedSnapshot.value)
const canSave = computed(() => loadOk.value && !loading.value)
const companyName = computed(() => props.companyName || '企业名称')
const maskColor = computed(() => `rgba(0, 0, 0, ${(form.portalHeroMask / 100).toFixed(2)})`)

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
    form.portalShowShowcase = layout?.portalShowShowcase !== false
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
      portalShowShowcase: form.portalShowShowcase,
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
</style>
