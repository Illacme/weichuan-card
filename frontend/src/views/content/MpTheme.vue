<template>
  <el-card class="mp-theme-card" :class="{ 'phone-mode': isPhone }">
    <!-- 使用说明默认收起：第一屏直接留给预览与六步配置，避免大段文字把页面压乱 -->
    <div class="guide-toggle">
      <button
        type="button"
        class="guide-btn"
        :aria-expanded="guideOpen"
        @click="guideOpen = !guideOpen"
      >
        <span class="guide-title">使用说明</span>
        <span class="guide-hint">第 1 步整体风格 · 第 2 步品牌配色 · 第 3 步顶部浓度 · 第 4 步模块变体 · 第 5 步背景 · 第 6 步分享封面</span>
        <span class="guide-arrow" :class="{ open: guideOpen }" aria-hidden="true">▾</span>
      </button>
      <div v-if="guideOpen" class="guide-body">
        <h5>六步配置</h5>
        <ol>
          <li><strong>整体风格</strong>：按布局特色区分，决定首页各模块版式（分类列数、精选排法、服务卡密度、封面高度与圆角），并自带一套默认色。</li>
          <li><strong>品牌配色</strong>：只在所选风格之上替换主色、版式不变，用于对齐企业 VI 主色。<strong>4 款风格 × 11 档颜色 = 44 种组合</strong>，色板在四款风格上完全一致。</li>
          <li><strong>顶部主色浓度</strong>：调首页顶部主色深浅，拖动时左侧预览实时变化。</li>
          <li><strong>模块变体</strong>：可一键套用整套预设，也可逐模块微调，其余模块仍沿用整体风格。</li>
          <li><strong>背景</strong>：两处互不影响——「整页背景」铺满整个名片页（含顶部），可调黑色遮罩浓度；「名片卡背景」只给名片卡铺一张深色纹理底图（卡上文字自动反白），不选则保持白底卡片。</li>
          <li><strong>分享封面（转发缩略图）</strong>：员工转发名片到微信时的封面图（微信按 5:4 裁切）；不配置则沿用微信默认的页面截图。</li>
        </ol>
        <h5>不在这里的配置</h5>
        <ul>
          <li>名片卡上显示哪些信息（公司名 / 案例按钮 / 手机 / 座机 / 邮箱 / 地址）、板块顺序与标题、留资入口等，统一在「内容与展示」页签调整；本页只读展示已隐藏项，不改也不提交它们。</li>
          <li>是否允许员工自选整体风格 / 名片卡背景，在「员工管理」页的「员工自助样式」里开关。</li>
        </ul>
        <h5>预览与生效</h5>
        <ul>
          <li><strong>生效范围</strong>：这里的企业风格与配色同时作用于员工名片页与企业门户页；整页背景、名片卡背景、模块变体与分享封面只对员工名片页生效；员工自选样式只作用于员工自己的名片页，不改变企业门户页。</li>
          <li>风格与色系随小程序版本内置，后台只记录「选了哪一款」，保存后访客端即时生效，无需重新上传代码或提审。</li>
          <li>左侧预览区<strong>固定在一个位置</strong>，按 375×812 真机比例显示，有「静态封面」与「实时变体」两档；选了模块变体、名片卡背景或隐藏了展示信息会自动切到实时预览，可随时切回封面对比。</li>
          <li>下方是<strong>按真机首页复刻的完整首页风格示意，不是真机截图</strong>；本产品是通用平台，示意图全部使用中性占位信息，不含任何真实企业客户资料。最终观感以真机验收为准。</li>
        </ul>
      </div>
    </div>

    <!-- 授权到期 / 未开通时客户必须知道：不是保存失败，是这一档没买；
         且访客端会临时回落经典蓝，避免他看着后台的「使用中」以为已经生效。 -->
    <el-alert
      v-if="!templateEntitled"
      type="warning"
      :closable="false"
      show-icon
      title="当前授权未开通高级风格模板"
      class="entitle-alert"
    >
      高级款暂不可新选，访客端会临时回落到标准均衡默认款；已经选中的高级款会为您保留，续费后自动恢复。
      已选中的款式仍可继续使用或切回标准均衡。如需开通请联系服务商升级授权。
    </el-alert>

    <!-- 手机端预览改全屏浮层：44 张风格卡很长，预览落到页尾等于看不见。 -->
    <div v-if="isPhone" class="phone-preview-bar">
      <el-button type="primary" plain @click="previewOpen = !previewOpen">
        {{ previewOpen ? '收起预览' : '实时预览' }}
      </el-button>
    </div>

    <div class="theme-workbench">
      <!-- ===== 固定预览区：整页只有这一个，随 (styleId, brandColorId) 组合切换 =====
           放在 sticky 栏里，右侧选项再多、页面再长，预览始终停在同一位置，
           客户不用把十几张卡片的缩略图横向比来比去。 -->
      <aside v-if="!isPhone || previewOpen" class="preview-pane" :class="{ 'pv-overlay': isPhone }">
        <div class="pane-head">
          <span class="pane-title">首页预览</span>
          <span class="pane-combo">{{ styleName }}</span>
          <el-button v-if="isPhone" link type="primary" size="small" @click="previewOpen = false">关闭预览</el-button>
        </div>
        <!-- 封面 / 实时切换：静态 PNG 逐像素复刻风格×色系，作封面最稳；模块变体
             静态图画不出来，选了变体走实时渲染。两种都保留，方便客户切着对比。 -->
        <div class="preview-mode">
          <button
            type="button"
            class="mode-btn"
            :class="{ active: previewMode === 'cover' }"
            @click="previewMode = 'cover'"
          >静态封面</button>
          <button
            type="button"
            class="mode-btn"
            :class="{ active: previewMode === 'live' }"
            @click="previewMode = 'live'"
          >实时变体</button>
          <span v-if="!hasLiveOverrides()" class="mode-hint">未选变体或背景，两视图一致</span>
        </div>
        <!-- 真实预览图由 scripts/gen_theme_previews.py 从 app.wxss 的 token + 风格布局
             规则生成，和访客端共用同一套配色 / 圆角 / 模块排布，不是手画的第二套样式。
             底层 CSS 示意常驻：图片加载中、404、或新增组合忘了补图时都不会留空白；
             右下角「示意图」角标让降级可见，而不是悄悄退回旧样式。
             .layout-<id> 只给「整体风格」款画版式差异；品牌配色不另给版式规则，
             示意自然跟着当前风格走，不会出现「换色顺手换掉圆角」。 -->
        <div class="theme-preview" :class="'layout-' + styleId">
          <template v-if="previewMode === 'cover'">
          <div class="preview-fallback" :style="{ background: currentPreviewSoft }">
            <div class="preview-nav" :style="{ background: currentPreviewPrimary }" />
            <div class="preview-card">
              <div class="preview-line" :style="{ background: currentPreviewPrimary }" />
              <div class="preview-line short" />
              <div class="preview-btn" :style="{ background: currentPreviewPrimary }" />
            </div>
            <span class="fallback-tag">示意图</span>
          </div>
          <!-- 长图放在滚动窗口里：默认露出手机窗口高度，管理员滚动看完整首页；
               窗口比例由 .theme-preview 控制，与长图自身比例无关。
               这里取缩略图（460px 宽 / 100~210KB），原图只在「查看大图」时才拉。 -->
          <div class="preview-scroll">
            <div class="shot-wrap">
              <img
                v-if="!failedPreviews[currentId]"
                class="preview-shot"
                :src="thumbUrl(currentId)"
                :alt="currentName + ' 小程序首页预览'"
                decoding="async"
                @error="onPreviewError(currentId)"
              />
              <!-- 顶部主色浓度遮罩：静态 PNG 是 100% 原色出图，这里叠一层白色把
                   背景混淡到当前浓度，拖动滑杆即时生效。遮罩不是简单的顶部矩形：
                   真机上浓度影响的是「0~12% 的整段背景」，而卡片是不透明白容器浮在
                   背景上——只盖到卡片顶会让顶栏变淡、卡片外侧仍是深蓝，出现硬分界
                   （2026-11-17 用户实测反馈）。现在按 scripts/gen_theme_previews.py
                   生成的背景遮罩图逐像素取背景区域：卡片、照片、控件一律排除，
                   所以卡片内文字完全不受影响，顶部与卡片外侧颜色连续。
                   viewBox 按该风格画布高度铺满整图，随长图一起滚动。 -->
              <svg
                v-if="!failedPreviews[currentId]"
                class="strength-veil"
                :style="{ height: '100%' }"
                :viewBox="veilViewBox"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <defs>
                  <mask id="wc-veil-mask-preview" maskUnits="userSpaceOnUse" x="0" y="0" width="375" :height="canvasHeight">
                    <image :href="maskUrl(styleId)" x="0" y="0" width="375" :height="canvasHeight" />
                  </mask>
                </defs>
                <rect
                  x="0" y="0" width="375" :height="canvasHeight"
                  fill="#fff" :fill-opacity="veilAlpha" mask="url(#wc-veil-mask-preview)"
                />
                <!-- 公司名烘焙在 PNG 里的白字会被冲淡，真机 <50 切深色，这里同阈值重绘 -->
                <template v-if="navTitleOnLight">
                  <rect x="126" y="31" width="123" height="32" :fill="veilBgColor" />
                  <text
                    x="187.5" y="47" text-anchor="middle" dominant-baseline="central"
                    font-size="14" font-weight="700" fill="#333"
                  >{{ PREVIEW_SHORT_NAME }}</text>
                </template>
              </svg>
            </div>
          </div>
          <!-- 悬停预览图时才显示的标注，默认不遮挡示意图观感：客户最容易把「按 token 复刻的示意图」
               直接当成真机页面效果去验收，这个误解不会报错，只能靠标注说清；
               常驻反而干扰选色对比，故改为悬停浮现（降级提示 fallback-tag 仍常显）。 -->
          <span class="preview-badge">风格示意 · 非真机截图</span>
          <!-- 缩略卡只有 230px 宽，完整首页在其中看不清细节；默认隐藏、悬停预览图才浮现，
               避免常驻遮挡选色对比。图降级时不给这个入口，否则点开还是空白；
               .stop 是必须的，不然「查看大图」会顺手把这款选中。 -->
          <button
            v-if="!failedPreviews[currentId]"
            type="button"
            class="preview-zoom-btn"
            @click.stop="openZoom(currentId)"
          >查看大图</button>
          </template>
          <!-- 实时变体：iframe 隔离同源 HTML（token / 布局 / .mv-* 全来自出图脚本导出物）。
               srcdoc 只在本模式计算；滚动窗口与静态图一致，角标说明它也不是真机截图。 -->
          <template v-else>
            <div class="preview-scroll">
              <iframe
                class="live-frame"
                :srcdoc="liveHtml"
                :style="liveFrameStyle"
                title="模块变体实时预览"
                sandbox="allow-same-origin"
                @load="onLiveFrameLoad"
              />
            </div>
            <span class="preview-badge">变体实时预览 · 非真机截图</span>
          </template>
        </div>
        <div class="pane-foot">
          <div class="pane-combo-line">
            当前组合：<strong>{{ styleName }}</strong> ＋ <strong>{{ brandName }}</strong>
            <span v-if="isCurrentInUse" class="current">使用中</span>
          </div>
          <!-- 真机比例预览 + 当前名片卡状态：预览窗按 375×812 真机比例显示，
               下方把「背景 / 遮罩 / 哪些字段被隐藏」直接写出来，管理员不必回右侧
               翻步骤才知道当前预览里发生了什么（尤其切回静态封面时）。
               展示信息只在这里只读提示，可编辑入口在「内容与展示」页签。 -->
          <div class="card-status">
            <span class="card-status-pill">名片卡背景：{{ cardBgName }}</span>
            <span v-if="cardBgImage" class="card-status-pill">名片卡遮罩 {{ cardBgMask }}%</span>
            <span v-if="bgImage" class="card-status-pill">整页背景已设</span>
            <span v-if="hiddenFieldLabels.length" class="card-status-pill off">
              已隐藏：{{ hiddenFieldLabels.join(' / ') }}
            </span>
            <span v-else class="card-status-pill">信息全显示</span>
            <span v-if="showPosterCard === false" class="card-status-pill off">
              已隐藏：生成名片海报
            </span>
          </div>
          <div class="pane-hint">预览窗按 375×812 真机比例显示；切换右侧选项即可换图，点页签右上角的「保存本页」才会生效。展示信息在「内容与展示」页签调整。</div>
        </div>
      </aside>

      <!-- ===== 两步选择：先定布局，再叠颜色 ===== -->
      <section class="picker-pane">
        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">1</span>
            <div>
              <h4>整体风格</h4>
              <p>决定首页四个模块怎么排：分类列数、精选大图、服务卡密度、封面高度与圆角。</p>
            </div>
          </div>
          <div class="option-grid">
            <div
              v-for="t in styleTemplates"
              :key="t.id"
              class="option-card"
              :class="{ selected: styleId === t.id, locked: isStyleLocked(t) }"
              @click="pickStyle(t)"
            >
              <span class="option-swatch" :style="{ background: t.previewPrimary }" />
              <div class="option-body">
                <div class="option-name">
                  {{ t.name }}
                  <el-tag v-if="t.advanced" size="small" type="warning" class="adv-tag">高级</el-tag>
                </div>
                <div class="option-desc">{{ t.description }}</div>
                <div v-if="isStyleLocked(t)" class="theme-lock">未开通 · 暂不可选</div>
              </div>
            </div>
          </div>
        </div>

        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">2</span>
            <div>
              <h4>品牌配色</h4>
              <p>在所选风格之上只替换主色，版式沿用该风格；11 档颜色在任意风格下都能选，用于对齐企业自有 VI 主色。</p>
            </div>
          </div>
          <!-- P5：树形归属已废止。4 款风格都能叠加全部 10 款色系，色板在四款上完全一致；
               这里只保留「清单没下发」的升级提示，不再按风格禁用，也不在切风格时
               清空色系——那会让客户刚对齐好的 VI 主色无声消失。 -->
          <div v-if="!brandTemplates.length" class="step-disabled">
            当前服务端版本未提供品牌配色清单，请升级服务端后再使用。
          </div>
          <div class="color-grid">
            <div
              class="color-option"
              :class="{ selected: brandColorId === null }"
              @click="pickBrand(null)"
            >
              <span class="color-swatch" :style="{ background: defaultPrimary }" />
              <span>默认色</span>
            </div>
            <div
              v-for="t in brandTemplates"
              :key="t.id"
              class="color-option"
              :class="{
                selected: brandColorId === t.id,
                locked: isBrandLocked(t),
              }"
              @click="pickBrand(t)"
            >
              <span class="color-swatch" :style="{ background: t.previewPrimary }" />
              <span>{{ t.name }}</span>
              <el-tag v-if="t.advanced" size="small" type="warning" class="adv-tag">高级</el-tag>
            </div>
          </div>
        </div>

        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">3</span>
            <div>
              <h4>顶部主色浓度</h4>
              <p>控制首页顶部品牌主色的深浅：100% 为原色（最还原设计稿），调低更柔和。拖动滑杆，左侧预览实时变化。</p>
            </div>
          </div>
          <div class="strength-row">
            <el-slider v-model="bgGradientStrength" :min="0" :max="100" :step="5" style="flex: 1" />
            <span class="strength-val">{{ bgGradientStrength }}%</span>
          </div>
          <div class="strength-hint">
            仅在未设置首页背景图时生效（设了背景图时顶部渐变被整幅盖住）；顶栏文字会随浓度自动切换深浅以保证可读。
            此处选择随「保存本页」一起生效，与背景设置互不覆盖。
          </div>
        </div>

        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">4</span>
            <div>
              <h4>模块变体</h4>
              <p>三套预设是独立于整体风格的成套版式，一键套用即刻换一套观感；也可逐模块借用整体风格版式微调，品牌配色不变。</p>
            </div>
          </div>
          <!-- 整套预设一键套用：白名单与预设组合都来自后端合同层，端上不硬编码。
               选中预设只是把它的 variants 展开进 layoutVariants，与逐模块选择完全等价，
               仍走同一次「保存本页」。 -->
          <div v-if="applyablePresets.length" class="preset-apply">
            <div class="preset-apply-head">
              <span class="preset-apply-head-left">
                <span class="preset-apply-title">整套预设一键套用</span>
                <span class="preset-status">{{ presetStatusText }}</span>
              </span>
              <!-- 清空覆盖放在标题行右侧，不再单独占卡片下方一整行 -->
              <button v-if="hasVariants" type="button" class="preset-clear" @click="clearVariants">
                跟随整体风格（清空模块覆盖）
              </button>
            </div>
            <div class="preset-grid">
              <button
                v-for="p in applyablePresets"
                :key="p.id"
                type="button"
                class="preset-card"
                :class="{ selected: currentPresetId === p.id }"
                @click="applyPreset(p)"
              >
                <span class="preset-card-head">
                  <span class="preset-name">{{ p.name }}</span>
                  <span v-if="currentPresetId === p.id" class="preset-check">已套用</span>
                </span>
                <span class="preset-desc">{{ p.description }}</span>
                <span class="preset-tags">
                  <span v-for="(v, m) in p.variants" :key="m" class="preset-tag">
                    <em>{{ MODULE_SHORT[m] || m }}</em>{{ VARIANT_LABELS[v] || v }}
                  </span>
                </span>
              </button>
            </div>
          </div>
          <!-- 白名单由后端合同层下发，端上不硬编码；拉不到时留空并说明，
               不影响前 3 步保存。选中的组合只收录「非 default」覆盖项。 -->
          <div v-if="!variantDefs.length" class="step-disabled">
            当前服务端版本未提供模块变体清单，所有模块沿用整体风格；升级服务端后可逐模块选择。
          </div>
          <div v-else class="variant-grid">
            <div v-for="def in variantDefs" :key="def.module" class="variant-row">
              <span class="variant-module">{{ MODULE_LABELS[def.module] || def.module }}</span>
              <el-select
                class="variant-select"
                :model-value="variantOf(def.module)"
                @update:model-value="setVariant(def.module, $event)"
              >
                <el-option
                  v-for="v in def.variants"
                  :key="v"
                  :label="VARIANT_LABELS[v] || v"
                  :value="v"
                />
              </el-select>
            </div>
          </div>
          <div class="strength-hint">
            变体只换模块版式、不换颜色；选了变体会自动切到左侧「实时变体」预览即时看版式变化，
            但它是同规则复刻的示意，最终观感请以真机验收为准。
          </div>
        </div>

        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">5</span>
            <div>
              <h4>背景</h4>
              <p>两处背景互不影响：整页背景铺满整个名片页（含顶部），名片卡背景只铺在名片卡里。只改背景，不改版式与品牌配色。</p>
            </div>
          </div>

          <!-- 整页背景：原在「内容与展示」页签，归到外观页与名片卡背景同区——
               两者都是「长什么样」的视觉底图，放一起才不会出现「改个背景要回另一页」。
               命名刻意写清铺满范围，避免与只铺在卡片里的名片卡背景混淆。 -->
          <div class="bg-sub page-bg">
            <div class="bg-sub-title">整页背景（铺满名片页）</div>
            <div class="page-bg-field">
              <UploadField
                v-model="bgImage"
                library-type="background"
                :multiple="false"
                tip="建议竖幅 750×1334 以上，JPG/PNG，≤10MB"
              />
            </div>
            <div class="strength-hint">
              从素材库「背景」分类可直接选用内置高端商务背景；留空则保持小程序默认底色。
            </div>
            <template v-if="bgImage">
              <div class="strength-row">
                <span class="strength-label">遮罩浓度</span>
                <el-slider v-model="bgMask" :min="0" :max="100" :step="5" style="flex: 1" />
                <span class="strength-val">{{ bgMask }}%</span>
              </div>
              <div class="strength-hint">
                数值就是黑色遮罩的不透明度：0% 为原图、25% 为叠一层 25% 不透明的黑、100% 全黑。
                背景图较花时调高可压暗，保证白色卡片与文字清晰可读；它不改变图片本身，只改变上面这层黑。
              </div>
              <div class="bg-preview-row">
                <!-- 按真机首页版式复刻的示意：背景铺满含顶部，黑遮罩夹在背景与卡片之间。
                     只放中性占位内容，不含任何真实企业资料；不是真机截图，最终以真机为准。
                     点击整块可放大看原图（遮罩会压暗细节）。 -->
                <div class="bg-preview clickable" @click="bgViewer = true">
                  <img class="bg-preview-img" :src="bgImage" alt="背景预览" />
                  <div class="bg-preview-mask" :style="{ opacity: bgMask / 100 }" />
                  <div class="bp-ui">
                    <div class="bp-nav">
                      <span class="bp-me"><i class="bp-me-icon" />我的</span>
                      <span class="bp-name">企业简称</span>
                    </div>
                    <div class="bp-card bp-person">
                      <i class="bp-avatar" />
                      <span class="bp-person-lines"><i /><i /><i /></span>
                    </div>
                    <div class="bp-video"><i class="bp-play" /></div>
                    <div class="bp-card bp-block">
                      <span class="bp-sec-title">经典业绩</span>
                      <span class="bp-grid"><i v-for="n in 4" :key="n" /></span>
                    </div>
                    <div class="bp-card bp-block">
                      <span class="bp-sec-title">业务服务</span>
                      <span class="bp-grid"><i v-for="n in 4" :key="n" /></span>
                    </div>
                    <div class="bp-actions"><span>一键拨号</span><span>存入通讯录</span></div>
                  </div>
                </div>
                <div class="bg-preview-side">
                  <div class="strength-hint">
                    按真机首页版式绘制的示意图（非真机截图）；背景含顶部整幅铺满，卡片浮在遮罩之上。
                    拖动遮罩浓度可即时看深浅变化；点预览可放大看原图。
                  </div>
                  <el-button link type="primary" @click="clearBg">清除背景</el-button>
                </div>
              </div>
            </template>
          </div>

          <div class="bg-sub card-bg">
            <div class="bg-sub-title">名片卡背景（只铺在卡片里）</div>
            <div v-if="cardBgList.length" class="bg-strip">
              <button
                type="button"
                class="bg-thumb bg-thumb-none"
                :class="{ selected: !cardBgImage }"
                @click="pickCardBg('')"
              >无背景</button>
              <button
                v-for="it in cardBgList"
                :key="it.id"
                type="button"
                class="bg-thumb"
                :class="{ selected: cardBgImage === libraryFileUrl(it.file) }"
                :title="it.name"
                @click="pickCardBg(libraryFileUrl(it.file))"
              >
                <img :src="libraryFileUrl(it.thumb)" :alt="it.name" loading="lazy" />
              </button>
            </div>
            <div v-else class="step-disabled">
              当前服务端版本未提供名片卡背景素材，升级服务端后可选；也可保持不选，名片卡仍是白底。
            </div>
            <div v-if="cardBgImage" class="strength-row">
              <span class="strength-label">遮罩浓度</span>
              <el-slider v-model="cardBgMask" :min="0" :max="100" :step="5" style="flex: 1" />
              <span class="strength-val">{{ cardBgMask }}%</span>
            </div>
            <div class="strength-hint">
              遮罩是背景图上叠的黑色蒙层：调高背景更暗、白字更清晰；调低纹理更透。选了背景会自动切到左侧「实时变体」预览。
            </div>
          </div>
        </div>

        <div class="picker-step">
          <div class="step-head">
            <span class="step-no">6</span>
            <div>
              <h4>分享设置（转发缩略图与标题）</h4>
              <p>员工把名片 / 企业门户转发到微信时展示的缩略图与聊天标题；不配置则沿用默认。</p>
            </div>
          </div>
          <div class="share-cover-field">
            <UploadField
              v-model="shareCover"
              library-type="background"
              :multiple="false"
              tip="建议 5:4 横幅（如 750×600），JPG/PNG，≤10MB"
            />
          </div>
          <div class="strength-hint">
            分享封面只影响「转发给朋友 / 群」时的缩略图，不改名片页本身；配置后对全部员工生效，员工自选样式不覆盖它。
          </div>
          <div class="share-title-field">
            <div class="share-title-label">转发标题模板</div>
            <el-input
              v-model="shareTitleTemplate"
              maxlength="60"
              show-word-limit
              :placeholder="shareTitlePlaceholder"
              class="share-title-input"
            />
            <div class="strength-hint">
              可用占位符：<code v-pre>{{name}}</code> 姓名、<code v-pre>{{title}}</code> 职位、<code v-pre>{{company}}</code>
              企业简称（无简称时用全称）。留空使用默认模板；某个字段为空时会自动去掉旁边多余的分隔符。
              企业门户页 / 团队成员页没有员工上下文，模板里只替换企业名。
            </div>
            <div class="share-title-preview">示例：{{ shareTitlePreview }}</div>
          </div>
        </div>
      </section>
    </div>

    <!-- 查看大图：用组件内 fixed 浮层而不是 Teleport，单测可直接断言，
         position:fixed 也不受 .theme-card 的 overflow:hidden 裁剪。
         点遮罩空白处或「关闭」都能收起，图片本身用 contain 不裁切。 -->
    <div v-if="zoomId" class="preview-zoom" @click.self="closeZoom">
      <div class="zoom-panel">
        <div class="zoom-head">
          <span class="zoom-title">{{ zoomName }} · 首页风格示意</span>
          <span class="zoom-note">风格示意 · 非真机截图</span>
          <el-button size="small" @click="closeZoom">关闭</el-button>
        </div>
        <div class="zoom-scroll">
          <div class="shot-wrap">
            <img class="zoom-shot" :src="fullUrl(zoomId)" :alt="zoomName + ' 小程序首页预览大图'" />
            <svg
              class="strength-veil"
              :style="{ height: '100%' }"
              :viewBox="veilViewBox"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <defs>
                <mask id="wc-veil-mask-zoom" maskUnits="userSpaceOnUse" x="0" y="0" width="375" :height="canvasHeight">
                  <image :href="maskUrl(styleId)" x="0" y="0" width="375" :height="canvasHeight" />
                </mask>
              </defs>
              <rect
                x="0" y="0" width="375" :height="canvasHeight"
                fill="#fff" :fill-opacity="veilAlpha" mask="url(#wc-veil-mask-zoom)"
              />
              <template v-if="navTitleOnLight">
                <rect x="126" y="31" width="123" height="32" :fill="veilBgColor" />
                <text
                  x="187.5" y="47" text-anchor="middle" dominant-baseline="central"
                  font-size="14" font-weight="700" fill="#333"
                >{{ PREVIEW_SHORT_NAME }}</text>
              </template>
            </svg>
          </div>
        </div>
      </div>
    </div>

    <!-- 整页背景原图查看器：点第 5 步的效果预览块打开（遮罩会压暗细节，看原图用） -->
    <ImageViewer v-if="bgViewer && bgImage" :url-list="[bgImage]" @close="bgViewer = false" />
  </el-card>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref, computed, watch, onMounted } from 'vue'
import { getHomeLayout, saveHomeLayout, type ThemeTemplate } from '@/api/content'
import { getStylePresets, type StylePreset } from '@/api/stylePresets'
// 模块变体实时预览：静态 PNG 只作封面，改动变体后在 iframe 里用同一套
// token / 布局 / .mv-* 规则实时拼装，不叉乘出图（设计 §14.6）。
import { buildLivePreviewHtml, liveCanvasHeight } from '@/utils/themeLivePreview'
import { listLibrary, libraryFileUrl, type LibraryItem } from '@/api/assets'
// 画布高度直接读生成脚本的产物：换素材 / 改布局后 manifest 会重写，
// 组件跟着变，不必再手工同步一份硬编码常量（2026-11-18 换服务图时踩过）。
import previewManifest from '@/assets/theme-previews/manifest.json'
import UploadField from '@/components/UploadField.vue'
import ImageViewer from '@/components/ImageViewer.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：实时预览默认收起，点「实时预览」以全屏浮层打开，边选边看。
const { isPhone } = useBreakpoint()
const previewOpen = ref(false)

// embedded=true：被「小程序设置」页签内嵌时不再重复自己的标题（当前仅用于约定，
// 标题行与操作按钮已上移到父组件「小程序设置」的页签切换栏，本组件不再自行渲染）。
defineProps<{ embedded?: boolean }>()

// P5 两轴真值与后端 internal/mptemplate 一致：任意风格 × 任意已知色系都合法，
// 色系不再隶属于某个风格。后端直接下发 styleId / brandColorId 两轴，存储真值唯一
// （0043 已删除 template_id 兼容派生列，端上旧缓存经小程序 splitTheme 零迁移读取）。
const DEFAULT_STYLE = 'default'
const FALLBACK_PRIMARY = '#1a8cff'
const FALLBACK_SOFT = '#e8f1fb'

const loading = ref(false)
const saving = ref(false)
const styleId = ref(DEFAULT_STYLE)
const brandColorId = ref<string | null>(null)
// 顶部主色浓度 0~100（默认 100=原色，存量零突变）。用 ?? 而非 ||：用户滑到 0 时
// 必须保留 0，|| 会把 0 误判成缺省、偷偷弹回 100。
const bgGradientStrength = ref(100)
// 已保存的浓度：与两轴一样，「未保存时不能显示使用中」把浓度也算进去。
const savedBgGradientStrength = ref(100)

// 顶部使用说明默认收起，第一屏直接呈现预览与四步配置
const guideOpen = ref(false)

// ===== 风格系统 v2 第 2 期：单模块变体选择 =====
// 白名单不硬编码，读后端合同层；中文名只用于展示（不参与校验，校验在后端）。
const variantDefs = ref<{ module: string; variants: string[] }[]>([])
const hasVariants = computed(() => Object.keys(layoutVariants.value).length > 0)
const presets = ref<StylePreset[]>([])
// 可一键套用的成套预设：兼容预设（legacyStyleId 非空、variants 空）不是新组合，
// 它的语义是「清空覆盖、沿用旧版式」，由下面的「跟随整体风格」按钮承接。
const applyablePresets = computed(() =>
  presets.value.filter((p) => !p.legacyStyleId && Object.keys(p.variants || {}).length > 0)
)
function sameVariantMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => a[k] === b[k])
}
// 当前组合与某套预设完全一致才高亮；逐模块改过任何一项就退回「自定义」，
// 否则界面会误导管理员以为整套预设仍然生效。
const currentPresetId = computed(
  () => applyablePresets.value.find((p) => sameVariantMap(layoutVariants.value, p.variants || {}))?.id || ''
)
const presetStatusText = computed(() => {
  const hit = applyablePresets.value.find((p) => p.id === currentPresetId.value)
  if (hit) return `已套用：${hit.name}`
  return hasVariants.value ? '自定义（已逐模块微调）' : '跟随整体风格'
})
function applyPreset(p: StylePreset): void {
  layoutVariants.value = { ...(p.variants || {}) }
  previewMode.value = 'live'
}
function clearVariants(): void {
  layoutVariants.value = {}
  previewMode.value = hasLiveOverrides() ? 'live' : 'cover'
}

// ===== 0095：名片卡背景（横滑素材） + 整页背景（从「内容与展示」页签迁来） =====
// 背景素材走内置素材库 cardbg 分类（后端内嵌、公开只读）：列表项直接存
// /api/assets/file/cardbgs/xxx.jpg，不经上传存储，任何部署形态都能加载。
const cardBgImage = ref('')
const savedCardBgImage = ref('')
const cardBgMask = ref(40)
const savedCardBgMask = ref(40)
const cardBgList = ref<LibraryItem[]>([])
function pickCardBg(url: string): void {
  cardBgImage.value = url
}

// 整页背景：原在「内容与展示」页签（HomeLayout），2026-12-28 起归外观页与名片卡背景同区——
// 两处都是「长什么样」的底图，分在两页才是重复配置的根源。bgImage 空串 = 不设背景；
// bgMask 0~100 为黑色遮罩不透明度（0 = 原图）。后端 PUT 是指针语义，不提交的字段保持原值。
const bgImage = ref('')
const savedBgImage = ref('')
const bgMask = ref(0)
const savedBgMask = ref(0)
// 整页背景原图全屏查看器（点击效果预览块打开）
const bgViewer = ref(false)
function clearBg(): void {
  bgImage.value = ''
  bgMask.value = 0
}

// 0096：分享封面（转发缩略图）
const shareCover = ref('')
const savedShareCover = ref('')
// 0116：转发标题模板（空串 = 端上用内置默认模板「姓名 · 职位 | 企业简称」）
const shareTitleTemplate = ref('')
const savedShareTitleTemplate = ref('')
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
type FieldKey =
  | 'showCompanyNameOnCard'
  | 'showCaseButton'
  | 'showContactPhone'
  | 'showContactLandline'
  | 'showContactEmail'
  | 'showContactAddress'
// 展示信息：**唯一可编辑入口在「内容与展示」页签（HomeLayout）**，本页只读回显，
// 用于实时预览里画出隐藏效果、以及预览区底部状态条提示「已隐藏：…」。
// 这里刻意不再放可点 chips、save() 也不提交这 6 个字段：两页都能改时，任一边全量
// 保存都会把另一边刚改的值覆盖回去，必须靠跨页 refresh 互救（2026-12-28 用户反馈
// 两页重复配置后收敛为「只有一处能改」）。
const FIELD_CHIPS: { key: FieldKey; label: string }[] = [
  { key: 'showCompanyNameOnCard', label: '公司名' },
  { key: 'showCaseButton', label: '案例按钮' },
  { key: 'showContactPhone', label: '手机' },
  { key: 'showContactLandline', label: '座机' },
  { key: 'showContactEmail', label: '邮箱' },
  { key: 'showContactAddress', label: '地址' },
]
function allFieldsOn(): Record<FieldKey, boolean> {
  return {
    showCompanyNameOnCard: true,
    showCaseButton: true,
    showContactPhone: true,
    showContactLandline: true,
    showContactEmail: true,
    showContactAddress: true,
  }
}
const showFields = ref<Record<FieldKey, boolean>>(allFieldsOn())
// 0108：名片首页「生成名片海报」卡片显隐（唯一编辑入口在「内容与展示」页，本页只读回显）
const showPosterCard = ref(true)
// 预览区底部状态条：把当前名片卡背景名与隐藏字段直接写出来，不用回右侧翻步骤
const cardBgName = computed(() => {
  if (!cardBgImage.value) return '无背景'
  const hit = cardBgList.value.find((it) => libraryFileUrl(it.file) === cardBgImage.value)
  return hit?.name || '自定义背景'
})
const hiddenFieldLabels = computed(() =>
  FIELD_CHIPS.filter((c) => showFields.value[c.key] === false).map((c) => c.label)
)
/** 实时预览是否需要接管：有变体 / 有背景 / 有隐藏字段 / 关掉海报卡片，静态封面画不出这些差异 */
function hasLiveOverrides(): boolean {
  return (
    Object.keys(layoutVariants.value).length > 0 ||
    !!cardBgImage.value ||
    showPosterCard.value === false ||
    FIELD_CHIPS.some((c) => showFields.value[c.key] === false)
  )
}
function syncPreviewMode(): void {
  previewMode.value = hasLiveOverrides() ? 'live' : 'cover'
}
watch(
  [cardBgImage, cardBgMask, showFields],
  () => {
    // 背景 / 显隐一改，静态封面 PNG 就与当前配置不一致了，自动切实时预览；
    // 全部改回默认（无背景、无隐藏、无变体）再回静态封面。
    syncPreviewMode()
  },
  { deep: true }
)
const MODULE_LABELS: Record<string, string> = {
  hero: '顶部名片卡', profile: '公司简介', achievements: '经典业绩', services: '业务服务', lead: '留资入口',
}
// 预设卡片里的模块短标签：四列两行对齐，比整段描述更易扫读
const MODULE_SHORT: Record<string, string> = {
  hero: '名片', profile: '简介', achievements: '业绩', services: '服务', lead: '留资',
}
const VARIANT_LABELS: Record<string, string> = {
  default: '跟随整体风格',
  // 复用整体风格的单模块变体（逐模块微调用）
  badge: '工牌单栏', portrait: '竖版居中', sidebar: '左色块侧栏',
  split: '左右分栏', cover: '居中大封面', compact: '左图右文',
  grid: '紧凑网格', horizontal: '横向大卡', featured: '精选卡片',
  'icon-grid': '方角图标', list: '宽松排列', cards: '卡片阴影',
  // 三套自有版式族（整套预设一键套用，与整体风格不重复）
  magazine: '杂志封面', directory: '商务名录', gallery: '画廊展陈',
}
// 当前生效的模块变体组合：缺省空 = 全部跟随整体风格；只收录非 default 的覆盖项。
const layoutVariants = ref<Record<string, string>>({})
const savedLayoutVariants = ref<Record<string, string>>({})
/** 某模块当前选中的变体（未覆盖 = default）。 */
function variantOf(module: string): string {
  return layoutVariants.value[module] || 'default'
}
/** 切换某模块变体：选 default 即从组合里删掉该项（回到跟随整体风格）。 */
function setVariant(module: string, variant: string): void {
  const next = { ...layoutVariants.value }
  if (variant === 'default' || !variant) delete next[module]
  else next[module] = variant
  layoutVariants.value = next
  // 选到非默认变体时自动切到实时预览：静态封面画不出变体，不切会让客户
  // 以为「选了没反应」（静默失败）。全部回到 default 时，若还选了背景或
  // 隐藏了字段，仍必须留在实时预览，只有全部为默认才回静态封面。
  syncPreviewMode()
}

// ===== 预览模式：静态封面（风格×色系 PNG） / 实时变体（iframe 同源渲染） =====
// cover 是默认，保证未选变体的客户看到的仍是逐像素复刻的静态图；
// 只有真正选了变体才走 live，且可随时切回封面做对比。
type PreviewMode = 'cover' | 'live'
const previewMode = ref<PreviewMode>('cover')
// srcdoc 只在 live 模式下算：静态图模式下不生成，避免无谓的 iframe 解析。
const liveHtml = computed(() =>
  previewMode.value === 'live'
    ? buildLivePreviewHtml({
        styleId: styleId.value,
        brandColorId: brandColorId.value,
        variants: layoutVariants.value,
        baseUrl: import.meta.env.BASE_URL,
        cardBgImage: cardBgImage.value,
        cardBgMask: cardBgMask.value,
        fields: showFields.value,
        layout: { showPosterCard: showPosterCard.value },
      })
    : ''
)
// 画布按 375px 设计，预览窗口约 278px 宽：用 zoom 等比缩小整张 iframe，
// 保持绝对定位底栏的比例不变。
// 高度不能只用 manifest 的「整体风格静态画布高」：模块变体会重排整页高度，
// 套用后可能出现「内容超出画布被裁掉、底栏压住业务服务图标」（杂志封面 / 画廊展陈）
// 或「内容很短、底栏上方留大片空白」（商务名录）。iframe 加载后按真实板块底边
// 自适应收口，任何单模块微调与跨族组合都能装下且不留空。
const LIVE_ZOOM = 278 / 375
const measuredLiveHeight = ref(0)
watch(liveHtml, () => { measuredLiveHeight.value = 0 })
function onLiveFrameLoad(e: Event): void {
  const frame = e.target as HTMLIFrameElement | null
  const doc = frame?.contentDocument
  if (!doc) return
  const blocks = [...doc.querySelectorAll('.card, .section')]
  if (!blocks.length) return
  const bottom = Math.max(...blocks.map((el) => el.getBoundingClientRect().bottom))
  // 与静态出图模板同口径：最后板块下留 12px + 底栏 60px + 画布底部留白 20px
  const height = Math.ceil(bottom + 12 + 60 + 20)
  doc.documentElement.style.height = `${height}px`
  doc.body.style.height = `${height}px`
  const phone = doc.querySelector('.phone') as HTMLElement | null
  if (phone) phone.style.height = `${height}px`
  measuredLiveHeight.value = height
}
const liveFrameStyle = computed(() => ({
  width: '375px',
  height: `${measuredLiveHeight.value || liveCanvasHeight(styleId.value)}px`,
  zoom: String(LIVE_ZOOM),
}))

// 预览遮罩：静态 PNG 是 100% 原色出图，按「背景遮罩图」叠白色 alpha=(1-浓度) 混淡。
// 遮罩图由 scripts/gen_theme_previews.py 与预览图同尺寸出图：白 = 受浓度影响的背景，
// 黑 = 卡片 / 照片 / 控件（逐像素排除），42~48% 渐隐到黑以免冲淡 48% 的 soft 停靠点。
// 这样才能同时做到「顶栏与卡片外侧连续」和「卡片内文字完全不被冲淡」。
// 早期只盖到卡片顶 74px 的矩形遮罩会让卡片外侧仍是深蓝原色，出现硬分界
// （2026-11-17 用户实测反馈），不能回退。
//
// 各风格画布高度 = manifest.contentBottoms + 呼吸 20 + 底栏 60，
// 与预览图 / 遮罩图同尺寸，直接取生成脚本的 canvasByStyle（manifest 已按风格收口）。
// 由 MpTheme.spec.ts 读 manifest 反算对账，改高度必红。
const CANVAS_H: Record<string, number> = previewManifest.canvasByStyle
const canvasHeight = computed(() => CANVAS_H[styleId.value] ?? CANVAS_H.default)
const veilViewBox = computed(() => `0 0 375 ${canvasHeight.value}`)
const veilAlpha = computed(() => (100 - bgGradientStrength.value) / 100)
// 预览图里的公司名是烘焙进 PNG 的白字，浓度调低时会被遮罩冲淡到看不见；
// 真机在 bgGradientStrength<50 时把顶栏文字切成深色。这里在遮罩里按同一阈值重绘
// 公司名：<50 用不透明背景块盖住原白字 + 深色字，≥50 让 PNG 白字原样透出。
const navTitleOnLight = computed(() => bgGradientStrength.value < 50)
// 与 scripts/gen_theme_previews.py 的 PLACEHOLDER_TEXT.short_name 同步（MpTheme.spec 对账）。
const PREVIEW_SHORT_NAME = '示例企业'
// 背景块颜色 = 主色按浓度混白（与遮罩白层叠在原背景上的结果一致，避免可见色块边界）。
const veilBgColor = computed(() =>
  mixHex(currentPreviewPrimary.value, '#ffffff', veilAlpha.value)
)
function parseHex(h: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((h || '').trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function mixHex(a: string, b: string, t: number): string {
  const pa = parseHex(a)
  const pb = parseHex(b)
  if (!pa || !pb) return a
  const ch = (i: number) => Math.round(pa[i] * (1 - t) + pb[i] * t)
  return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`
}
// 「使用中」是后端已保存的组合，不是界面上刚点过的组合：未保存时不能显示使用中，
// 否则客户会以为已经生效。load 时记一次，save 成功后同步。
const savedStyleId = ref(DEFAULT_STYLE)
const savedBrandColorId = ref<string | null>(null)
const templates = ref<ThemeTemplate[]>([])
const templateEntitled = ref(true)

// 分组真值来自服务端下发的 series，不靠 id 前缀猜。旧后端（升级前的二进制）
// 不下发 series 时一律归入「整体风格」组，色系区给出升级提示，卡片不会凭空消失。
const styleTemplates = computed(() => templates.value.filter((t) => t.series !== 'brand'))
const brandTemplates = computed(() => templates.value.filter((t) => t.series === 'brand'))
const activeStyle = computed(() => styleTemplates.value.find((t) => t.id === styleId.value))
const activeBrand = computed(() => brandTemplates.value.find((t) => t.id === brandColorId.value))
// 「默认色」色卡要显示**当前风格**的默认主色，不是全局 default 的蓝色：
// 紧凑信息 + 默认色是深灰，画成蓝色会让客户以为自己点错了。
const defaultPrimary = computed(() => activeStyle.value?.previewPrimary || FALLBACK_PRIMARY)

// P5：44 个组合各有一张 PNG，文件名 <styleId>--<brandColorId 或 default>.png。
// 旧 12 款平铺模板 id 装不下 44 个组合，预览图必须按两轴组合命名，绝不能回退到旧 id。
function comboId(s: string, b: string | null): string {
  return `${s}--${b || 'default'}`
}
const currentId = computed(() => comboId(styleId.value, brandColorId.value))
const styleName = computed(() => activeStyle.value?.name || styleId.value)
const brandName = computed(() => {
  if (!brandColorId.value) return '默认色'
  return activeBrand.value?.name || brandColorId.value
})
// 组合名按 id 反解，不用「当前选中值」：大图浮层打开后切组合，标题必须跟着换。
function comboName(id: string): string {
  const [s, b] = id.split('--')
  const sn = styleTemplates.value.find((t) => t.id === s)?.name || s
  const bn = b === 'default'
    ? '默认色'
    : brandTemplates.value.find((t) => t.id === b)?.name || b
  return `${sn} ＋ ${bn}`
}
const currentName = computed(() => comboName(currentId.value))
const currentPreviewPrimary = computed(
  () => activeBrand.value?.previewPrimary || activeStyle.value?.previewPrimary || FALLBACK_PRIMARY
)
const currentPreviewSoft = computed(
  () => activeBrand.value?.previewSoft || activeStyle.value?.previewSoft || FALLBACK_SOFT
)
const isCurrentInUse = computed(
  () =>
    styleId.value === savedStyleId.value &&
    brandColorId.value === savedBrandColorId.value &&
    bgGradientStrength.value === savedBgGradientStrength.value &&
    JSON.stringify(layoutVariants.value) === JSON.stringify(savedLayoutVariants.value) &&
    bgImage.value === savedBgImage.value &&
    bgMask.value === savedBgMask.value &&
    cardBgImage.value === savedCardBgImage.value &&
    cardBgMask.value === savedCardBgMask.value &&
    shareCover.value === savedShareCover.value &&
    shareTitleTemplate.value === savedShareTitleTemplate.value
)

// 预览图是随前端版本发布的静态资源：加载失败时移除该张 <img>，露出底层示意。
// 用「id -> 失败」而不是一个全局开关，某一张图坏了不能把其余组合一起降级。
const failedPreviews = ref<Record<string, boolean>>({})

// public/ 下的文件由 Vite 原样拷到产物根目录；带 BASE_URL 前缀，部署到子路径时
// 不会误打到站点根下的 /theme-previews。encodeURIComponent 防 id 拼出非预期路径，
// 真出异常也就是这张图 404 → 走兜底，不会静默显示另一款模板的图。
//
// **一图两档**（scripts/gen_theme_previews.py 同时产出）：
//   · `<id>.thumb.png` 460px 宽、100~210KB —— 只给下面 230px 宽的卡片窗口用；
//   · `<id>.png`       750px 宽、0.8~1.8MB —— 只在「查看大图」浮层里才请求。
// 别把卡片也指到大图：切一次风格就要回源拉 1~2MB（本目录是 no-cache，每次真下），
// 而且 750×5144 的位图解码约 15MB 内存，老机器切风格会明显卡。这种退化不会报错，
// 只会「感觉有点慢」，所以两档必须分开，并由测试钉住谁用哪一档。
//
// **必须带 `?v=<构建戳>`**：这 36 张图的文件名是「风格--色系」组合键，不含内容 hash，
// 重出图后 URL 一个字都不变。不带版本号时，浏览器与 CDN 会按各自的默认静态缓存
// （线上实测 Cloudflare 给的是 `max-age=14400`）继续喂旧图——管理员在后台切风格 / 色系，
// 看到的却是上一版的版式，而 Network 里全是 200、控制台一个错都没有（典型静默失败，
// 2026-11-12 线上真实反馈「切换风格预览图看不到变化，是不是发布文件不全」即此因，
// 排查结论是文件齐全、字节数与本地一致，纯粹是被缓存住了）。
function previewAssetUrl(id: string, thumb: boolean): string {
  const suffix = thumb ? '.thumb' : ''
  return `${import.meta.env.BASE_URL}theme-previews/${encodeURIComponent(id)}${suffix}.png?v=${__APP_BUILD__}`
}
const thumbUrl = (id: string) => previewAssetUrl(id, true)
const fullUrl = (id: string) => previewAssetUrl(id, false)
// 背景遮罩按风格共用（布局相同、颜色无关），必须与预览图同版同缓存戳：
// 换了布局而遮罩还停在旧图，白层会盖到卡片上，正好复现「卡片被冲淡」。
const maskUrl = (sid: string) =>
  `${import.meta.env.BASE_URL}theme-previews/masks/${encodeURIComponent(sid)}.png?v=${__APP_BUILD__}`

function onPreviewError(id: string) {
  failedPreviews.value = { ...failedPreviews.value, [id]: true }
  // 缩略图都取不到，说明这一款根本没出图，别让浮层停在一片空白上。
  // （大图走的是另一个 URL，但缺的是同一款组合，一起收掉才对。）
  if (zoomId.value === id) zoomId.value = ''
}

// 查看大图只改一个 id，不复制图片数据；关闭时一并清掉，避免下次打开闪出上一款。
const zoomId = ref('')
const zoomName = computed(() => (zoomId.value ? comboName(zoomId.value) : ''))
function openZoom(id: string) {
  zoomId.value = id
}
function closeZoom() {
  zoomId.value = ''
}

// 未开通授权时禁止「新选」高级款；但**当前已在用**的那一款不能锁——
// 授权到期后客户仍要能带着它保存别处设置，或主动切回经典蓝（后端同值放行）。
function isStyleLocked(t: ThemeTemplate): boolean {
  return t.advanced && !templateEntitled.value && t.id !== styleId.value
}
function isBrandLocked(t: ThemeTemplate): boolean {
  return t.advanced && !templateEntitled.value && t.id !== brandColorId.value
}

function pickStyle(t: ThemeTemplate) {
  if (isStyleLocked(t)) return
  styleId.value = t.id
  // P5：切风格**保留**已选色系。风格只换布局、统一色板在四款上取值一致，
  // 没有理由把客户刚对齐好的 VI 主色清掉；后端也早已放开跨风格组合。
  syncZoom()
}

function pickBrand(t: ThemeTemplate | null) {
  if (t && isBrandLocked(t)) return
  brandColorId.value = t ? t.id : null
  syncZoom()
}

// 大图浮层也是「预览显示区」的一部分：开着浮层时切风格 / 色系，图必须跟着换，
// 否则客户以为自己放大看的还是刚选中的那一款，是没人报错的静默错位。
function syncZoom() {
  if (zoomId.value) zoomId.value = currentId.value
}

// 后端直接下发 styleId / brandColorId 两轴（0043 已删除 template_id 兼容派生列），
// load 只需原样读两轴，不再需要单列 id 反推。
async function load() {
  loading.value = true
  // 「重新加载」也该给预览图一次重试机会：例如刚补上漏生成的 PNG，
  // 或上一轮只是临时网络抖动，不能让客户一直停在示意图上。
  failedPreviews.value = {}
  zoomId.value = ''
  try {
    const d = await getHomeLayout()
    templates.value = Array.isArray(d?.templates) ? d.templates : []
    templateEntitled.value = d?.templateEntitled !== false
    // 后端直接下发两轴：styleId 缺省回 default，brandColorId 缺失回 null（用风格默认色）。
    styleId.value = d?.styleId || DEFAULT_STYLE
    brandColorId.value = d?.brandColorId || null
    bgGradientStrength.value = d?.bgGradientStrength ?? 100
    // 模块变体：后端已按白名单解析，端上只留非 default 的覆盖项（default 不单独存）。
    const rawVariants = d?.layoutVariants || {}
    const cleaned: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawVariants)) {
      if (v && v !== 'default') cleaned[k] = v
    }
    layoutVariants.value = cleaned
    // 0095：名片卡背景。旧后端不下发 → 空串 / 40（零突变）。
    cardBgImage.value = d?.cardBgImage || ''
    cardBgMask.value = d?.cardBgMask ?? 40
    // 整页背景（原「内容与展示」页签迁来）：旧后端不下发 → 空串 / 0。
    bgImage.value = d?.bgImage || ''
    bgMask.value = d?.bgMask ?? 0
    // 展示信息只读回显（唯一可编辑入口在「内容与展示」页签）：用于实时预览与状态条提示，
    // 本页不编辑也不提交它们。
    const loadedFields = allFieldsOn()
    for (const c of FIELD_CHIPS) {
      loadedFields[c.key] = (d as any)?.[c.key] !== false
    }
    showFields.value = loadedFields
    // 0108：海报入口卡片（唯一编辑入口在「内容与展示」页，这里只读回显）
    showPosterCard.value = (d as any)?.showPosterCard !== false
    // 0096：分享封面（空串 = 未配置）。
    shareCover.value = d?.shareCover || ''
    // 0116：转发标题模板（空串 = 端上用内置默认模板）。
    shareTitleTemplate.value = d?.shareTitleTemplate || ''
    // 存量已存变体 / 背景 / 隐藏字段的企业打开页面应直接看到实时效果，而不是过期封面；
    // 都没有则回到静态封面（逐像素复刻，观感最稳）。
    previewMode.value = hasLiveOverrides() ? 'live' : 'cover'
    savedStyleId.value = styleId.value
    savedBrandColorId.value = brandColorId.value
    savedBgGradientStrength.value = bgGradientStrength.value
    savedLayoutVariants.value = { ...cleaned }
    savedBgImage.value = bgImage.value
    savedBgMask.value = bgMask.value
    savedCardBgImage.value = cardBgImage.value
    savedCardBgMask.value = cardBgMask.value
    savedShareCover.value = shareCover.value
    savedShareTitleTemplate.value = shareTitleTemplate.value
    // 名片卡背景素材清单（cardbg 分类，内置只读）：拉不到不影响其它配置保存。
    listLibrary({ type: 'cardbg', size: 60 })
      .then((res) => {
        cardBgList.value = res.data?.items || []
      })
      .catch(() => {
        /* 拦截器已提示：素材拉不到时背景选择区留空并说明，不影响其余步骤 */
      })
    // 白名单与 home-layout 并行拉：任一失败不拖垮另一半（各自 catch）。
    getStylePresets()
      .then((res) => {
        variantDefs.value = res.data?.variants || []
        presets.value = Array.isArray(res.data?.presets) ? res.data.presets : []
      })
      .catch(() => {
        /* 拦截器已提示：白名单拉不到时选择区留空，不影响两轴保存 */
      })
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  try {
    // 本页只提交「外观」维度：风格两轴 + 顶部浓度 + 模块变体 + 两处背景 + 分享封面。
    // 后端 PUT 是指针语义，未提供的字段保持原值——展示信息（6 个 show*）、板块顺序、
    // 留资入口、员工自助开关都归别的页面管，本页不提交，也就冲不掉它们。
    // brandColorId 为 null = 用该风格默认色，后端会写 NULL 而不是留下旧色系。
    await saveHomeLayout({
      styleId: styleId.value,
      brandColorId: brandColorId.value,
      bgGradientStrength: bgGradientStrength.value,
      // 模块变体组合（只含非 default 覆盖项）。空对象 = 清空覆盖，回到全局风格。
      layoutVariants: { ...layoutVariants.value },
      // 两处背景各自独立：整页背景（铺满名片页）与名片卡背景（只铺在卡片里）。
      bgImage: bgImage.value,
      bgMask: bgMask.value,
      cardBgImage: cardBgImage.value,
      cardBgMask: cardBgMask.value,
      // 0096：分享封面（转发缩略图）。
      shareCover: shareCover.value,
      // 0116：转发标题模板（空串 = 清空回端上默认模板）。
      shareTitleTemplate: shareTitleTemplate.value,
    })
    savedStyleId.value = styleId.value
    savedBrandColorId.value = brandColorId.value
    savedBgGradientStrength.value = bgGradientStrength.value
    savedLayoutVariants.value = { ...layoutVariants.value }
    savedBgImage.value = bgImage.value
    savedBgMask.value = bgMask.value
    savedCardBgImage.value = cardBgImage.value
    savedCardBgMask.value = cardBgMask.value
    savedShareCover.value = shareCover.value
    savedShareTitleTemplate.value = shareTitleTemplate.value
    ElMessage.success('已保存外观风格设置')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

// 只重读「内容与展示」页管的只读项（6 个展示信息开关 + 0108 海报卡片显隐），
// 供 MpSettings 在那一页保存成功后调用：lazy 页签已挂载过时不会重跑 load()，
// 不刷的话切回外观风格仍停留在旧静态封面，客户会以为关掉没生效。
// 刻意不调 load()——那会把本页还没保存的风格编辑一起冲掉。
async function refreshReadOnly() {
  try {
    const d = await getHomeLayout()
    const loadedFields = allFieldsOn()
    for (const c of FIELD_CHIPS) {
      loadedFields[c.key] = (d as any)?.[c.key] !== false
    }
    showFields.value = loadedFields
    showPosterCard.value = (d as any)?.showPosterCard !== false
    syncPreviewMode()
  } catch {
    /* 拦截器已提示；预览退回上一次的只读态，不影响本页保存 */
  }
}

// 操作按钮（重新加载 / 保存本页）已上移到父组件「小程序设置」的页签切换栏，
// 通过 ref 调用本组件暴露的 load / save；loading / saving / templates 一并暴露，
// 供父组件驱动按钮的 loading 与 disabled 态。
defineExpose({ load, save, refreshReadOnly, loading, saving, templates })

onMounted(load)
</script>

<style scoped>
/* 顶部使用说明：默认只留一条轻巧的折叠栏，展开时才有结构化说明 */
.guide-toggle {
  margin-bottom: 14px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #f8fafc;
  overflow: hidden;
}
.guide-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 14px;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.guide-btn:hover {
  background: #f1f5f9;
}
.guide-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.guide-hint {
  flex: 1;
  font-size: 12px;
  color: #909399;
}
.guide-arrow {
  font-size: 12px;
  color: #909399;
  transition: transform 0.15s;
}
.guide-arrow.open {
  transform: rotate(180deg);
}
.guide-body {
  padding: 4px 16px 12px;
  border-top: 1px solid #ebeef5;
  color: #606266;
  font-size: 12.5px;
  line-height: 1.75;
}
.guide-body h5 {
  margin: 10px 0 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: #303133;
}
.guide-body ol,
.guide-body ul {
  margin: 0;
  padding-left: 20px;
}
.guide-body li + li {
  margin-top: 3px;
}
.entitle-alert {
  margin-bottom: 16px;
}
/* 卡片外壳必须放开 overflow：el-card / el-card__body 默认带 hidden/auto，
   会把内部 .preview-pane 的 sticky 夹在「不滚动的卡片」里，导致向上滚动时
   预览图跟着整张卡片一起滚走。放开后 sticky 才相对真正滚动的 .admin-main 生效。
   与 MpSettings 的 .el-tabs__content 放开 overflow 配套，缺一不可。 */
.mp-theme-card {
  overflow: visible;
}
.mp-theme-card :deep(.el-card__body) {
  overflow: visible;
}
/* 左预览 / 右两步：预览区顶边吸顶，右侧选项再长也不用来回滚回去找图 */
.theme-workbench {
  display: flex;
  align-items: flex-start;
  gap: 24px;
}
.preview-pane {
  flex: none;
  width: 280px;
  position: sticky;
  /* 吸顶页签栏（.tabs-bar）可见高 45px，sticky 的 top 参照 .admin-main 内容区
     上沿（比顶栏低 16px，而 .tabs-bar top:-16px 正好贴顶栏底边），故让预览区
     顶边停在页签栏下方 8px：45 - 16 + 8 = 37px。 */
  top: calc(var(--tabs-bar-h, 45px) - 16px + 8px);
  /* 矮屏（如 1366×768）滚到页面底部时，sticky 会被 .theme-workbench 下沿顶上来：
     该下沿在视口底上方 37px（卡片 20px 内边距 + 页面 16px 内边距 + 1px 边框），
     而吸顶后的顶边在视口顶下方 113px，所以高度上限必须 ≤ 100vh - 150px，
     否则预览顶边会压到页签栏下面。超出高度由预览区自身滚动，手机窗口始终完整可见。 */
  max-height: calc(100vh - 150px);
  overflow-y: auto;
  z-index: 1;
}
.picker-pane {
  flex: 1;
  min-width: 0;
}
.pane-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.pane-title {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.pane-combo {
  font-size: 12px;
  color: #1a8cff;
}
/* 长图底部的白色操作栏紧贴预览窗口下缘：说明区若也是纯白，图内按钮会和
   「当前组合」文字连成一片，客户分不清哪部分属于示意图。浅灰底 + 边框给出硬分隔。 */
.pane-foot {
  margin-top: 10px;
  padding: 8px 10px;
  font-size: 12px;
  color: #606266;
  line-height: 1.6;
  background: #f8fafc;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}
.pane-combo-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.pane-hint {
  margin-top: 4px;
  font-size: 11px;
  color: #909399;
}
/* 预览区底部的名片卡状态条：背景 / 遮罩 / 隐藏字段，用可换行的小胶囊呈现 */
.card-status {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.card-status-pill {
  padding: 1px 7px;
  font-size: 11px;
  line-height: 18px;
  color: #606266;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 9px;
  white-space: nowrap;
}
.card-status-pill.off {
  color: #b26a00;
  background: #fff8e8;
  border-color: #f3d9a4;
}
/* 静态封面 / 实时变体切换 */
.preview-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.mode-btn {
  flex: none;
  font-size: 11px;
  line-height: 1.4;
  color: #606266;
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  padding: 2px 8px;
  cursor: pointer;
}
.mode-btn.active {
  color: #1a8cff;
  border-color: #1a8cff;
  background: #ecf5ff;
}
.mode-hint {
  font-size: 10px;
  color: #c0c4cc;
}
/* 实时变体 iframe：375px 画布由 inline zoom 等比缩到窗口宽；无边框，
   外层 .preview-scroll 负责滚动，和静态长图同一套滚动窗口。 */
.live-frame {
  display: block;
  border: 0;
  background: #fff;
  transform-origin: top left;
}
.current {
  font-size: 12px;
  color: #1a8cff;
}

/* 两步选择 */
.picker-step + .picker-step {
  margin-top: 28px;
}
.step-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid #ebeef5;
}
.step-no {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #1a8cff;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  text-align: center;
  line-height: 22px;
}
.step-head h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}
.step-head p {
  margin: 2px 0 0;
  font-size: 12px;
  color: #909399;
  line-height: 1.5;
}
.option-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 12px;
  margin-top: 12px;
}
.option-card {
  display: flex;
  gap: 10px;
  padding: 12px;
  border: 2px solid #e4e7ed;
  border-radius: 10px;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.option-card.selected {
  border-color: #1a8cff;
  box-shadow: 0 0 0 2px rgba(26, 140, 255, 0.14);
}
/* 未开通的款式降透明度，但仍保留文字说明——置灰不解释会让客户以为页面坏了 */
.option-card.locked {
  cursor: not-allowed;
  opacity: 0.62;
}
.option-swatch {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid rgba(0, 0, 0, 0.06);
}
.option-body {
  min-width: 0;
}
.option-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.adv-tag {
  transform: scale(0.9);
}
.option-desc {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.theme-lock {
  margin-top: 4px;
  font-size: 12px;
  color: #e6a23c;
}
.step-disabled {
  margin-top: 12px;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
  background: #f8fafc;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}
.color-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
}
.color-option {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  font-size: 13px;
  color: #303133;
  background: #fff;
  border: 2px solid #e4e7ed;
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.color-option.selected {
  border-color: #1a8cff;
  box-shadow: 0 0 0 2px rgba(26, 140, 255, 0.14);
}
.color-option.locked,
.color-option.disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.color-swatch {
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  border: 1px solid rgba(0, 0, 0, 0.06);
}

/* 顶部主色浓度（第 3 步） */
.strength-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
}
.strength-val {
  flex: none;
  width: 48px;
  text-align: right;
  font-size: 13px;
  color: #303133;
  font-variant-numeric: tabular-nums;
}
.strength-hint {
  margin-top: 8px;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
/* 背景（第 5 步）：两处背景同区上下排，各自有小标题，别让管理员分不清
   「铺满整页」与「只铺在名片卡里」。 */
.bg-sub + .bg-sub {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px dashed #e4e7ed;
}
.bg-sub-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.page-bg-field {
  margin-top: 10px;
}
/* 整页背景效果预览（从「内容与展示」页签原样迁来）：按真机首页版式复刻的中性占位示意图，
   左图右说明。尺寸与遮罩叠层逻辑保持不变，改尺寸前先看 HomeLayout 历史与
   MpTheme.spec 的 0095/整页背景用例。 */
.bg-preview-row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  margin-top: 12px;
}
.bg-preview-side {
  flex: 1;
  min-width: 0;
}
.bg-preview-side .strength-hint {
  margin-top: 0;
}
.bg-preview {
  position: relative;
  flex: none;
  width: 180px;
  height: 320px;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid #ebeef5;
  background: #f2f4f7;
}
.bg-preview.clickable {
  cursor: zoom-in;
}
.bg-preview-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.bg-preview-mask {
  position: absolute;
  inset: 0;
  background: #000;
}
.bp-ui {
  position: absolute;
  inset: 0;
}
.bp-nav {
  position: relative;
  height: 34px;
  padding: 8px 8px 0;
}
.bp-me {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  font-size: 9px;
  color: #333;
  background: rgba(255, 255, 255, 0.82);
  border-radius: 10px;
}
.bp-me-icon {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #409eff;
}
.bp-name {
  position: absolute;
  left: 0;
  right: 0;
  top: 9px;
  text-align: center;
  font-size: 10px;
  font-weight: 500;
  color: #fff;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.65);
}
.bp-card {
  margin: 5px 6px 0;
  padding: 6px 7px;
  background: rgba(255, 255, 255, 0.95);
  border-radius: 6px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
}
.bp-person {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  box-sizing: border-box;
}
.bp-avatar {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #d9e4f2;
}
.bp-person-lines {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bp-person-lines i {
  height: 4px;
  border-radius: 2px;
  background: #d7dce5;
}
.bp-person-lines i:nth-child(1) { width: 72%; }
.bp-person-lines i:nth-child(2) { width: 46%; }
.bp-person-lines i:nth-child(3) { width: 86%; }
.bp-video {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 74px;
  margin: 5px 6px 0;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
}
.bp-play {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #409eff;
  position: relative;
}
.bp-play::after {
  content: "";
  position: absolute;
  left: 9px;
  top: 6px;
  border-left: 7px solid #fff;
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
}
.bp-sec-title {
  display: block;
  width: 44px;
  height: 4px;
  margin-bottom: 5px;
  border-radius: 2px;
  background: #9fb4cc;
}
.bp-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
}
.bp-grid i {
  height: 20px;
  border-radius: 4px;
  background: #e6eef8;
  border: 1px solid #dce7f4;
}
.bp-actions {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 7px;
  display: flex;
  gap: 6px;
}
.bp-actions span {
  flex: 1;
  padding: 5px 0;
  text-align: center;
  font-size: 9px;
  border-radius: 12px;
  background: #fff;
  color: #606266;
  border: 1px solid #dcdfe6;
}
.bp-actions span:first-child {
  background: #409eff;
  color: #fff;
  border-color: #409eff;
}
/* 名片卡背景（第 5 步）：横滑缩略图，选中态与色彩/预设卡片同一套蓝框；
   缩略图按 750x520 横版裁切显示，避免竖图把条拉高。 */
.bg-strip {
  display: flex;
  gap: 10px;
  margin-top: 12px;
  padding-bottom: 4px;
  overflow-x: auto;
  scrollbar-width: thin;
}
.bg-thumb {
  flex: none;
  width: 96px;
  height: 64px;
  padding: 0;
  overflow: hidden;
  background: #fff;
  border: 2px solid #e4e7ed;
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.bg-thumb:hover {
  border-color: #8cc4ff;
}
.bg-thumb.selected {
  border-color: #1a8cff;
  box-shadow: 0 0 0 2px rgba(26, 140, 255, 0.14);
}
.bg-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.bg-thumb-none {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #606266;
  background: #f5f7fa;
}
.bg-thumb-none.selected {
  color: #1a8cff;
  background: #f4f9ff;
}
.strength-label {
  flex: none;
  font-size: 13px;
  color: #606266;
}
/* 模块变体（第 4 步）：每行一个模块 + 一个下拉，白名单来自后端合同层 */
.variant-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px 16px;
  margin-top: 12px;
}
.variant-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}
.variant-module {
  font-size: 13px;
  color: #303133;
}
.variant-select {
  width: 170px;
}
/* 整套预设一键套用（第 4 步）：展开成 layoutVariants 提交，与逐模块选择完全等价 */
.preset-apply {
  margin-top: 14px;
  padding: 14px;
  background: #f8fafc;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}
/* 标题 + 状态在左、清空覆盖按钮在右，同占一行；不另起一行，省出卡片下方空间 */
.preset-apply-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.preset-apply-head-left {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
}
.preset-apply-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.preset-status {
  display: inline-block;
  font-size: 11px;
  line-height: 18px;
  padding: 0 8px;
  color: #606266;
  background: #eef2f7;
  border-radius: 9px;
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.preset-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 7px;
  padding: 12px 13px;
  text-align: left;
  background: #fff;
  border: 1px solid #dfe5ec;
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}
.preset-card:hover {
  border-color: #8cc4ff;
}
.preset-card.selected {
  background: #f4f9ff;
  border-color: #1a8cff;
  box-shadow: 0 0 0 2px rgba(26, 140, 255, 0.12);
}
.preset-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 20px;
}
.preset-name {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.preset-check {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  padding: 0 6px;
  color: #fff;
  background: #1a8cff;
  border-radius: 3px;
}
.preset-desc {
  min-height: 32px;
  font-size: 11px;
  line-height: 1.45;
  color: #909399;
}
.preset-tags {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
  margin-top: auto;
}
.preset-tag {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 3px 6px;
  font-size: 11px;
  color: #606266;
  background: #f5f7fa;
  border-radius: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preset-tag em {
  flex: none;
  font-style: normal;
  font-weight: 600;
  color: #909399;
}
.preset-card.selected .preset-tag {
  background: #e8f3ff;
}
.preset-clear {
  flex: none;
  font-size: 12px;
  color: #606266;
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  padding: 5px 12px;
  cursor: pointer;
}
.preset-clear:hover {
  border-color: #8cc4ff;
  color: #1a8cff;
}
@media (max-width: 900px) {
  .preset-apply-head {
    flex-wrap: wrap;
  }
  .preset-grid {
    grid-template-columns: 1fr;
  }
}
/* 浓度遮罩（SVG）：铺满整张预览图，但白层按背景遮罩图取区域——白 = 背景（受浓度影响），
   黑 = 卡片 / 照片 / 控件（完全不动）。高度 100% 与图片同高，白层 fill-opacity = 1-浓度，
   浓度<50 时额外重绘深色公司名。绝不能退回「只盖到卡片顶的矩形」：那会让卡片外侧
   仍是原色深蓝，顶部却已混白，两者之间出现硬分界。
   pointer-events:none 让滚轮照常穿透到 .preview-scroll 滚动长图；
   z-index 压在 img 之上、但低于角标/查看大图按钮（它们 z-index 2/3）。 */
.strength-veil {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1;
  display: block;
  width: 100%;
  pointer-events: none;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}

/* 预览容器是**手机窗口**而非整张长图：按真机比例 375×812 显示（iPhone X 竖屏，
   对应 1:2.17），默认只露出约两屏高度，完整首页靠内部滚动查看——比把整张长图
   压扁在卡片里更贴近真机预览。比例必须落在手机竖屏范围（约 1:1.6 ~ 1:2.3），
   超出会被 theme.spec.ts 判红；退回 375/1210 长条也会变红。border-bottom 仍是
   「窗口到此结束」的硬边界。长图本身的画布高度由 gen_theme_previews.py 按风格
   实测收口，与窗口比例无关。 */
.theme-preview {
  position: relative;
  aspect-ratio: 375 / 812;
  overflow: hidden;
  border: 1px solid #dcdfe6;
  border-radius: 12px;
  border-bottom: 1px solid #dcdfe6;
}
/* 底层示意常驻：img 还在下载 / 404 / 新模板漏补图时都有内容；
   「示意图」角标让降级是可见的，不会没人报错就没人发现。 */
.preview-fallback {
  position: absolute;
  inset: 0;
  padding: 12px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}
.fallback-tag {
  position: absolute;
  right: 8px;
  bottom: 8px;
  font-size: 11px;
  color: #606266;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  padding: 1px 6px;
}
/* 长图滚动窗口：填满手机窗口，超出部分纵向滚动；overscroll-behavior 防止滚动
   穿透到页面。图按原始比例显示（height: auto），不会裁掉下半部，也不会压扁。 */
.preview-scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}
/* 图片与浓度遮罩的共同定位父级：高度由 img 撑开，遮罩 inset 跟随图片实际渲染高度，
   这样渐变的 12%/48% 停靠点正好落在图内顶部渐变的同一位置，滚动时一起移动。 */
.shot-wrap {
  position: relative;
  display: block;
}
.preview-shot {
  display: block;
  width: 100%;
  height: auto;
}
/* 常显标注盖在真实图之上（DOM 顺序在 img 后面 + z-index）：降级时 .fallback-tag
   说「示意图」，正常时这枚说「非真机截图」，两个语义不能合并成一个角标。 */
.preview-badge {
  position: absolute;
  left: 8px;
  top: 8px;
  z-index: 2;
  font-size: 10px;
  line-height: 1.4;
  color: #606266;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  padding: 2px 6px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.preview-zoom-btn {
  position: absolute;
  right: 8px;
  top: 8px;
  z-index: 3;
  font-size: 10px;
  line-height: 1.4;
  color: #409eff;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid #d9ecff;
  border-radius: 4px;
  padding: 2px 6px;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}
.preview-zoom-btn:hover {
  background: #ecf5ff;
}
/* 角标与查看大图默认隐藏，仅指针悬停预览图（或键盘聚焦）时浮现，
   不再常驻遮挡示意图与选色对比；降级提示 fallback-tag 仍常显，二者语义不同。
   生成脚本的悬停约定由 theme.spec.ts 与本块对账，改回常驻会变红。 */
.theme-preview:hover .preview-badge,
.theme-preview:focus-within .preview-badge,
.theme-preview:hover .preview-zoom-btn,
.theme-preview:focus-within .preview-zoom-btn {
  opacity: 1;
  pointer-events: auto;
}
/* 查看大图浮层：position:fixed 不受 .theme-preview 的 overflow:hidden 影响。
   预览长图不能再用 max-height 把它压成一条细线——固定面板宽度、内部纵向滚动，
   客户才能按真实比例看清首页每一屏。 */
.preview-zoom {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.55);
}
.zoom-panel {
  display: flex;
  flex-direction: column;
  width: min(420px, 92vw);
  max-height: calc(100vh - 48px);
  padding: 12px;
  background: #fff;
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
}
.zoom-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  margin-bottom: 10px;
}
.zoom-title {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.zoom-note {
  font-size: 12px;
  color: #909399;
}
.zoom-head .el-button {
  margin-left: auto;
}
.zoom-scroll {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 6px;
}
.zoom-shot {
  display: block;
  width: 100%;
  height: auto;
}
.preview-nav {
  height: 14px;
  border-radius: 4px;
  opacity: 0.9;
  flex: none;
}
.preview-card {
  margin-top: 12px;
  padding: 12px;
  flex: 1;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}
.preview-line {
  height: 8px;
  width: 78%;
  border-radius: 4px;
  opacity: 0.85;
}
.preview-line.short {
  margin-top: 8px;
  width: 52%;
  background: #dcdfe6;
  opacity: 1;
}
.preview-btn {
  margin-top: 14px;
  height: 12px;
  width: 44%;
  border-radius: 6px;
}
/* 版式示意（与端上 --wc-r-* token 同向，px 只是后台缩略图尺度）：
   P6 起不只改圆角，还要示意「版式族」——端上名片区已经是
   ink 单列四行 / warm 竖版居中 / teal 头像在右 + 左色块，降级示意必须同向，
   否则真图挂了以后管理员看到的是一张说不上区别的灰卡。
   真实预览图已按同一风格出图，这里只服务降级兜底。
   风格名按布局特色命名、不含颜色词；加新模板必须补一条 .layout-<id>，
   theme.spec.ts 会逐个对账。 */
.layout-ink .preview-nav,
.layout-ink .preview-line,
.layout-ink .preview-btn { border-radius: 2px; }
.layout-ink .preview-card {
  border-radius: 2px;
  box-shadow: 0 0 0 1px rgba(61, 75, 92, 0.22);
  /* 工牌单栏款：三段信息拉通单列，行与行之间加 1px 细线（对应 .ec-line 的 border-bottom） */
  display: flex;
  flex-direction: column;
  align-items: stretch;
}
.layout-ink .preview-line,
.layout-ink .preview-btn { width: 100%; }
.layout-ink .preview-line + .preview-line {
  margin-top: 0;
  padding-top: 8px;
  border-top: 1px solid rgba(61, 75, 92, 0.18);
}
.layout-warm .preview-nav,
.layout-warm .preview-line { border-radius: 8px; }
.layout-warm .preview-card {
  border-radius: 16px;
  box-shadow: 0 6px 14px rgba(143, 99, 32, 0.16);
  /* 竖版居中款：对应端上 .ec-head { flex-direction: column; align-items: center } */
  display: flex;
  flex-direction: column;
  align-items: center;
}
.layout-warm .preview-btn { border-radius: 999px; }
.layout-teal .preview-nav,
.layout-teal .preview-line { border-radius: 5px; }
.layout-teal .preview-card {
  border-radius: 6px;
  box-shadow: 0 1px 5px rgba(15, 118, 110, 0.14);
  /* 左色块侧栏款：对应端上 .emp-card 的左缘通高色块 + 头像移到右侧（内容整体右倾） */
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  border-left: 4px solid rgba(15, 118, 110, 0.75);
}
.layout-teal .preview-btn { border-radius: 10px; }

@media (max-width: 1100px) {
  .theme-workbench {
    flex-direction: column;
  }
  .preview-pane {
    position: static;
    width: 100%;
    max-width: 320px;
  }
}
/* 手机端预览浮层：与「内容与展示」页同一交互口径，点「实时预览」全屏打开。 */
.phone-preview-bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.phone-mode .preview-pane.pv-overlay {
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
.phone-mode .pane-head .el-button {
  margin-left: auto;
}

/* 0096：分享封面（第 6 步，转发缩略图） */
.share-cover-field {
  margin-top: 12px;
}
/* 0116：转发标题模板（与分享封面同一步） */
.share-title-field {
  margin-top: 16px;
}
.share-title-label {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 8px;
}
.share-title-preview {
  margin-top: 8px;
  font-size: 13px;
  color: #606266;
}
</style>
