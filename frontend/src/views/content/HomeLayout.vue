<template>
    <el-card class="home-layout-card" :class="{ 'phone-mode': isPhone }">
    <!-- 内嵌在「小程序设置」页签里时，重新加载由父组件切换栏右侧的按钮统一提供，
         本页不再重复渲染自己的页签栏。独立访问时才需要它。 -->
    <div v-if="!props.embedded" class="page-bar">
      <h3>内容与展示</h3>
      <div class="page-bar-actions">
        <!-- 不用 el-tag：页面里 .el-tag 已被「当前顺序」占用，测试按 .el-tag 取顺序标签 -->
        <span v-if="dirty" class="dirty-tag">有未保存的修改</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
      </div>
    </div>
    <!-- 手机端预览改全屏浮层：表单很长，不能让用户滚到页尾才能看效果。 -->
    <div v-if="isPhone" class="pv-phone-bar">
      <el-button type="primary" plain @click="previewOpen = !previewOpen">
        {{ previewOpen ? '收起预览' : '实时预览' }}
      </el-button>
    </div>

    <!-- 拉取失败时表单停在各字段的初始默认值上，而本页「保存」是全量提交（所见即所存）。
         若此时照常提交，会把该企业已配好的板块顺序、LOGO 档位、封面名称样式
         一次性覆盖成默认值——没人报错，客户只看到自己配好的东西全回了出厂态，
         属于最难排查的静默数据丢失。故首次加载未成功时直接禁用保存并在此说明原因。 -->
    <el-alert
      v-if="!loadOk && !loading"
      type="error"
      :closable="false"
      show-icon
      class="load-fail-alert"
      title="配置未加载成功，已禁用保存"
    >
      页面上现在显示的是系统默认值，不是该企业的实际配置。此时保存会把已有设置覆盖成默认值。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <!-- 表单 + 右侧实时预览（与「外观风格」页同一套预览骨架：375px 手机画布 iframe，
         表单改一项预览跟着变，保存前就能看到效果）。窄屏时预览落到表单下方。 -->
    <div class="layout-workbench">
    <div class="layout-form-col">
    <!-- 表单宽度与「访客先看到谁」对齐（720）：560 时「从素材库选择」按钮的文字会被
         挤成两行，撑满卡片后这个窄表单也显得孤零零 -->
    <el-form label-width="120px" style="max-width: 720px">
      <!-- 信息架构收口（第二百三十五轮）：按「先排板块 → 再定名片与简介 → 最后细节」收成三个可折叠组。
           名片 LOGO 与封面图名称是视觉属性，已移到「外观风格」页签统一维护；
           整页背景与名片卡背景亦在外观风格页，本页只管「放什么、显示哪些、怎么排」。
           本页保存仍是所见即所存的全量提交，加载失败即禁用保存（见 loadOk）。 -->
      <details class="cfg-group" open>
        <summary class="cfg-summary">板块与顺序<span class="cfg-sub">板块显示 · 板块标题 · 板块顺序</span></summary>
        <div class="cfg-body">
      <el-divider content-position="left">板块显示</el-divider>

      <p class="desc desc-tight">整块显示或隐藏首页的三个板块（不是只隐藏标题），以及名片卡下方的海报入口卡片。</p>

      <el-form-item label="公司简介">
        <el-switch v-model="showProfileBlock" active-text="显示" inactive-text="整块不显示" />
        <div class="bg-hint">封面图 + 视频 + 简介整块。</div>
      </el-form-item>

      <el-form-item label="业务服务">
        <el-switch v-model="showServiceBlock" active-text="显示" inactive-text="整块不显示" />
        <div class="bg-hint">服务卡片整块。</div>
      </el-form-item>

      <el-form-item label="更多案例入口">
        <el-switch v-model="showMoreCases" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">业绩板块标题右侧的「更多案例」入口。</div>
      </el-form-item>

      <!-- 0108：名片首页「生成名片海报」卡片。与员工「我的」页入口权限（showPosterEntry）不同，
           这里管的是访客在名片首页是否看到这张带小程序码的海报卡片。 -->
      <el-form-item label="生成名片海报">
        <el-switch v-model="showPosterCard" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">名片卡下方的「生成名片海报」卡片；关掉后员工「我的」页的「生成海报」入口不受影响。</div>
      </el-form-item>

      <el-divider content-position="left">板块标题</el-divider>

      <p class="desc desc-tight">三个板块的标题可改名或隐藏；留空恢复默认名，隐藏只收标题、内容照常显示。</p>

      <el-form-item label="标题预设">
        <div class="preset-bar">
          <button
            v-for="p in TITLE_PRESETS"
            :key="p.id"
            type="button"
            class="preset-chip"
            :class="{ 'preset-chip--on': activeTitlePreset === p.id }"
            :title="p.hint"
            @click="applyTitlePreset(p)"
          >{{ p.label }}</button>
          <span
            class="preset-chip preset-chip--custom"
            :class="{ 'preset-chip--on': !activeTitlePreset }"
            title="当前是自定义组合，下面三个开关照常可调"
          >自定义</span>
        </div>
        <div class="bg-hint">只切换下面三个显示 / 隐藏开关，不改名称。</div>
      </el-form-item>

      <el-form-item label="公司简介标题">
        <el-switch v-model="showIntroTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="introTitle" maxlength="32" placeholder="默认：公司简介"
          clearable style="margin-top:8px" />
      </el-form-item>

      <el-form-item label="经典业绩标题">
        <el-switch v-model="showAchievementTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="achievementTitle" maxlength="32" placeholder="默认：经典业绩"
          clearable style="margin-top:8px" />
      </el-form-item>

      <el-form-item label="业务服务标题">
        <el-switch v-model="showServiceTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="serviceTitle" maxlength="32" placeholder="默认：业务服务"
          clearable style="margin-top:8px" />
      </el-form-item>

      <el-divider content-position="left">板块顺序</el-divider>

      <p class="desc desc-tight">
        只有「经典业绩」与「业务服务」可换先后；精选案例随业绩走，名片卡 / 公司简介 / 底部操作栏位置固定。
      </p>

      <el-form-item label="谁在前">
        <el-radio-group v-model="firstBlock">
          <el-radio value="achievement">业绩在前，服务在后</el-radio>
          <el-radio value="service">服务在前，业绩在后</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="当前顺序">
        <el-tag v-for="b in order" :key="b" class="order-tag">{{ blockLabel(b) }}</el-tag>
      </el-form-item>

      <!-- 业绩分类数量 / 精选案例数量与循环效果：都是首页「经典业绩」板块的呈现偏好，
           紧挨板块顺序放，管理员一次就能配齐「谁在前、各显多少、怎么动」。 -->
        </div>
      </details>
      <details class="cfg-group">
        <summary class="cfg-summary">名片与简介<span class="cfg-sub">名片卡显示内容 · 公司简介展示</span></summary>
        <div class="cfg-body">
      <el-divider content-position="left">名片卡显示内容</el-divider>

      <p class="desc desc-tight">点选名片卡上要显示的内容，关闭即整行移除。</p>

      <!-- 六项显隐做成一行胶囊（原外观风格页第 6 步的 chips 形态，2026-12-28 搬回唯一编辑入口）：
           六个开关各自独立，胶囊只是省掉六行 el-form-item + 六段说明的空间；单项差异放进 title 悬停提示。 -->
      <div class="field-chips" role="group" aria-label="名片卡显示内容">
        <button
          v-for="c in CARD_FIELD_CHIPS"
          :key="c.key"
          type="button"
          class="field-chip"
          :class="{ on: showFields[c.key] }"
          :aria-pressed="showFields[c.key]"
          :title="c.tip"
          @click="toggleField(c.key)"
        >{{ c.label }}</button>
      </div>
      <div class="bg-hint field-chips-hint">蓝色 = 显示，灰色 = 隐藏；悬停可看每项说明。</div>

      <el-divider content-position="left">公司简介展示</el-divider>

      <p class="desc desc-tight">首页视频下方公司名称与简介的字号，可分别关闭。</p>

      <el-form-item label="公司名称">
        <el-radio-group v-model="companyNameScale">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中</el-radio>
          <el-radio value="small">小</el-radio>
          <el-radio value="hidden">关闭（不显示公司名）</el-radio>
        </el-radio-group>
        <div class="bg-hint">不影响顶栏简称与后台名称。</div>
      </el-form-item>

      <el-form-item label="简介文字">
        <el-radio-group v-model="introFontScale">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中</el-radio>
          <el-radio value="small">小</el-radio>
          <el-radio value="hidden">关闭（不显示简介）</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="简介显示行数">
        <!-- 用数字档而不是 3/5/8 单选：库里这一列是 0~8 的任意值，
             单选组遇到 6 这类「不在这几档里」的存量值会一个都不选中，
             客户看到的就是「配置丢了」——和 LOGO 那两档当初踩的是同一个坑。 -->
        <el-input-number v-model="introClamp" :min="0" :max="8" :step="1" controls-position="right" />
        <div class="bg-hint">0 = 不限制；超出时折叠并显示「展开全文」。简介文字关闭时本项不生效。</div>
      </el-form-item>

        </div>
      </details>
      <details class="cfg-group">
        <summary class="cfg-summary">业绩与细节<span class="cfg-sub">业绩与案例展示 · 分页指示条 · 详情页时间显示 · 小程序码</span></summary>
        <div class="cfg-body">
      <el-divider content-position="left">业绩与案例展示</el-divider>

      <p class="desc desc-tight">控制「经典业绩」板块的分类墙、精选案例数量与呈现效果。</p>

      <el-form-item label="业绩分类数量">
        <el-input-number v-model="categoryLimit" :min="0" :max="20" :step="1" controls-position="right" />
        <div class="bg-hint">0 = 不显示分类墙；最多 20 个。</div>
      </el-form-item>

      <el-form-item label="精选案例数量">
        <el-input-number v-model="featuredCount" :min="0" :max="3" :step="1" controls-position="right" />
        <div class="bg-hint">0 = 不显示；1~3 = 每页并排张数。</div>
      </el-form-item>

      <el-form-item label="循环呈现效果">
        <el-radio-group v-model="featuredEffect">
          <el-radio value="static">静态平铺</el-radio>
          <el-radio value="fade">淡入淡出</el-radio>
          <el-radio value="scroll">横向滚动</el-radio>
          <el-radio value="flip">立体翻转</el-radio>
        </el-radio-group>
        <div class="bg-hint">仅一张时始终静态显示。</div>
      </el-form-item>

      <!-- 0093：手势滑动开关，控制访客能否在多页轮播上直接左右滑着翻页。
           是纯交互开关，不改版式也不改自动轮播节奏，企业可按客群自行关闭。 -->
      <el-form-item label="手势滑动翻页">
        <el-switch v-model="featuredSwipeEnabled" active-text="允许滑动" inactive-text="仅自动轮播" />
        <div class="bg-hint">多页轮播时可左右滑动翻页。</div>
      </el-form-item>

      <el-form-item label="精选案例裁切比例">
        <el-radio-group v-model="featuredRatio">
          <el-radio value="none">原图比例</el-radio>
          <el-radio value="16:9">16:9</el-radio>
          <el-radio value="4:3">4:3</el-radio>
          <el-radio value="2:1">2:1</el-radio>
          <el-radio value="1:1">1:1</el-radio>
        </el-radio-group>
        <div class="bg-hint">默认原图不裁切；选比例后按该比例居中裁切。</div>
      </el-form-item>

      <el-divider content-position="left">分页指示条</el-divider>

      <p class="desc desc-tight">精选案例多页轮播时显示的分页指示条样式。</p>

      <el-form-item label="指示条预设">
        <div class="preset-bar">
          <button
            v-for="p in FEAT_DOT_PRESETS"
            :key="p.id"
            type="button"
            class="preset-chip"
            :class="{ 'preset-chip--on': activeFeatDotPreset === p.id }"
            :title="p.hint"
            @click="applyFeatDotPreset(p)"
          >{{ p.label }}</button>
          <span
            class="preset-chip preset-chip--custom"
            :class="{ 'preset-chip--on': !activeFeatDotPreset }"
            title="当前是自定义组合，下面四档照常可调"
          >自定义</span>
        </div>
        <div class="bg-hint">点一下套用常用组合，仍可单独微调。</div>
      </el-form-item>

      <el-form-item label="指示条形态">
        <el-radio-group v-model="featDotStyle">
          <el-radio value="bar">长条（当前页拉长）</el-radio>
          <el-radio value="dot">圆点</el-radio>
          <el-radio value="number">数字</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="高亮颜色">
        <el-radio-group v-model="featDotColor">
          <el-radio value="theme">跟随主题主色</el-radio>
          <el-radio value="amber">琥珀金</el-radio>
          <el-radio value="darkGray">深灰</el-radio>
          <el-radio value="lightGray">浅灰</el-radio>
          <el-radio value="capsule">深色胶囊</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="指示条大小">
        <el-radio-group v-model="featDotSize">
          <el-radio value="small">小</el-radio>
          <el-radio value="medium">中（默认）</el-radio>
          <el-radio value="large">大</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="对齐位置">
        <el-radio-group v-model="featDotAlign">
          <el-radio value="left">靠左</el-radio>
          <el-radio value="center">居中（默认）</el-radio>
          <el-radio value="right">靠右</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-divider content-position="left">详情页时间显示</el-divider>

      <p class="desc desc-tight">详情页底部「更新于」时间的显示方式。</p>

      <!-- 案例与服务分开控制：案例带「交付年份」语义、服务更像常青内容，
           两者该不该显示时间往往不是一个答案，共用一个开关会逼客户二选一。 -->
      <el-form-item label="项目案例详情">
        <el-radio-group v-model="projectTimeMode">
          <el-radio value="hidden">不显示</el-radio>
          <el-radio value="date">只显示日期</el-radio>
          <el-radio value="minute">显示到分</el-radio>
        </el-radio-group>
        <div class="bg-hint">小程序效果：{{ modePreview(projectTimeMode) }}</div>
      </el-form-item>

      <el-form-item label="业务服务详情">
        <el-radio-group v-model="serviceTimeMode">
          <el-radio value="hidden">不显示</el-radio>
          <el-radio value="date">只显示日期</el-radio>
          <el-radio value="minute">显示到分</el-radio>
        </el-radio-group>
        <div class="bg-hint">小程序效果：{{ modePreview(serviceTimeMode) }}</div>
      </el-form-item>

      <el-divider content-position="left">小程序码</el-divider>

      <p class="desc desc-tight">头像可点开名片码，LOGO（未配时为简称）可点开企业码。</p>
      <el-form-item label="点击弹码">
        <el-switch v-model="showCardCodeEntry" active-text="开启" inactive-text="关闭" />
      </el-form-item>
      <template v-if="showCardCodeEntry">
        <el-form-item label="入口标识">
          <el-radio-group v-model="cardCodeBadgeStyle">
            <el-radio value="corner">扫码角标</el-radio>
            <el-radio value="dot">极简圆点</el-radio>
            <el-radio value="pill">「码」小药丸</el-radio>
            <el-radio value="none">不显示标识</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="弹窗背景">
          <el-radio-group v-model="codeModalStyle">
            <el-radio value="classic">纯净白</el-radio>
            <el-radio value="brand">品牌浅渐变</el-radio>
            <el-radio value="frost">磨砂玻璃</el-radio>
            <el-radio value="ink">深墨蓝</el-radio>
          </el-radio-group>
          <div class="bg-hint">无论选哪一档，小程序码都落在纯白安全区上，不影响扫码。</div>
        </el-form-item>
      </template>
        </div>
      </details>

      <el-form-item>
        <!-- 内嵌时保存由父组件切换栏右侧按钮统一提供；独立访问才在本页渲染。
             背景（含「清除背景」）已移到「外观风格」页签，本页不再有背景字段。 -->
        <el-button v-if="!props.embedded" type="primary" :loading="saving" @click="save">保存</el-button>
      </el-form-item>
    </el-form>
    </div>
    <aside v-if="!isPhone || previewOpen" class="pv-pane" :class="{ 'pv-overlay': isPhone }">
      <div class="pv-head">
        <span class="pv-title">首页预览</span>
        <span class="pv-style">当前风格：{{ styleId === 'warm' ? '暖色' : styleId === 'teal' ? '青色' : styleId === 'ink' ? '浅墨' : '标准均衡' }}</span>
        <el-button v-if="isPhone" link type="primary" size="small" @click="previewOpen = false">关闭预览</el-button>
      </div>
      <div class="pv-stage">
        <iframe
          v-if="loadOk"
          class="pv-frame"
          :srcdoc="liveHtml"
          :style="pvFrameStyle"
          title="首页实时预览"
          sandbox="allow-same-origin"
          @load="onLiveFrameLoad"
        />
        <div v-else class="pv-empty">{{ loading ? '加载中…' : '配置未加载成功，预览不可用' }}</div>
      </div>
      <span class="pv-badge">实时预览 · 非真机截图</span>
      <div class="pv-foot">
        <div class="pv-foot-line">随表单修改即时更新，点「保存」后才会生效。</div>
        <div class="pv-foot-note">
          含名片卡、公司简介、业绩与服务板块；分页指示条、详情页时间与小程序码以真机为准。
        </div>
      </div>
    </aside>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { buildLivePreviewHtml, liveCanvasHeight } from '@/utils/themeLivePreview'
import {
  getHomeLayout,
  saveHomeLayout,
  type DetailTimeMode,
  type FeaturedEffect,
  type FeaturedRatio,
  type LogoAlign,
  type LogoSize,
  type FeatDotStyle,
  type FeatDotColor,
  type FeatDotSize,
  type FeatDotAlign,
  type CardCodeBadgeStyle,
  type CodeModalStyle,
} from '@/api/content'
import { useBreakpoint } from '@/composables/useBreakpoint'
// embedded=true：被「小程序设置」内嵌在「内容与展示」页签里时，不再重复自己的标题。
const props = defineProps<{ embedded?: boolean }>()
// 手机端（<768）：实时预览默认收起，点「实时预览」以全屏浮层打开，边改边看。
const { isPhone } = useBreakpoint()
const previewOpen = ref(false)

const BLOCKS = ['achievement', 'service']
const loading = ref(false)
const saving = ref(false)
// 是否成功读到过一次后端配置。只有 true 才允许提交。
// 为什么必须拦：本页 save() 是全量提交（见其内注释），拉取失败时表单停在各 ref 的
// 初始默认值上，此时保存等于把客户已配的整套展示设置覆盖成默认值。
// 不在 load() 开头重置为 false：一次成功之后再点「重新加载」失败时，表单里仍是
// 上一次读到的有效值，写回去的还是库里那一套，无害，不该连带把保存一起禁掉。
const loadOk = ref(false)
// 父组件「小程序设置」的页签切换栏据此禁用共用的保存按钮。
const canSave = computed(() => loadOk.value && !loading.value)
const firstBlock = ref<string>('achievement')
// 整页背景（bgImage / bgMask）、顶部主色浓度（bgGradientStrength）、名片 LOGO
// 与封面图名称都在「外观风格」页签维护，本页不编辑、不提交这些字段；后端 PUT
// 是部分更新，故保存本页不会冲掉它们。
// 首页业绩分类 / 精选案例的展示配置（0049）。缺省取上限与 static，与升级前一致。
const categoryLimit = ref(20)
const featuredCount = ref(3)
const featuredEffect = ref<FeaturedEffect>('static')
// 精选案例手势滑动翻页开关（0093）：缺省 true = 多页轮播可直接左右滑动，
// 纯增量交互，关掉后退回自动轮播 + 分页指示条。
const featuredSwipeEnabled = ref(true)
// 精选案例封面裁切比例：缺省 none = 按原图比例（加配置前行为），四档比例走固定容器 + 居中裁切
const featuredRatio = ref<FeaturedRatio>('none')
// 详情页「更新于」档位：案例与服务各一个，互不影响
const projectTimeMode = ref<DetailTimeMode>('date')
const serviceTimeMode = ref<DetailTimeMode>('date')
// 首页视频下方两行文字的展示档位（大/中/小/关闭）。缺省 large 保持存量零视觉突变；
// 历史行该列可能为空，load 时用 || 'large' 兜底，避免 radio 落到未选中态。
const companyNameScale = ref<string>('large')
const introFontScale = ref<string>('large')
// 名片卡 LOGO 尺寸 / 位置（0053）：只读回显，仅供右侧实时预览画出当前 LOGO 姿态；
// 唯一可编辑入口已移到「外观风格」页签，本页不提交这两列。
const logoSize = ref<LogoSize>('medium')
const logoAlign = ref<LogoAlign>('center')
// 0090：头像 / Logo（无 Logo 用简称）点击弹码开关，默认开
const showCardCodeEntry = ref(true)
// 0092：入口标识与弹层背景，缺省 corner / classic = 0090 原观感
const cardCodeBadgeStyle = ref<CardCodeBadgeStyle>('corner')
const codeModalStyle = ref<CodeModalStyle>('classic')
// 精选案例分页指示条四档（0075）：缺省 bar/theme/medium/center 逐字等于
// 加配置前端上写死的观感，存量租户升级后零视觉突变。
const featDotStyle = ref<FeatDotStyle>('bar')
const featDotColor = ref<FeatDotColor>('theme')
const featDotSize = ref<FeatDotSize>('medium')
const featDotAlign = ref<FeatDotAlign>('center')
// 0076：三个板块标题的显示开关（缺省开）与自定义名（缺省空 = 用默认名）。
const showIntroTitle = ref(true)
const showAchievementTitle = ref(true)
const showServiceTitle = ref(true)
const introTitle = ref('')
const achievementTitle = ref('')
const serviceTitle = ref('')
// 0079：名片卡字段显隐（六项） + 板块整块开关（三项）+ 简介行数上限。
// 九项布尔缺省全部 true = 加这些配置前的实际行为（有值就显示、板块都在），
// 所以这里必须用 `!== false` 回填而不是 `=== true`：后端还是旧版本时响应里没有这些
// 字段，`=== true` 会把开关显示成「已关闭」，客户以为内容丢了，一保存就真的关掉了。
// introClamp 用 ?? 而不是 ||：0 是合法值（= 不截断），|| 会把它和「没配置」混为一谈。
const showProfileBlock = ref(true)
const showServiceBlock = ref(true)
const showMoreCases = ref(true)
// 0108：名片首页海报卡片，缺省 true（与加开关前恒显示一致）
const showPosterCard = ref(true)
// 名片卡六项显隐：唯一编辑入口在本页（外观风格页只读回显），形态是一行胶囊 chips
// （原在外观风格页第 6 步，2026-12-28 搬回并保留胶囊形态省空间）。
// 六项各自独立、缺省 true；单项差异放 tip 悬停提示，不再占六段说明的行数。
type CardFieldKey =
  | 'showCompanyNameOnCard'
  | 'showCaseButton'
  | 'showContactPhone'
  | 'showContactLandline'
  | 'showContactEmail'
  | 'showContactAddress'
const CARD_FIELD_CHIPS: { key: CardFieldKey; label: string; tip: string }[] = [
  {
    key: 'showCompanyNameOnCard',
    label: '公司名',
    tip: '名片卡上的企业全称（不是「公司简介展示」里视频下方那行）；关掉后「查看案例」按钮自动贴右缘',
  },
  {
    key: 'showContactAddress',
    label: '地址',
    tip: '位于联系表上方、分隔线之外，由本开关单独控制；关掉联系项不会连带它',
  },
  {
    key: 'showCaseButton',
    label: '案例按钮',
    tip: '名片卡右侧的「查看案例」小药丸；关掉后访客仍可从「经典业绩」板块进入案例',
  },
  {
    key: 'showContactPhone',
    label: '手机',
    tip: '关掉即整列移除，含副手机号（它是手机那一格的第二行，没有独立开关）',
  },
  {
    key: 'showContactLandline',
    label: '座机',
    tip: '员工没填座机时本来就不渲染；这里管「有值也强制不显示」',
  },
  {
    key: 'showContactEmail',
    label: '邮箱',
    tip: '空值本来就不渲染；这里管「有值也不显示」',
  },
]
function allCardFieldsOn(): Record<CardFieldKey, boolean> {
  return {
    showCompanyNameOnCard: true,
    showCaseButton: true,
    showContactPhone: true,
    showContactLandline: true,
    showContactEmail: true,
    showContactAddress: true,
  }
}
const showFields = ref<Record<CardFieldKey, boolean>>(allCardFieldsOn())
function toggleField(k: CardFieldKey): void {
  showFields.value = { ...showFields.value, [k]: !showFields.value[k] }
}
const introClamp = ref(0)

// ---- 预设快捷条 ----------------------------------------------------------
// 这两组的自由度大到客户不知道从哪下手：分页指示条 4 维 135 种、三个标题开关 8 种。
// 预设把常见意图做成一键；封面图名称与 LOGO 的预设随编辑入口一起在「外观风格」页签。
//
// 三条不变式（改这里之前先读）：
//   1. **底层字段一个都不删**：预设只是「一次写多个 ref」，每一档仍可单独微调，
//      135 / 8 种组合没有任何一种被锁在门外。
//   2. **载入只反查、不写入**：load() 里绝不调 apply*Preset——库里存的任意组合原样保留，
//      命中哪个预设只是高亮哪个。
//   3. **「自定义」是状态指示，不是按钮**：它是 span、没有点击处理。客户自己配的
//      组合不会因为多点一下就丢；想改只能去下面那些照常存在的档位里改。

interface Preset<T> {
  id: string
  label: string
  hint: string
  v: T
}

/** 逐个字段比相等：任何一位不同就不算命中（少比一位会让「改了一档却还显示原预设」） */
function matchTuple(preset: Record<string, string | boolean>, cur: Record<string, string | boolean>): boolean {
  for (const k of Object.keys(preset)) {
    if (preset[k] !== cur[k]) return false
  }
  return true
}

type FeatDotTuple = {
  style: FeatDotStyle
  color: FeatDotColor
  size: FeatDotSize
  align: FeatDotAlign
}
const FEAT_DOT_PRESETS: Array<Preset<FeatDotTuple>> = [
  {
    id: 'classic',
    label: '经典长条',
    hint: '长条 + 跟随主色 + 中 + 居中，与改造前一致（最不抢眼）',
    v: { style: 'bar', color: 'theme', size: 'medium', align: 'center' },
  },
  {
    id: 'dot',
    label: '圆点',
    hint: '圆点 + 跟随主色 + 中 + 居中：更轻，适合图片本身很花的封面',
    v: { style: 'dot', color: 'theme', size: 'medium', align: 'center' },
  },
  {
    id: 'pager',
    label: '数字页码',
    hint: '数字 + 深色胶囊 + 中 + 靠右：案例多时让人知道总共有几页',
    v: { style: 'number', color: 'capsule', size: 'medium', align: 'right' },
  },
  {
    id: 'onlight',
    label: '浅底加强',
    hint: '圆点 + 深灰 + 大 + 居中：封面偏浅、原指示条看不清时用',
    v: { style: 'dot', color: 'darkGray', size: 'large', align: 'center' },
  },
]
const featDotTuple = computed<FeatDotTuple>(() => ({
  style: featDotStyle.value,
  color: featDotColor.value,
  size: featDotSize.value,
  align: featDotAlign.value,
}))
const activeFeatDotPreset = computed(
  () => FEAT_DOT_PRESETS.find((p) => matchTuple(p.v, featDotTuple.value))?.id || '',
)
function applyFeatDotPreset(p: Preset<FeatDotTuple>) {
  featDotStyle.value = p.v.style
  featDotColor.value = p.v.color
  featDotSize.value = p.v.size
  featDotAlign.value = p.v.align
}

type TitleTuple = { intro: boolean; ach: boolean; svc: boolean }
const TITLE_PRESETS: Array<Preset<TitleTuple>> = [
  {
    id: 'all',
    label: '三个都显示',
    hint: '与加这些开关之前一致（默认）',
    v: { intro: true, ach: true, svc: true },
  },
  {
    id: 'noIntro',
    label: '不叠「公司简介」',
    hint: '封面图里已经画了「公司简介」四个字，叠一层就是重复',
    v: { intro: false, ach: true, svc: true },
  },
  {
    id: 'minimal',
    label: '三个都隐藏',
    hint: '极简：只要内容，不要标题与装饰线',
    v: { intro: false, ach: false, svc: false },
  },
]
const titleTuple = computed<TitleTuple>(() => ({
  intro: showIntroTitle.value,
  ach: showAchievementTitle.value,
  svc: showServiceTitle.value,
}))
const activeTitlePreset = computed(
  () => TITLE_PRESETS.find((p) => matchTuple(p.v, titleTuple.value))?.id || '',
)
function applyTitlePreset(p: Preset<TitleTuple>) {
  showIntroTitle.value = p.v.intro
  showAchievementTitle.value = p.v.ach
  showServiceTitle.value = p.v.svc
}
// 当前风格只读回显、供实时预览摆对 LOGO 姿态。风格在「外观风格」页签改，保存成功后
// 由 MpSettings 调 refreshStyle() 只重读预览所需的值——直接调 load() 会把本页草稿冲掉。
const styleId = ref('default')
// 以下四项只读回显、供实时预览用（本页不提交）：品牌色系 / 模块变体 / 名片卡背景。
// 它们由「外观风格」页签维护，getHomeLayout 一并下发；缺省按零值兜底，旧后端也不报错。
const brandColorId = ref<string | null>(null)
const layoutVariants = ref<Record<string, string>>({})
const cardBgImage = ref('')
const cardBgMask = ref(40)

// 当前板块顺序（只换「经典业绩 / 业务服务」先后；实时预览与「当前顺序」标签共用）
const order = computed(() => {
  const rest = BLOCKS.filter((b) => b !== firstBlock.value)
  return [firstBlock.value, ...rest]
})

// ---- 实时预览（375px 手机画布 iframe，与「外观风格」页同一套纯函数）----
// 表单改任何一项，liveHtml 重算 → iframe srcdoc 刷新 → 预览即时跟着变。
// 只读的 styleId / brandColorId / variants / 名片卡背景一起带上，预览才与真机同色同版式。
const liveHtml = computed(() =>
  loadOk.value
    ? buildLivePreviewHtml({
        styleId: styleId.value,
        brandColorId: brandColorId.value,
        variants: layoutVariants.value,
        baseUrl: import.meta.env.BASE_URL,
        cardBgImage: cardBgImage.value,
        cardBgMask: cardBgMask.value,
        fields: showFields.value,
        layout: {
          logoAlign: logoAlign.value,
          logoSize: logoSize.value,
          companyNameScale: companyNameScale.value,
          introFontScale: introFontScale.value,
          introClamp: introClamp.value,
          showProfileBlock: showProfileBlock.value,
          showServiceBlock: showServiceBlock.value,
          showPosterCard: showPosterCard.value,
          showMoreCases: showMoreCases.value,
          showIntroTitle: showIntroTitle.value,
          showAchievementTitle: showAchievementTitle.value,
          showServiceTitle: showServiceTitle.value,
          introTitle: introTitle.value,
          achievementTitle: achievementTitle.value,
          serviceTitle: serviceTitle.value,
          order: order.value,
          categoryLimit: categoryLimit.value,
          featuredCount: featuredCount.value,
          featuredRatio: featuredRatio.value,
        },
      })
    : ''
)
// 画布 375px 定宽，预览窗内宽 278px：用 zoom 等比缩小整张 iframe，保持底栏绝对定位比例。
// 高度按加载后各可见板块的真实底边自适应（板块隐藏 / 换序后不留下大片空白或裁切）。
const PV_ZOOM = 278 / 375
const pvMeasured = ref(0)
watch(liveHtml, () => {
  pvMeasured.value = 0
})
function onLiveFrameLoad(e: Event): void {
  const frame = e.target as HTMLIFrameElement | null
  const doc = frame?.contentDocument
  if (!doc) return
  const blocks = [...doc.querySelectorAll('.card, .section')]
  if (!blocks.length) return
  // 隐藏的板块 display:none，getBoundingClientRect 为 0，不会把底边撑大
  const bottom = Math.max(...blocks.map((el) => el.getBoundingClientRect().bottom))
  if (!bottom) return
  // 与静态出图模板同口径：最后板块下留 12px + 底栏 60px + 画布底部留白 20px
  const height = Math.ceil(bottom + 12 + 60 + 20)
  doc.documentElement.style.height = `${height}px`
  doc.body.style.height = `${height}px`
  const phone = doc.querySelector('.phone') as HTMLElement | null
  if (phone) phone.style.height = `${height}px`
  pvMeasured.value = height
}
const pvFrameStyle = computed(() => ({
  width: '375px',
  height: `${pvMeasured.value || liveCanvasHeight(styleId.value)}px`,
  zoom: String(PV_ZOOM),
}))

// ---- 未保存修改跟踪（保存与缓存提示）----
// 表单是全量提交（所见即所存），load 时记一份快照，任何字段与快照不同即视为脏。
// 用途：① 保存按钮旁提示「有未保存的修改」；② 切页签 / 关页面前确认，避免配了半天
// 结果切走就丢；③ 保存成功后刷新快照，提示随之消失。
const savedSnapshot = ref('')
function formSnapshot(): string {
  return JSON.stringify({
    order: order.value,
    categoryLimit: categoryLimit.value,
    featuredCount: featuredCount.value,
    featuredEffect: featuredEffect.value,
    featuredSwipeEnabled: featuredSwipeEnabled.value,
    featuredRatio: featuredRatio.value,
    projectTimeMode: projectTimeMode.value,
    serviceTimeMode: serviceTimeMode.value,
    companyNameScale: companyNameScale.value,
    introFontScale: introFontScale.value,
    showCardCodeEntry: showCardCodeEntry.value,
    cardCodeBadgeStyle: cardCodeBadgeStyle.value,
    codeModalStyle: codeModalStyle.value,
    featDotStyle: featDotStyle.value,
    featDotColor: featDotColor.value,
    featDotSize: featDotSize.value,
    featDotAlign: featDotAlign.value,
    showIntroTitle: showIntroTitle.value,
    showAchievementTitle: showAchievementTitle.value,
    showServiceTitle: showServiceTitle.value,
    introTitle: introTitle.value,
    achievementTitle: achievementTitle.value,
    serviceTitle: serviceTitle.value,
    showProfileBlock: showProfileBlock.value,
    showServiceBlock: showServiceBlock.value,
    showMoreCases: showMoreCases.value,
    showPosterCard: showPosterCard.value,
    showFields: showFields.value,
    introClamp: introClamp.value,
  })
}
const dirty = computed(() => loadOk.value && formSnapshot() !== savedSnapshot.value)

function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (!dirty.value) return
  e.preventDefault()
  // 兼容旧浏览器：returnValue 赋空串即触发离开确认
  e.returnValue = ''
}

// 把档位翻译成「小程序上会看到什么」，比让客户理解 hidden/date/minute 直观。
// 时间取当下（不是真实内容时间，只演示格式），够用且不会误导成「这是某条内容的时间」。
function modePreview(mode: string): string {
  if (mode === 'hidden') return '不显示时间'
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (mode === 'minute') return `更新于 ${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `更新于 ${date}`
}

function blockLabel(b: string) {
  return b === 'achievement' ? '经典业绩' : '业务服务'
}

async function load() {
  loading.value = true
  try {
    const d = await getHomeLayout()
    if (d && d.order && d.order.length) firstBlock.value = d.order[0]
    // ?? 而非 ||：0（隐藏分类网格 / 隐藏精选案例）都是合法值
    categoryLimit.value = d?.categoryLimit ?? 20
    featuredCount.value = d?.featuredCount ?? 3
    featuredEffect.value = d?.featuredEffect || 'static'
    // 缺省 true：只有后端明确下发 false 才算关闭，旧后端不下发时仍保持开启
    featuredSwipeEnabled.value = d?.featuredSwipeEnabled !== false
    featuredRatio.value = d?.featuredRatio || 'none'
    projectTimeMode.value = d?.projectTimeMode || 'date'
    serviceTimeMode.value = d?.serviceTimeMode || 'date'
    companyNameScale.value = d?.companyNameScale || 'large'
    introFontScale.value = d?.introFontScale || 'large'
    // 只读回显：仅供实时预览画出当前 LOGO 姿态（唯一编辑入口在「外观风格」页签）
    logoSize.value = (d?.logoSize || 'medium') as LogoSize
    logoAlign.value = (d?.logoAlign || 'center') as LogoAlign
    showCardCodeEntry.value = d?.showCardCodeEntry !== false
    cardCodeBadgeStyle.value = d?.cardCodeBadgeStyle || 'corner'
    codeModalStyle.value = d?.codeModalStyle || 'classic'
    featDotStyle.value = (d?.featDotStyle || 'bar') as FeatDotStyle
    featDotColor.value = (d?.featDotColor || 'theme') as FeatDotColor
    featDotSize.value = (d?.featDotSize || 'medium') as FeatDotSize
    featDotAlign.value = (d?.featDotAlign || 'center') as FeatDotAlign
    showIntroTitle.value = d?.showIntroTitle !== false
    showAchievementTitle.value = d?.showAchievementTitle !== false
    showServiceTitle.value = d?.showServiceTitle !== false
    introTitle.value = d?.introTitle || ''
    achievementTitle.value = d?.achievementTitle || ''
    serviceTitle.value = d?.serviceTitle || ''
    // 0079：九个开关一律 `!== false`（缺省显示），行数 0 与空标题都是合法值。
    // 这几行的 `!== false` 若写成 `=== true`，旧后端不下发时后台会把客户本来
    // 正在显示的内容全部显示成「已关闭」——看着像丢数据，一保存就真丢了。
    showProfileBlock.value = d?.showProfileBlock !== false
    showServiceBlock.value = d?.showServiceBlock !== false
    showMoreCases.value = d?.showMoreCases !== false
    showPosterCard.value = d?.showPosterCard !== false
    // 名片卡六项显隐同样是 `!== false`（缺省显示）：旧后端不下发时不能显示成已隐藏。
    const f = allCardFieldsOn()
    for (const c of CARD_FIELD_CHIPS) f[c.key] = d?.[c.key] !== false
    showFields.value = f
    introClamp.value = d?.introClamp ?? 0
    styleId.value = d?.styleId || 'default'
    // 实时预览用的只读项（本页不提交）
    brandColorId.value = d?.brandColorId ?? null
    layoutVariants.value = d?.layoutVariants || {}
    cardBgImage.value = d?.cardBgImage || ''
    cardBgMask.value = d?.cardBgMask ?? 40
    // 全部字段都回填完才置成功：中途抛错会走到 catch，那一轮不能算加载成功。
    // refreshStyle 不置这个标记——它只重读风格用于 LOGO 预览姿态，本页表单没动过。
    // 快照必须在 loadOk 之前记：dirty 以「加载成功 + 与快照不同」为真。
    savedSnapshot.value = formSnapshot()
    loadOk.value = true
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function save() {
  // 未成功加载过就不许提交：表单此刻停在各 ref 的初始默认值上，提交等于把
  // 客户已配的整套展示设置覆盖成默认值（见 loadOk 处的完整说明）。
  // 放在 saving 之前——不置 loading、不发请求，避免按钮先闪一下再弹错误。
  if (!loadOk.value) {
    ElMessage.warning('配置未加载成功，已阻止保存以免覆盖已有设置，请先重新加载')
    return
  }
  saving.value = true
  try {
    // 本页只提交「内容与展示」维度（板块顺序、显示内容、档位等）。背景、顶部浓度、
    // 名片 LOGO 与封面图名称归「外观风格」页签，本页不提交（后端 PUT 部分更新，
    // 不会冲掉它们）；两个时间档位全量带上，符合「所见即所存」。
    await saveHomeLayout({
      order: order.value,
      categoryLimit: categoryLimit.value,
      featuredCount: featuredCount.value,
      featuredEffect: featuredEffect.value,
      featuredSwipeEnabled: featuredSwipeEnabled.value,
      featuredRatio: featuredRatio.value,
      projectTimeMode: projectTimeMode.value,
      serviceTimeMode: serviceTimeMode.value,
      companyNameScale: companyNameScale.value,
      introFontScale: introFontScale.value,
      showCardCodeEntry: showCardCodeEntry.value,
      cardCodeBadgeStyle: cardCodeBadgeStyle.value,
      codeModalStyle: codeModalStyle.value,
      featDotStyle: featDotStyle.value,
      featDotColor: featDotColor.value,
      featDotSize: featDotSize.value,
      featDotAlign: featDotAlign.value,
      showIntroTitle: showIntroTitle.value,
      showAchievementTitle: showAchievementTitle.value,
      showServiceTitle: showServiceTitle.value,
      introTitle: introTitle.value,
      achievementTitle: achievementTitle.value,
      serviceTitle: serviceTitle.value,
      // 0079：十一项全量带上。本页是全量提交（所见即所存），漏掉任何一项，
      // 后端指针语义会把它当成「本次不提交」保持原值——客户点了开关却发现没生效，
      // 而且不报错。新增字段时这段必须同步加。
      showProfileBlock: showProfileBlock.value,
      showServiceBlock: showServiceBlock.value,
      showMoreCases: showMoreCases.value,
      showPosterCard: showPosterCard.value,
      // 名片卡六项显隐：chips 状态全量展开提交（指针语义下漏一项 = 保持原值不生效）。
      ...showFields.value,
      introClamp: introClamp.value,
    })
    savedSnapshot.value = formSnapshot()
    ElMessage.success('已保存小程序展示设置，访客下次进入小程序即可看到最新内容')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

// 只重读「当前风格」，供 MpSettings 在「外观风格」保存成功后调用（一次请求，不重复拉取）：
// LOGO 预览的姿态跟着风格走（标准/浅墨贴右、暖色换到姓名下方、青色落在头像左侧），
// 客户刚换完风格回来看到的必须是新姿态。6 个展示信息开关的唯一编辑入口已在本页，
// 不再需要跨页同步它们。刻意不调 load()——那会把本页还没保存的编辑一起冲掉。
async function refreshStyle() {
  try {
    const d = await getHomeLayout()
    styleId.value = d?.styleId || 'default'
    // 风格与品牌色系可能一起换（外观页保存的是两轴），预览要跟着变
    brandColorId.value = d?.brandColorId ?? null
    layoutVariants.value = d?.layoutVariants || {}
    // LOGO 与名片卡背景同属外观页，但本页预览只读回显它们；只同步预览值，不碰本页草稿
    logoSize.value = (d?.logoSize || 'medium') as LogoSize
    logoAlign.value = (d?.logoAlign || 'center') as LogoAlign
    cardBgImage.value = d?.cardBgImage || ''
    cardBgMask.value = d?.cardBgMask ?? 40
  } catch {
    /* 拦截器已提示；预览退回上一次的风格，不影响本页保存 */
  }
}

onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
  void load()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
})

// 内嵌在「小程序设置」时，父组件用 ref 调这里的 load/save 来驱动切换栏右侧按钮的
// loading 态；首页样式页无「未填完不可保存」的限制，故不暴露 disabled 判定。
// dirty 供父组件在保存按钮旁提示未保存，并在切页签 / 离开页面时确认。
defineExpose({ load, save, loading, saving, refreshStyle, loadOk, canSave, dirty })
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0;
}
/* 加载失败提示：必须比正文更显眼——它拦掉的是保存动作，
   若和灰色说明文字同权重，管理员会以为是页面装饰而去找「保存为什么没反应」。 */
.load-fail-alert {
  margin-bottom: 16px;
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
/* 卡片外壳必须放开 overflow：el-card / el-card__body 默认带 hidden，会把内部
   .pv-pane 的 sticky 夹在「不滚动的卡片」里，向上滚动时预览栏跟着整张卡片一起滚走
   （或被卡片边界裁掉）。放开后 sticky 才相对真正滚动的 .admin-main 生效。
   与 MpSettings 的 .el-tabs__content 放开 overflow 配套，缺一不可（同 MpTheme）。 */
.home-layout-card {
  overflow: visible;
}
.home-layout-card :deep(.el-card__body) {
  overflow: visible;
}
/* 表单 + 实时预览两栏：表单保持 720 上限（与其它设置页对齐），预览贴右、滚动时吸顶。
   窄屏（<1180px）堆叠成一列，预览落到表单下方并取消吸顶，避免挤掉表单宽度。 */
.layout-workbench {
  display: flex;
  align-items: flex-start;
  gap: 20px;
}
.layout-form-col {
  flex: 1;
  min-width: 0;
}
.pv-pane {
  flex: none;
  width: 302px;
  position: sticky;
  /* 吸顶页签栏（.tabs-bar）可见高 45px，sticky 的 top 参照 .admin-main 内容区
     上沿（比顶栏低 16px，而 .tabs-bar top:-16px 正好贴顶栏底边），故让预览栏
     顶边停在页签栏下方 8px：45 - 16 + 8 = 37px。与 MpTheme .preview-pane 同口径。 */
  top: calc(var(--tabs-bar-h, 45px) - 16px + 8px);
  /* 矮屏（如 1366×768）滚到页面底部时，sticky 会被 .layout-workbench 下沿顶上来：
     该下沿在视口底上方 37px（卡片 20px 内边距 + 页面 16px 内边距 + 1px 边框），
     吸顶后的顶边在视口顶下方 113px（顶栏 60px + 内容区 16px padding + 37px），
     故高度上限 ≤ 100vh - 150px，否则预览顶边会被页签栏压住；超出由预览栏自身
     滚动，手机画布始终完整可见。 */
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
.pv-style {
  font-size: 12px;
  color: #909399;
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
.pv-empty {
  height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #909399;
  font-size: 12px;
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
  .layout-workbench {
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
/* 手机端预览浮层：表单很长，预览落到页尾等于看不见；点「实时预览」全屏打开，
   关闭后回到表单原位，桌面/平板仍走上面的两栏与吸顶逻辑。 */
.pv-phone-bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.phone-mode .pv-pane.pv-overlay {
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
.phone-mode .pv-head .el-button {
  margin-left: auto;
}
.phone-mode .pv-stage {
  max-width: 100%;
  overflow-x: auto;
}
/* 三个折叠组：原生 details，首组默认展开，其余默认收起；DOM 始终存在，
   按 label 定位的测试与无障碍读屏都能拿到，展开后内部各分区照常排版。 */
.cfg-group {
  margin: 0 0 10px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafbfc;
}
.cfg-summary {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 10px 12px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  list-style: none;
  user-select: none;
}
.cfg-summary::-webkit-details-marker {
  display: none;
}
.cfg-summary::before {
  content: '▸';
  color: #909399;
  font-size: 12px;
}
.cfg-group[open] > .cfg-summary::before {
  content: '▾';
}
.cfg-sub {
  font-weight: 400;
  font-size: 12px;
  color: #909399;
}
.cfg-body {
  padding: 0 12px 8px;
}
/* 每个分区标题下的一句短说明（整页长说明已删除：页签导语已覆盖，详见 MpSettings） */
.desc-tight {
  margin: 0 0 8px;
  color: #606266;
  font-size: 13px;
  line-height: 1.7;
}
/* 内嵌时只剩「重新加载」按钮，别让它贴左 */
.page-bar.only-action {
  justify-content: flex-end;
}
.order-tag {
  margin-right: 8px;
}
.bg-hint {
  /* 提示独占一行：el-form-item__content 是 flex-wrap，短提示不换行会贴在选项右侧
     （「靠右选左 / 中 / 右后…」连成一片），看着像排版坏了 */
  flex: 0 0 100%;
  margin-top: 6px;
  color: #909399;
  font-size: 12px;
  line-height: 1.6;
}
/* 名片卡显示内容：六枚胶囊开关（与外观风格页的配色 / 风格胶囊同一形态）。
   一行放得下就一行，放不下换行；选中蓝底蓝边，灰=隐藏。 */
.field-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 0 8px;
}
.field-chip {
  padding: 6px 14px;
  font-size: 13px;
  line-height: 1.4;
  color: #606266;
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 999px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.field-chip:hover {
  border-color: #8cc4ff;
  color: #1a8cff;
}
.field-chip.on {
  color: #1a8cff;
  background: #ecf5ff;
  border-color: #1a8cff;
  font-weight: 600;
}
.field-chips-hint {
  margin-top: 0;
}
/* 预设快捷条：一行可换行的小药丸。选中的那个是「当前命中哪个预设」的反查结果，
   不是单独存的状态——所以客户手动改一档，高亮会自己掉回「自定义」。 */
.preset-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.preset-chip {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  border: 1px solid #dcdfe6;
  border-radius: 14px;
  background: #fff;
  color: #606266;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: all 0.15s;
}
.preset-chip:hover {
  border-color: #409eff;
  color: #409eff;
}
.preset-chip--on {
  border-color: #409eff;
  background: #409eff;
  color: #fff;
}
/* 「自定义」不是按钮：虚线边框 + 默认光标 + 无点击处理。
   做成可点的按钮就有「点一下把自定义组合重置掉」的风险——那是客户自己调的，不能让一次误点毁掉。 */
.preset-chip--custom {
  border-style: dashed;
  cursor: default;
}
.preset-chip--custom:hover {
  border-color: #dcdfe6;
  color: #606266;
}
.preset-chip--custom.preset-chip--on {
  border-color: #909399;
  background: #909399;
  color: #fff;
}
</style>
