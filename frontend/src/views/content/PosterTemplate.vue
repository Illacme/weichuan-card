<template>
  <el-card class="poster-template-card" :class="{ 'phone-mode': isPhone }">
    <!-- 内嵌在「小程序设置」页签里时，重新加载由父组件切换栏右侧的按钮统一提供；
         独立访问时才渲染自己的页签栏。 -->
    <div v-if="!props.embedded" class="page-bar">
      <h3>海报模板</h3>
      <div class="page-bar-actions">
        <span v-if="dirty" class="dirty-tag">有未保存的修改</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
      </div>
    </div>

    <!-- 拉取失败时表单停在内置默认值上，此时保存会把企业已配好的海报模板覆盖成默认版式，
         故首次加载未成功时禁用保存并说明原因（与「内容与展示」页同口径）。 -->
    <el-alert
      v-if="!loadOk && !loading"
      type="error"
      :closable="false"
      show-icon
      class="pt-load-fail"
      title="海报模板未加载成功，已禁用保存"
    >
      页面上现在显示的是内置默认版式，不是该企业的实际模板。此时保存会覆盖已有模板。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <p class="pt-intro">
      员工在小程序「生成海报」里默认套用这里的版式、配色、默认字体、默认标语、显示元素与尺寸。员工自己改版式 / 配色 / 元素后转为「自定义」，可在海报页一键「恢复跟随企业」；个人标语与字体可覆盖企业默认，拖动位置与当日日期样式始终由员工自己设置，不受本模板影响。
    </p>

    <!-- 行业包推荐海报（P0-1）：展示本企业行业包自带的海报默认值与朋友圈文案模板；
         开通 / 绑包 / 升级时已自动写入下方表单，这里允许再次一键套用（改完需点保存）。
         包已下线 / 未绑定行业包时不渲染。 -->
    <div v-if="packPoster" class="pt-pack">
      <div class="pt-pack-head">
        <span class="pt-pack-title">行业包推荐海报</span>
        <span v-if="packName" class="pt-pack-meta">{{ packName }}</span>
        <button type="button" class="pt-apply-btn" @click="applyPackPoster">套用行业包默认</button>
      </div>
      <div class="pt-pack-row">
        <span class="pt-pack-label">版式</span>
        <span>{{ packPoster.templateName }}</span>
        <span class="pt-pack-label pt-pack-gap">字体</span>
        <span>{{ packPoster.posterFontName }}</span>
        <span class="pt-pack-label pt-pack-gap">文字配色</span>
        <span>{{ packPoster.textColorName }}</span>
      </div>
      <div class="pt-pack-row">
        <span class="pt-pack-label">默认标语</span>
        <span>{{ packPoster.customText || '未设置' }}</span>
      </div>
      <div v-if="packPoster.copywriting.length" class="pt-pack-copy">
        <div class="pt-pack-row-title">
          朋友圈文案模板 <span class="pt-pack-hint">（复制后可替换姓名、公司、电话等占位符）</span>
        </div>
        <div v-for="(c, i) in packPoster.copywriting" :key="i" class="pt-copy-row">
          <span class="pt-copy-text">{{ c }}</span>
          <button type="button" class="pt-copy" @click="copyCopywriting(c)">复制</button>
        </div>
      </div>
    </div>

    <el-form label-width="120px" class="pt-form">
      <el-divider content-position="left">版式与配色</el-divider>
      <el-form-item label="版式模板">
        <el-radio-group v-model="layout.template" class="pt-radios">
          <el-radio v-for="t in TEMPLATES" :key="t.key" :value="t.key" :label="t.key">{{ t.name }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="文字配色">
        <el-radio-group v-model="layout.textColor" class="pt-radios">
          <el-radio v-for="c in TEXT_COLORS" :key="c.key" :value="c.key" :label="c.key">{{ c.name }}</el-radio>
        </el-radio-group>
        <div class="pt-tip">浅色 / 暖白字用于深色或图片背景，深色 / 墨蓝 / 墨绿字用于浅色或白底；「自动」按背景明暗在浅色与深色之间切换。员工在小程序文字页选了别的档位即退出跟随企业模板。</div>
      </el-form-item>
      <el-form-item label="文字字体">
        <el-radio-group v-model="layout.posterFont" class="pt-radios">
          <el-radio v-for="f in POSTER_FONTS" :key="f.key" :value="f.key" :label="f.key">{{ f.name }}</el-radio>
        </el-radio-group>
        <div class="pt-tip">与封面图名称字体同档；内容、日期与标语统一使用，作为企业默认字体，员工可在小程序「文字」页单独调整。手机未安装时自动回退到系统相近字体。</div>
      </el-form-item>
      <el-form-item label="默认标语">
        <el-input
          v-model="layout.customText"
          maxlength="30"
          show-word-limit
          placeholder="如「24 小时上门维修」，留空则不设默认标语"
        />
        <div class="pt-tip">员工未填个人标语时显示这里的内容；员工填了自己的标语就覆盖，清空后回到企业默认。</div>
      </el-form-item>

      <el-divider content-position="left">朋友圈文案</el-divider>
      <el-form-item label="文案模板">
        <div class="pt-copy-edit">
          <div v-if="!copywriting.length" class="pt-copy-empty">
            未配置企业文案，员工端将使用系统通用文案；也可以点上方「套用行业包默认」或手动添加。
          </div>
          <div v-for="(c, i) in copywriting" :key="i" class="pt-copy-item">
            <el-input
              v-model="copywriting[i]"
              maxlength="80"
              :placeholder="'如「我是{{company}}的{{name}}，欢迎联系：{{phone}}」'"
            />
            <button type="button" class="pt-copy-del" @click="removeCopywriting(i)">删除</button>
          </div>
          <el-button size="small" :disabled="copywriting.length >= MAX_COPYWRITING" @click="addCopywriting">添加一条</el-button>
          <div class="pt-tip">
            员工在小程序海报页点「朋友圈文案」可一键复制；<code v-pre>{{name}}</code> /
            <code v-pre>{{company}}</code> / <code v-pre>{{phone}}</code> 会自动替换为该员工的信息。最多 5 条，单条 80 字以内。
          </div>
        </div>
      </el-form-item>

      <el-divider content-position="left">显示元素</el-divider>
      <el-form-item v-for="t in TOGGLES" :key="t.key" :label="t.label">
        <el-switch v-model="(layout as any)[t.key]" />
        <span class="pt-tip">{{ t.tip }}</span>
      </el-form-item>

      <el-divider content-position="left">尺寸</el-divider>
      <el-form-item label="头像大小">
        <el-radio-group v-model="layout.avatarSize" class="pt-radios">
          <el-radio v-for="a in AVATAR_SIZES" :key="a.value" :value="a.value" :label="a.value">{{ a.name }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="小程序码大小">
        <el-radio-group v-model="layout.qrSize" class="pt-radios">
          <el-radio v-for="q in QR_SIZES" :key="q.value" :value="q.value" :label="q.value">{{ q.name }}</el-radio>
        </el-radio-group>
      </el-form-item>
    </el-form>

    <div class="pt-foot">
      <el-button
        :loading="resetting"
        :disabled="!loadOk || resetting || (!configured && !dirty)"
        @click="resetDefault"
      >恢复默认模板</el-button>
      <span class="pt-foot-tip">
        {{ configured
          ? '当前已保存企业海报模板：员工端默认跟随，员工仍可在海报页自定义后恢复跟随'
          : '当前未保存企业模板：员工端使用内置默认版式' }}
      </span>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  getPosterTemplate,
  savePosterTemplate,
  resetPosterTemplate,
  type PosterLayoutData,
} from '@/api/content'
import { getMyIndustryPack, type IndustryPackPoster } from '@/api/industryPacks'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：单选组改竖排、提示语另起一行，避免选项与说明挤在一起。
const { isPhone } = useBreakpoint()

const props = defineProps<{ embedded?: boolean }>()

// 版式 / 配色 / 元素 / 尺寸的取值必须与后端 handler/poster.go 的白名单一一对应，
// 否则保存回去会被归一成默认值（管理员选了「居中」却变回「经典」）。
const TEMPLATES = [
  { key: 'classic', name: '经典' },
  { key: 'center', name: '居中' },
  { key: 'minimal', name: '极简' },
  { key: 'card', name: '卡片' },
  { key: 'split', name: '分栏' },
  { key: 'left', name: '大字' },
  { key: 'stack', name: '清单' },
  { key: 'poster', name: '画报' },
  { key: 'grid', name: '双栏' },
  { key: 'banner', name: '横幅' },
  { key: 'badge', name: '环徽' },
  { key: 'overlay', name: '压卡' },
]
const TEXT_COLORS = [
  { key: 'auto', name: '自动（按背景）' },
  { key: 'light', name: '浅色字' },
  { key: 'warm', name: '暖白字' },
  { key: 'dark', name: '深色字' },
  { key: 'navy', name: '墨蓝字' },
  { key: 'forest', name: '墨绿字' },
]
// 与「外观风格」的封面图名称字体同一套十档，统一作用于海报的内容 / 日期 / 标语。
const POSTER_FONTS = [
  { key: 'default', name: '系统字体（默认）' },
  { key: 'serif', name: '宋体' },
  { key: 'sans', name: '黑体' },
  { key: 'yahei', name: '雅黑' },
  { key: 'kai', name: '楷体' },
  { key: 'fangsong', name: '仿宋' },
  { key: 'smiley', name: '得意黑' },
  { key: 'round', name: '圆体（寒蝉全圆体）' },
  { key: 'mashan', name: '马善政毛笔楷书' },
  { key: 'zhimang', name: '钟齐志莽行书' },
]
// 默认值与后端 DefaultPosterLayout 一致：座机 / 邮箱默认关（以前从不出现在海报上），
// 其余默认开（含小程序码——它是海报唯一的落地入口）。
const TOGGLES: { key: keyof PosterLayoutData; label: string; tip: string }[] = [
  { key: 'showAvatar', label: '头像', tip: '员工头像' },
  { key: 'showName', label: '姓名', tip: '关闭后职位升为标题行' },
  { key: 'showTitle', label: '职位', tip: '' },
  { key: 'showCompany', label: '公司', tip: '' },
  { key: 'showAddress', label: '地址', tip: '' },
  { key: 'showPhone', label: '手机', tip: '' },
  { key: 'showLandline', label: '座机', tip: '默认关闭，需要时打开' },
  { key: 'showEmail', label: '邮箱', tip: '默认关闭，需要时打开' },
  { key: 'showQr', label: '小程序码', tip: '海报唯一的扫码入口，建议保持开启' },
]
const AVATAR_SIZES = [
  { value: 56, name: '小' },
  { value: 72, name: '中' },
  { value: 88, name: '大' },
]
const QR_SIZES = [
  { value: 0, name: '自动' },
  { value: 76, name: '小' },
  { value: 104, name: '中' },
  { value: 140, name: '大' },
]

const DEFAULT_LAYOUT: PosterLayoutData = {
  template: 'classic',
  showAvatar: true,
  showName: true,
  showTitle: true,
  showCompany: true,
  showAddress: true,
  showPhone: true,
  showLandline: false,
  showEmail: false,
  showQr: true,
  textColor: 'auto',
  posterFont: 'default',
  customText: '',
  offsetX: 0,
  offsetY: 0,
  qrOffsetX: 0,
  qrOffsetY: 0,
  qrSize: 0,
  avatarSize: 72,
  dailyDateStyle: 'quiet',
}

const layout = reactive<PosterLayoutData>({ ...DEFAULT_LAYOUT })
// 朋友圈文案模板（0109）：企业物料，留空则员工端回落系统通用文案。
// 与版式分列保存，但仍随海报模板页一起编辑 / 保存 / 恢复默认。
const MAX_COPYWRITING = 5
const copywriting = ref<string[]>([])
// 行业包推荐海报：只读展示，套用仅填入表单（仍需保存才落库）；包已下线时为 null。
const packPoster = ref<IndustryPackPoster | null>(null)
const packName = ref('')
const loading = ref(false)
const saving = ref(false)
const resetting = ref(false)
const loadOk = ref(false)
const configured = ref(false)
const savedSnapshot = ref('')

function applyLayout(p: Partial<PosterLayoutData> | null | undefined) {
  const src = p || {}
  layout.template = typeof src.template === 'string' ? src.template : DEFAULT_LAYOUT.template
  layout.textColor = typeof src.textColor === 'string' ? src.textColor : DEFAULT_LAYOUT.textColor
  layout.posterFont = typeof src.posterFont === 'string' ? src.posterFont : DEFAULT_LAYOUT.posterFont
  layout.customText = typeof src.customText === 'string' ? src.customText : ''
  layout.offsetX = Number(src.offsetX ?? 0)
  layout.offsetY = Number(src.offsetY ?? 0)
  layout.qrOffsetX = Number(src.qrOffsetX ?? 0)
  layout.qrOffsetY = Number(src.qrOffsetY ?? 0)
  layout.qrSize = Number(src.qrSize ?? 0)
  layout.avatarSize = Number(src.avatarSize ?? 72)
  layout.dailyDateStyle = typeof src.dailyDateStyle === 'string' ? src.dailyDateStyle : 'quiet'
  for (const t of TOGGLES) {
    const k = t.key
    if (typeof (DEFAULT_LAYOUT as any)[k] === 'boolean') {
      ;(layout as any)[k] = typeof (src as any)[k] === 'boolean' ? (src as any)[k] : (DEFAULT_LAYOUT as any)[k]
    }
  }
}

function applyCopywriting(items: any) {
  copywriting.value = Array.isArray(items)
    ? items.filter((s: any) => typeof s === 'string').slice(0, MAX_COPYWRITING)
    : []
}
function addCopywriting() {
  if (copywriting.value.length >= MAX_COPYWRITING) return
  copywriting.value.push('')
}
function removeCopywriting(i: number) {
  copywriting.value.splice(i, 1)
}

// 只提交企业模板维度：默认标语作为员工未填时的兜底，随模板保存；
// 个人项（位移 / 标语样式 / 员工字体 / dailyDateStyle）不随模板保存，
// 后端也会把它们清回默认（员工自己的那几项从员工设置行读）。
function payload(): Partial<PosterLayoutData> {
  return {
    template: layout.template,
    textColor: layout.textColor,
    posterFont: layout.posterFont,
    customText: layout.customText,
    showAvatar: layout.showAvatar,
    showName: layout.showName,
    showTitle: layout.showTitle,
    showCompany: layout.showCompany,
    showAddress: layout.showAddress,
    showPhone: layout.showPhone,
    showLandline: layout.showLandline,
    showEmail: layout.showEmail,
    showQr: layout.showQr,
    avatarSize: layout.avatarSize,
    qrSize: layout.qrSize,
  }
}
function formSnapshot(): string {
  return JSON.stringify({ layout: payload(), copywriting: copywriting.value.map((s) => s.trim()) })
}
const dirty = computed(() => loadOk.value && formSnapshot() !== savedSnapshot.value)
const canSave = computed(() => loadOk.value && !loading.value)

async function loadPackPoster() {
  try {
    const res: any = await getMyIndustryPack()
    const pack = res?.data?.pack
    packName.value = pack?.name || ''
    packPoster.value = pack?.poster || null
  } catch {
    // 行业包只读展示失败不影响海报模板本身：静默隐藏推荐块，保存链路不受影响。
    packName.value = ''
    packPoster.value = null
  }
}

// 把行业包推荐的四项企业级默认值填进表单；不直接保存，管理员可先调整再点保存。
function applyPackPoster() {
  const p = packPoster.value
  if (!p) return
  layout.template = p.template
  layout.textColor = p.textColor
  layout.posterFont = p.posterFont
  layout.customText = p.customText
  if (Array.isArray(p.copywriting) && p.copywriting.length) applyCopywriting(p.copywriting)
  ElMessage.success('已填入行业包默认海报与朋友圈文案，确认后请点保存')
}

async function copyCopywriting(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    ElMessage.success('文案已复制')
  } catch {
    ElMessage.warning('复制失败，请手动选中文案复制')
  }
}

async function load() {
  loading.value = true
  try {
    const d = await getPosterTemplate()
    applyLayout(d?.layout)
    applyCopywriting(d?.copywriting)
    configured.value = d?.configured === true
    savedSnapshot.value = formSnapshot()
    loadOk.value = true
  } catch {
    // 拉取失败保持 loadOk=false：保存被禁用，避免把默认值写回去覆盖已有模板
  } finally {
    loading.value = false
  }
  void loadPackPoster()
}

async function save() {
  if (!loadOk.value) {
    ElMessage.warning('海报模板未加载成功，已阻止保存以免覆盖已有模板，请先重新加载')
    return
  }
  saving.value = true
  try {
    const cleanCopy = copywriting.value.map((s) => s.trim()).filter((s) => !!s)
    const d = await savePosterTemplate(payload(), cleanCopy)
    applyLayout(d?.layout)
    applyCopywriting(d && Array.isArray(d.copywriting) ? d.copywriting : cleanCopy)
    configured.value = true
    savedSnapshot.value = formSnapshot()
    ElMessage.success('已保存企业海报模板，员工下次打开海报页即可看到')
  } catch {
    // 统一请求拦截器已弹出后端 msg；这里再弹通用文案会盖掉具体原因并造成双红条
  } finally {
    saving.value = false
  }
}

async function resetDefault() {
  if (!loadOk.value || resetting.value) return
  try {
    await ElMessageBox.confirm(
      '确定把企业海报模板恢复为内置默认版式吗？保存后员工端跟随者将按默认版式显示（员工个人标语与位置不受影响）。',
      '提示',
      { type: 'warning', confirmButtonText: '恢复默认', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resetting.value = true
  try {
    const d = await resetPosterTemplate()
    applyLayout(d?.layout)
    applyCopywriting(d && Array.isArray(d.copywriting) ? d.copywriting : [])
    configured.value = d?.configured === true
    savedSnapshot.value = formSnapshot()
    ElMessage.success('已恢复默认海报模板')
  } catch {
    // 同 save：拦截器已提示后端原因，页面只复位动作锁
  } finally {
    resetting.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({ load, save, loading, saving, loadOk, canSave, dirty, configured })
</script>

<style scoped>
.poster-template-card {
  overflow: visible;
}
.poster-template-card :deep(.el-card__body) {
  overflow: visible;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0;
}
.page-bar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dirty-tag {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 10px;
  background: #fdf6ec;
  border: 1px solid #f3d19e;
  color: #b88230;
  font-size: 12px;
  line-height: 1.6;
}
.pt-load-fail {
  margin-bottom: 12px;
}
.pt-intro {
  margin: 0 0 12px;
  font-size: 13px;
  color: #606266;
  line-height: 1.7;
  max-width: 760px;
}
.pt-pack {
  max-width: 760px;
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-light, #ebeef5);
  border-radius: 6px;
  background: var(--el-fill-color-lighter, #fafafa);
}
.pt-pack-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.pt-pack-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.pt-pack-meta {
  font-size: 12px;
  color: #909399;
}
.pt-apply-btn {
  margin-left: auto;
  padding: 4px 10px;
  border: 1px solid var(--el-color-primary, #409eff);
  border-radius: 4px;
  background: #fff;
  color: var(--el-color-primary, #409eff);
  font-size: 12px;
  cursor: pointer;
}
.pt-apply-btn:hover {
  background: var(--el-color-primary-light-9, #ecf5ff);
}
.pt-pack-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  line-height: 1.7;
  color: #303133;
}
.pt-pack-label {
  color: #909399;
  margin-right: 4px;
}
.pt-pack-gap {
  margin-left: 12px;
}
.pt-pack-copy {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--el-border-color, #dcdfe6);
}
.pt-pack-row-title {
  font-size: 13px;
  color: #606266;
  margin-bottom: 4px;
}
.pt-pack-hint {
  font-size: 12px;
  color: #909399;
}
.pt-copy-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 3px 0;
  font-size: 13px;
  line-height: 1.6;
  color: #303133;
}
.pt-copy-text {
  flex: 1;
  word-break: break-all;
}
.pt-copy {
  flex: none;
  padding: 1px 8px;
  border: 1px solid #dcdfe6;
  border-radius: 3px;
  background: #fff;
  color: #606266;
  font-size: 12px;
  cursor: pointer;
}
.pt-copy:hover {
  border-color: var(--el-color-primary, #409eff);
  color: var(--el-color-primary, #409eff);
}
.pt-form {
  max-width: 720px;
}
.pt-radios {
  display: flex;
  flex-wrap: wrap;
  row-gap: 6px;
}
.pt-tip {
  margin-left: 10px;
  font-size: 12px;
  color: #909399;
}
.pt-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  max-width: 720px;
}
.pt-foot-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.phone-mode .pt-radios {
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}
.phone-mode .pt-tip {
  display: block;
  margin: 6px 0 0;
  line-height: 1.5;
}

.pt-copy-edit {
  width: 100%;
  max-width: 640px;
}
.pt-copy-empty {
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px dashed var(--el-border-color, #dcdfe6);
  border-radius: 6px;
  color: #909399;
  font-size: 13px;
  line-height: 1.6;
}
.pt-copy-item {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.pt-copy-item .el-input {
  flex: 1;
}
.pt-copy-del {
  flex-shrink: 0;
  border: 1px solid var(--el-border-color, #dcdfe6);
  background: #fff;
  color: #606266;
  border-radius: 4px;
  padding: 6px 10px;
  font-size: 13px;
  cursor: pointer;
}
.pt-copy-del:hover {
  color: #f56c6c;
  border-color: #fbc4c4;
  background: #fef0f0;
}
</style>
