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
      <!-- 模块顺序是产品约定（2026-12-28 重排）：名片卡显示内容 → 名片 LOGO → 公司简介展示 →
           板块显示 → 板块标题 → 板块顺序 → 业绩与案例展示 → 详情页时间显示。
           名片卡上的东西排最前（访客第一眼看到的就是名片卡）：先决定卡片上显示哪些字段，
           再调卡片右上角的 LOGO（位置在前，可关闭不显示），然后才是视频下方的公司简介展示。
           每块都带标题，调整顺序时别只挪表单项、把标题留在原地。
           HomeLayout.spec.ts 有源码级守门钉死这个顺序。
           整页背景与名片卡背景原在本页顶部，2026-12-28 起移到「外观风格」页签
           （与风格/配色同页），本页不再有背景字段，保存也不提交 bgImage / bgMask。 -->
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

      <el-divider content-position="left">名片 LOGO</el-divider>

      <p class="desc desc-tight">调整名片卡右上角 LOGO 的位置与大小，不需要时可关闭。</p>

      <!-- 位置排在大小之前（2026-12-28 用户要求）：客户第一诉求是「它偏了」，先定靠哪边；
           位置档同时承担「关闭（不显示 LOGO）」——不另加布尔字段，与「公司名称 / 简介文字」
           的「关闭」档同一形态，后端 logoAlign 白名单增加 hidden。 -->
      <el-form-item label="LOGO 位置">
        <el-radio-group v-model="logoAlign">
          <el-radio value="hidden">关闭（不显示 LOGO）</el-radio>
          <el-radio value="left">靠左</el-radio>
          <el-radio value="center">居中（默认）</el-radio>
          <el-radio value="right">靠右</el-radio>
        </el-radio-group>
        <div v-if="logoAlign === 'hidden'" class="bg-hint">
          已关闭：名片卡右上角不显示 LOGO（也不显示企业简称兜底）；选任一位置即可重新显示。
        </div>
        <div v-else class="bg-hint">只影响方块 / 竖版 LOGO；横版长条会撑满整块，三档看不出差别。</div>
      </el-form-item>

      <!-- 关闭时下面三组配置一并收起：不显示 LOGO 时调大小 / 预设 / 预览都没有意义，
           留着只会让人误以为它们还在生效（现代设置页的渐进披露）。 -->
      <template v-if="logoAlign !== 'hidden'">
      <el-form-item label="LOGO 大小">
        <el-radio-group v-model="logoSize">
          <el-radio value="small">小</el-radio>
          <el-radio value="medium">中（默认）</el-radio>
          <el-radio value="large">大</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="LOGO 预设">
        <div class="preset-bar">
          <button
            v-for="p in LOGO_PRESETS"
            :key="p.id"
            type="button"
            class="preset-chip"
            :class="{ 'preset-chip--on': activeLogoPreset === p.id }"
            :title="p.hint"
            @click="applyLogoPreset(p)"
          >{{ p.label }}</button>
          <!-- 「自定义」是 span、没有点击处理：客户自己配的组合不会因为多点一下就丢 -->
          <span
            class="preset-chip preset-chip--custom"
            :class="{ 'preset-chip--on': !activeLogoPreset }"
            title="当前是自定义组合，可继续单独调整"
          >自定义</span>
        </div>
        <div class="bg-hint">点一下套用常用组合，仍可单独微调。</div>
      </el-form-item>

      <el-form-item label="效果预览">
        <div>
          <!-- 预览必须按「当前风格」摆姿态。LOGO 区块在卡片里的落点由风格决定：
               标准/浅墨贴着卡片右边缘、暖色换行到姓名下方居中、青色因头像在右而落在中部。
               只画一种姿态，暖色 / 青色的客户就是对着一个不存在的落点调档位。 -->
          <div class="logo-preview">
            <!-- 用方块占位模拟「正方形 LOGO」——正是会被压缩、最能看出位置差别的那种。
                 区块与方块的尺寸按真实比例（1rpx = 0.5px @375）换算，别为了好看放大，
                 否则客户按预览调完到真机上会不一致；卡宽与头像只是示意。
                 位置选「关闭」时整个区块不渲染（与小程序端 wx:if 同步）。 -->
            <div class="lp-card" :class="`lp-layout-${logoLayout}`">
              <span class="lp-avatar" />
              <span class="lp-info">
                <span class="lp-line1">
                  <span class="lp-name-group">
                    <span class="lp-name">姓名</span>
                    <span class="lp-title">职位</span>
                  </span>
                  <span
                    class="lp-slot"
                    :class="[`lp-slot-${logoSize}`, `lp-align-${logoAlign}`]"
                  >
                    <span class="lp-img" :class="`lp-img-${logoSize}`" />
                  </span>
                </span>
              </span>
            </div>
          </div>
          <div class="bg-hint">
            当前风格：<strong>{{ logoStyleLabel }}</strong>。灰字「职位」与姓名同一行；区块落点由「外观风格」决定，本页只调区块内部的对齐。
          </div>
        </div>
      </el-form-item>
      </template>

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
        只有「经典业绩」与「业务服务」可换先后；精选案例随业绩走，名片卡 / 公司简介 / 访客留资入口 / 底部操作栏位置固定。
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

      <!-- 高级设置默认折叠（渐进披露）：分页指示条 / 封面图名称 / 详情页时间 / 小程序码
           都是低频细调项，全展开会把常用项（名片卡、LOGO、公司简介、板块）淹没在长表单里。
           用原生 details：内容 DOM 始终存在（按 label 定位的测试与无障碍读屏都能拿到），
           不引入额外组件、不改变各分区源码顺序（HomeLayout.spec 有顺序守门）。 -->
      <details class="adv-settings">
        <summary class="adv-summary">
          高级设置
          <span class="adv-sub">封面图名称 · 分页指示条 · 详情页时间 · 小程序码</span>
        </summary>
        <div class="adv-body">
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

      <el-divider content-position="left">封面图名称</el-divider>

      <p class="desc desc-tight">封面图已自带文字时无需打开；换成无字图时打开对应开关，名称会显示在图下。</p>

      <!-- 两个开关分开：分类图与服务卡常常不是同一批素材风格，
           典型情况是「分类换了素图、服务卡仍是带字卡」，共用一个开关会逼客户二选一。
           精选案例是第三块独立素材（0065），同样各自一个开关。 -->
      <el-form-item label="业绩分类名称">
        <el-switch v-model="showCategoryName" active-text="显示" inactive-text="不显示" />
      </el-form-item>

      <el-form-item label="精选案例名称">
        <el-switch v-model="showFeaturedName" active-text="显示" inactive-text="不显示" />
      </el-form-item>

      <el-form-item label="业务服务名称">
        <el-switch v-model="showServiceName" active-text="显示" inactive-text="不显示" />
      </el-form-item>

      <!-- 位置 / 字体对上面三处名称统一生效：它们是同一套封面视觉语言，
           分开配三份会让客户在「分类调左、服务调右」里迷路。 -->
      <el-form-item label="名称预设">
        <div class="preset-bar">
          <button
            v-for="p in COVER_NAME_PRESETS"
            :key="p.id"
            type="button"
            class="preset-chip"
            :class="{ 'preset-chip--on': activeCoverNamePreset === p.id }"
            :title="p.hint"
            @click="applyCoverNamePreset(p)"
          >{{ p.label }}</button>
          <span
            class="preset-chip preset-chip--custom"
            :class="{ 'preset-chip--on': !activeCoverNamePreset }"
            title="当前是自定义组合，下面五档照常可调"
          >自定义</span>
        </div>
        <div class="bg-hint">点一下套用常用组合，仍可单独微调；需先打开上面的名称开关才能看到效果。</div>
      </el-form-item>

      <el-form-item label="名称位置">
        <el-radio-group v-model="coverNameAlign">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="left">靠左</el-radio>
          <el-radio value="center">居中</el-radio>
          <el-radio value="right">靠右</el-radio>
        </el-radio-group>
        <div class="bg-hint">选左 / 中 / 右后，三处名称统一按此对齐。</div>
      </el-form-item>

      <el-form-item label="名称字体">
        <el-radio-group v-model="coverNameFont">
          <el-radio value="default">系统字体（默认）</el-radio>
          <el-radio value="serif">宋体</el-radio>
          <el-radio value="sans">黑体</el-radio>
          <el-radio value="yahei">雅黑</el-radio>
          <el-radio value="kai">楷体</el-radio>
          <el-radio value="fangsong">仿宋</el-radio>
          <el-radio value="smiley">得意黑</el-radio>
          <el-radio value="round">圆体（寒蝉全圆体）</el-radio>
          <el-radio value="mashan">马善政毛笔楷书</el-radio>
          <el-radio value="zhimang">钟齐志莽行书</el-radio>
        </el-radio-group>
        <div class="bg-hint">按实际文字动态加载开源字体子集；加载中或失败时回退到系统相近字体。</div>
      </el-form-item>

      <el-form-item label="名称字号">
        <el-radio-group v-model="coverNameSize">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中（默认）</el-radio>
          <el-radio value="small">小</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="名称字重">
        <el-radio-group v-model="coverNameWeight">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="bold">加粗</el-radio>
          <el-radio value="normal">常规</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="名称倾斜">
        <el-radio-group v-model="coverNameStyle">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="italic">斜体</el-radio>
          <el-radio value="normal">常规</el-radio>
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

      <el-divider content-position="left">访客留资</el-divider>

      <p class="desc desc-tight">员工名片页与企业门户页的「留下联系方式」入口，收到的线索都在「访客线索」里跟进。</p>

      <el-form-item label="留资入口">
        <el-switch v-model="showLeadEntry" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">关闭不影响已收到的线索与底部拨号 / 存通讯录按钮。</div>
      </el-form-item>

      <el-form-item label="入口标题">
        <!-- 留空而不是预填「留下联系方式」：预填会被当成客户自己起的名字，
             以后改产品默认文案时这些企业就跟着不更新了。空串 = 用默认名。 -->
        <el-input v-model="leadEntryTitle" maxlength="32" placeholder="默认：留下联系方式" clearable />
        <div class="bg-hint">留空 = 用默认标题「留下联系方式」。</div>
      </el-form-item>

      <!-- 承诺天数与内部的 SLA 提醒天数是两件事，这里刻意分开写：
           内部那个答「几天没联系要提醒管理员」，这个答「对访客承诺几天内联系」。
           合成一处，调内部提醒阈值就会悄悄改掉对外话术。 -->
      <el-form-item label="联系承诺">
        <el-input-number v-model="leadPromiseDays" :min="0" :max="30" :step="1" controls-position="right" />
        <!-- 单位跟着值走：0 时写「天内联系」会读成「0 天内联系」，比不写还费解 -->
        <span class="lead-unit">{{ leadPromiseDays > 0 ? '天内联系' : '（不承诺）' }}</span>
        <div class="bg-hint">
          0 = 不承诺（默认），填 1~30 = 几天内联系。访客看到：<b class="lead-sample">{{ promisePreview }}</b>
        </div>
      </el-form-item>

      <!-- 0094 / 0114：门户员工名片墙开关。只管「企业门户页是否对匿名访客露出员工名单」：
           开着 → 门户页列出「员工名片」宫格与「查看全部同事」，接口照常下发名单；
           关着 → 门户页收起整块，接口对匿名访客也不再下发名单（只回企业门面字段）。
           不影响员工个人名片页，也不影响员工端「我的 → 团队成员」（那由员工级授权控制）。 -->
      <el-divider content-position="left">门户员工名片墙</el-divider>

      <p class="desc desc-tight">企业门户页底部的「员工名片」宫格与「查看全部同事」入口。</p>

      <el-form-item label="员工名片墙">
        <el-switch v-model="showTeamWall" active-text="显示" inactive-text="隐藏" />
        <div class="bg-hint">
          新企业默认关闭：关闭后门户页不再展示员工名单（匿名访客也拿不到名单），企业简介、电话、地址等门面信息照常展示；
          需要向访客展示团队时再手动开启。不影响员工个人名片页，也不影响员工在「我的 → 团队成员」里查看全员（那由员工管理里的功能授权控制）。
        </div>
      </el-form-item>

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
        <span class="pv-style">{{ logoStyleLabel }}</span>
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
          含名片卡、LOGO、公司简介、业绩与服务板块；封面图名称、分页指示条、留资入口、详情页时间、小程序码与门户名片墙以真机为准。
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
  type CoverNameAlign,
  type CoverNameFont,
  type CoverNameWeight,
  type CoverNameStyle,
  type CoverNameSize,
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
// 整页背景（bgImage / bgMask）与顶部主色浓度（bgGradientStrength）都不在本页：
// 前者 2026-12-28 起移到「外观风格」页签与名片卡背景同区，后者原本就在那边。
// 本页不读写、不提交这三个字段；后端 PUT 是部分更新，故保存本页不会冲掉它们。
// 首页业绩分类 / 精选案例的展示配置（0049）。缺省取上限与 static，与升级前一致。
const categoryLimit = ref(20)
const featuredCount = ref(3)
const featuredEffect = ref<FeaturedEffect>('static')
// 精选案例手势滑动翻页开关（0093）：缺省 true = 多页轮播可直接左右滑动，
// 纯增量交互，关掉后退回自动轮播 + 分页指示条。
const featuredSwipeEnabled = ref(true)
// 0094 / 0115：门户员工名片墙开关，新企业默认关闭（隐私默认）；随后端下发的值回显，
// 只有后端显式 true 才算开启（旧后端不下发该字段时按关闭处理，不再静默公开名单）。
const showTeamWall = ref(false)
// 精选案例封面裁切比例：缺省 none = 按原图比例（加配置前行为），四档比例走固定容器 + 居中裁切
const featuredRatio = ref<FeaturedRatio>('none')
// 封面图下方是否再显示名称（0050）。缺省 false = 名称已在图内，与升级前完全一致。
// 两个开关分开：分类图与服务卡常常不是同一批素材风格。
const showCategoryName = ref(false)
const showFeaturedName = ref(false)
const showServiceName = ref(false)
// 详情页「更新于」档位：案例与服务各一个，互不影响
const projectTimeMode = ref<DetailTimeMode>('date')
const serviceTimeMode = ref<DetailTimeMode>('date')
// 首页视频下方两行文字的展示档位（大/中/小/关闭）。缺省 large 保持存量零视觉突变；
// 历史行该列可能为空，load 时用 || 'large' 兜底，避免 radio 落到未选中态。
const companyNameScale = ref<string>('large')
const introFontScale = ref<string>('large')
// 名片卡右上角 LOGO 的尺寸 / 位置档位（0053）。缺省 medium / center =
// 加配置前写死的 150×44 + aspectFit 居中；历史行该列可能为空，load 时兜底。
const logoSize = ref<LogoSize>('medium')
const logoAlign = ref<LogoAlign>('center')
// 访客留资入口开关与对外承诺天数（0072）。缺省「显示 + 不承诺」=
// 加这两个设置之前的行为：既有企业的获客入口不会因为多了个开关就消失，
// 也不会被替企业许下它没答应的时限。
const showLeadEntry = ref(true)
// 0090：头像 / Logo（无 Logo 用简称）点击弹码开关，默认开
const showCardCodeEntry = ref(true)
// 0092：入口标识与弹层背景，缺省 corner / classic = 0090 原观感
const cardCodeBadgeStyle = ref<CardCodeBadgeStyle>('corner')
const codeModalStyle = ref<CodeModalStyle>('classic')
const leadPromiseDays = ref(0)
// 封面图名称的位置 / 字体 / 字重 / 倾斜（0073）：缺省 default = 跟随风格 /
// 系统字体 / 原字重，不能写成 left 或 serif——那会让存量租户升级当天集体变版式。
const coverNameAlign = ref<CoverNameAlign>('default')
const coverNameFont = ref<CoverNameFont>('default')
const coverNameWeight = ref<CoverNameWeight>('default')
const coverNameStyle = ref<CoverNameStyle>('default')
const coverNameSize = ref<CoverNameSize>('medium')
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
// 0079：名片卡字段显隐（六项） + 板块整块开关（三项）+ 简介行数上限 + 留资入口标题。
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
const leadEntryTitle = ref('')

// ---- 预设快捷条 ----------------------------------------------------------
// 这四组的自由度大到客户不知道从哪下手：封面图名称 5 维 1080 种组合、分页指示条
// 4 维 135 种、LOGO 尺寸×位置 12 种（位置含关闭档）、三个标题开关 8 种。预设把常见意图做成一键。
//
// 三条不变式（改这里之前先读）：
//   1. **底层字段一个都不删**：预设只是「一次写多个 ref」，每一档仍可单独微调，
//      1080 / 135 / 12 / 8 种组合没有任何一种被锁在门外。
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

type CoverNameTuple = {
  align: CoverNameAlign
  font: CoverNameFont
  weight: CoverNameWeight
  style: CoverNameStyle
  size: CoverNameSize
}
// 第一条必须逐字等于后端缺省（default × 4 + medium）：它就是「什么都不改」那一档，
// 存量客户打开页面看到高亮的是它，才说明升级没动过任何东西。
const COVER_NAME_PRESETS: Array<Preset<CoverNameTuple>> = [
  {
    id: 'follow',
    label: '跟随风格',
    hint: '五档全部跟随风格，与加这些设置之前完全一致',
    v: { align: 'default', font: 'default', weight: 'default', style: 'default', size: 'medium' },
  },
  {
    id: 'poster',
    label: '海报标题',
    hint: '居中 + 黑体 + 加粗 + 大：封面是设计稿，名称当标题来读',
    v: { align: 'center', font: 'sans', weight: 'bold', style: 'normal', size: 'large' },
  },
  {
    id: 'literary',
    label: '文雅',
    hint: '靠左 + 宋体 + 常规 + 斜体：文化、设计类行业',
    v: { align: 'left', font: 'serif', weight: 'normal', style: 'italic', size: 'medium' },
  },
  {
    id: 'classic',
    label: '传统',
    hint: '居中 + 楷体 + 常规：制造、工程类的稳重感',
    v: { align: 'center', font: 'kai', weight: 'normal', style: 'normal', size: 'medium' },
  },
]
const coverNameTuple = computed<CoverNameTuple>(() => ({
  align: coverNameAlign.value,
  font: coverNameFont.value,
  weight: coverNameWeight.value,
  style: coverNameStyle.value,
  size: coverNameSize.value,
}))
const activeCoverNamePreset = computed(
  () => COVER_NAME_PRESETS.find((p) => matchTuple(p.v, coverNameTuple.value))?.id || '',
)
function applyCoverNamePreset(p: Preset<CoverNameTuple>) {
  coverNameAlign.value = p.v.align
  coverNameFont.value = p.v.font
  coverNameWeight.value = p.v.weight
  coverNameStyle.value = p.v.style
  coverNameSize.value = p.v.size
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

type LogoTuple = { size: LogoSize; align: LogoAlign }
// 3 × 4 = 12 种（位置含 2026-12-28 新增的 hidden 关闭档），不是 6 宫格：
// 尺寸和位置是两个独立轴，别按「六宫格」去想。
const LOGO_PRESETS: Array<Preset<LogoTuple>> = [
  {
    id: 'standard',
    label: '标准',
    hint: '中 + 居中，与加这两档之前完全一致',
    v: { size: 'medium', align: 'center' },
  },
  { id: 'edge', label: '贴右', hint: '中 + 靠右：LOGO 贴住卡片右缘，标题行更宽', v: { size: 'medium', align: 'right' } },
  { id: 'bold', label: '醒目', hint: '大 + 居中：LOGO 是品牌主体时用', v: { size: 'large', align: 'center' } },
  { id: 'slim', label: '细巧', hint: '小 + 靠左：LOGO 只是点缀时用', v: { size: 'small', align: 'left' } },
]
const logoTuple = computed<LogoTuple>(() => ({ size: logoSize.value, align: logoAlign.value }))
const activeLogoPreset = computed(
  () => LOGO_PRESETS.find((p) => matchTuple(p.v, logoTuple.value))?.id || '',
)
function applyLogoPreset(p: Preset<LogoTuple>) {
  logoSize.value = p.v.size
  logoAlign.value = p.v.align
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
// 把承诺天数翻成访客真正看到的那句话，比让客户对着数字想象直观。
const promisePreview = computed(() =>
  leadPromiseDays.value > 0
    ? `已提交，我会在 ${leadPromiseDays.value} 天内联系您`
    : '已提交，我会尽快联系您',
)
// 当前风格（本页不提交，只用来给 LOGO 预览摆对姿态）。风格在「风格模板」页签改，
// 保存成功后由 MpSettings 调 refreshStyle() 只重读这一个值——直接调 load() 会把
// 客户在本页还没保存的编辑冲掉。
const LOGO_STYLE_LABELS: Record<string, string> = {
  default: '标准均衡',
  ink: '浅墨',
  warm: '暖色',
  teal: '青色',
}
// 与 app.wxss 的 .wc-style-* 逐条对应，别凭印象写：
//   default / ink → ec-head 是 row，ec-line1 用 space-between，区块贴卡片右边缘；
//   warm          → ec-head 列向居中、ec-info 宽 100%，.ec-logo-slot 换成 margin-top: 12rpx；
//   teal          → ec-head 是 row-reverse、ec-info 让出 margin-right: 24rpx，区块落在头像左侧。
const LOGO_STYLE_LAYOUTS: Record<string, string> = {
  default: 'row',
  ink: 'row',
  warm: 'stack',
  teal: 'reverse',
}
const styleId = ref('default')
// 以下四项只读回显、供实时预览用（本页不提交）：品牌色系 / 模块变体 / 名片卡背景。
// 它们由「外观风格」页签维护，getHomeLayout 一并下发；缺省按零值兜底，旧后端也不报错。
const brandColorId = ref<string | null>(null)
const layoutVariants = ref<Record<string, string>>({})
const cardBgImage = ref('')
const cardBgMask = ref(40)
const logoStyleLabel = computed(() => LOGO_STYLE_LABELS[styleId.value] || LOGO_STYLE_LABELS.default)
const logoLayout = computed(() => LOGO_STYLE_LAYOUTS[styleId.value] || 'row')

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
    showTeamWall: showTeamWall.value,
    featuredRatio: featuredRatio.value,
    showCategoryName: showCategoryName.value,
    showFeaturedName: showFeaturedName.value,
    showServiceName: showServiceName.value,
    projectTimeMode: projectTimeMode.value,
    serviceTimeMode: serviceTimeMode.value,
    companyNameScale: companyNameScale.value,
    introFontScale: introFontScale.value,
    logoSize: logoSize.value,
    logoAlign: logoAlign.value,
    showLeadEntry: showLeadEntry.value,
    showCardCodeEntry: showCardCodeEntry.value,
    cardCodeBadgeStyle: cardCodeBadgeStyle.value,
    codeModalStyle: codeModalStyle.value,
    leadPromiseDays: leadPromiseDays.value,
    coverNameAlign: coverNameAlign.value,
    coverNameFont: coverNameFont.value,
    coverNameWeight: coverNameWeight.value,
    coverNameStyle: coverNameStyle.value,
    coverNameSize: coverNameSize.value,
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
    leadEntryTitle: leadEntryTitle.value,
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
    // 0115：门户员工名片墙默认关闭，只有后端明确下发 true 才算开启
    showTeamWall.value = d?.showTeamWall === true
    featuredRatio.value = d?.featuredRatio || 'none'
    // 用 === true 而不是 ||：后端可能下发 false，|| 会把它当假值再兜一遍虽然结果相同，
    // 但显式比较能挡住字符串 "false" 被当真值的情况。
    showCategoryName.value = d?.showCategoryName === true
    showFeaturedName.value = d?.showFeaturedName === true
    showServiceName.value = d?.showServiceName === true
    projectTimeMode.value = d?.projectTimeMode || 'date'
    serviceTimeMode.value = d?.serviceTimeMode || 'date'
    companyNameScale.value = d?.companyNameScale || 'large'
    introFontScale.value = d?.introFontScale || 'large'
    // 历史行这两列可能为空（0053 之前建的），兜底成缺省档，否则 radio 会一个都不选中。
    logoSize.value = (d?.logoSize || 'medium') as LogoSize
    logoAlign.value = (d?.logoAlign || 'center') as LogoAlign
    // 这里用 !== false 而不是 === true：本项缺省是「显示」，只有后端明确说 false
    // 才算关掉。=== true 会在后端是旧二进制（响应里还没有这个字段）时把开关显示成
    // 「不显示」——客户会以为留资功能坏了，接着保存还可能把入口真的关掉。
    // 天数用 ?? 而不是 ||：0 是合法值（= 不承诺），|| 会把它和「没配置」混为一谈。
    showLeadEntry.value = d?.showLeadEntry !== false
    showCardCodeEntry.value = d?.showCardCodeEntry !== false
    cardCodeBadgeStyle.value = d?.cardCodeBadgeStyle || 'corner'
    codeModalStyle.value = d?.codeModalStyle || 'classic'
    leadPromiseDays.value = d?.leadPromiseDays ?? 0
    coverNameAlign.value = (d?.coverNameAlign || 'default') as CoverNameAlign
    coverNameFont.value = (d?.coverNameFont || 'default') as CoverNameFont
    coverNameWeight.value = (d?.coverNameWeight || 'default') as CoverNameWeight
    coverNameStyle.value = (d?.coverNameStyle || 'default') as CoverNameStyle
    coverNameSize.value = (d?.coverNameSize || 'medium') as CoverNameSize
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
    leadEntryTitle.value = d?.leadEntryTitle || ''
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
    // 本页只提交「内容与展示」维度（板块顺序、显示内容、档位等）。背景（bgImage /
    // bgMask）与顶部浓度归「外观风格」页签，本页不提交（后端 PUT 部分更新，不会冲掉它们）；
    // 两个时间档位全量带上（不传后端会保持原值，但这里本就都渲染出来了，
    // 全量提交更符合「所见即所存」）。
    await saveHomeLayout({
      order: order.value,
      categoryLimit: categoryLimit.value,
      featuredCount: featuredCount.value,
      featuredEffect: featuredEffect.value,
      featuredSwipeEnabled: featuredSwipeEnabled.value,
      showTeamWall: showTeamWall.value,
      featuredRatio: featuredRatio.value,
      showCategoryName: showCategoryName.value,
      showFeaturedName: showFeaturedName.value,
      showServiceName: showServiceName.value,
      projectTimeMode: projectTimeMode.value,
      serviceTimeMode: serviceTimeMode.value,
      companyNameScale: companyNameScale.value,
      introFontScale: introFontScale.value,
      logoSize: logoSize.value,
      logoAlign: logoAlign.value,
      showLeadEntry: showLeadEntry.value,
      showCardCodeEntry: showCardCodeEntry.value,
      cardCodeBadgeStyle: cardCodeBadgeStyle.value,
      codeModalStyle: codeModalStyle.value,
      leadPromiseDays: leadPromiseDays.value,
      coverNameAlign: coverNameAlign.value,
      coverNameFont: coverNameFont.value,
      coverNameWeight: coverNameWeight.value,
      coverNameStyle: coverNameStyle.value,
      coverNameSize: coverNameSize.value,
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
      leadEntryTitle: leadEntryTitle.value,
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
/* 高级设置折叠区：原生 details，默认收起；标题用浅底条，展开后内部各分区照常排版 */
.adv-settings {
  margin: 8px 0 4px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafbfc;
}
.adv-summary {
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
.adv-summary::-webkit-details-marker {
  display: none;
}
.adv-summary::before {
  content: '▸';
  color: #909399;
  font-size: 12px;
}
.adv-settings[open] > .adv-summary::before {
  content: '▾';
}
.adv-sub {
  font-weight: 400;
  font-size: 12px;
  color: #909399;
}
.adv-body {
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
/* 数字框后面的单位：与 el-input-number 同一行，别让「天内联系」掉到下一行去 */
.lead-unit {
  margin-left: 8px;
  color: #606266;
  font-size: 13px;
}
/* 「访客实际看到的」那句预览：给它一点存在感，客户一眼能认出这是端上文案 */
.lead-sample {
  color: #303133;
  font-weight: 500;
}
/* 名片 LOGO 效果预览：按 1rpx = 0.5px（375 视口）换算真实比例，
   放大只会让客户按预览调完、到真机上对不上。
   虚线框是「LOGO 区块」本身——横版长条 LOGO 会撑满它，三档才看不出差别；
   彩色方块代表方块 LOGO。
   卡宽与头像是示意（真机卡片内容宽 ≈ 700rpx，按 1:2 会撑到 350px），
   但区块与方块的像素必须与真机严格 1:2，由 home_logo_style.spec 守着。 */
.logo-preview {
  width: 240px;
  padding: 10px 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
}
.lp-card {
  display: flex;
  align-items: center;
}
.lp-avatar {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border-radius: 50%;
  background: #e8f0fe;
}
.lp-info {
  flex: 1;
  min-width: 0;
  padding-left: 6px;
}
.lp-line1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.lp-name-group {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.lp-title {
  font-size: 12px;
  color: #6b7a89;
  white-space: nowrap;
}
.lp-name {
  font-size: 17px; /* 34rpx */
  font-weight: 700;
  color: #222;
}
/* 三种落点姿态，逐条对齐 app.wxss 的 .wc-style-*：
   row     = 标准 / 浅墨：ec-head 是 row，区块贴卡片右边缘
   stack   = 暖色：ec-head 列向居中，.ec-logo-slot 换成 margin-top: 12rpx（=6px）
   reverse = 青色：ec-head 是 row-reverse，ec-info 让出 margin-right: 24rpx（=12px），区块落在头像左侧 */
.lp-layout-stack {
  flex-direction: column;
  align-items: center;
}
.lp-layout-stack .lp-info {
  width: 100%;
  padding-left: 0;
}
.lp-layout-stack .lp-line1 {
  flex-direction: column;
  align-items: center; /* 与真机 .wc-style-warm .ec-line1 同值：整组居中，组内仍横排 */
  justify-content: center;
}
.lp-layout-stack .lp-slot {
  margin: 6px 0 0;
}
.lp-layout-reverse {
  flex-direction: row-reverse;
}
.lp-layout-reverse .lp-info {
  padding-left: 0;
  padding-right: 12px;
}
.lp-slot {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-left: 8px; /* 16rpx */
  border: 1px dashed #dcdfe6;
  box-sizing: border-box;
}
/* 区块宽度：110 / 150 / 190 rpx */
.lp-slot-small {
  width: 55px;
  height: 18px;
}
.lp-slot-medium {
  width: 75px;
  height: 22px;
}
.lp-slot-large {
  width: 95px;
  height: 26px;
}
.lp-align-left {
  justify-content: flex-start;
}
.lp-align-center {
  justify-content: center;
}
.lp-align-right {
  justify-content: flex-end;
}
/* 方块 LOGO：高 = 18 / 22 / 26 rpx×0.5，正方形，所以宽高相等 */
.lp-img {
  display: block;
  background: linear-gradient(135deg, #409eff, #79bbff);
  border-radius: 2px;
}
.lp-img-small {
  width: 18px;
  height: 18px;
}
.lp-img-medium {
  width: 22px;
  height: 22px;
}
.lp-img-large {
  width: 26px;
  height: 26px;
}
</style>
