<template>
    <el-card>
    <!-- 内嵌在「小程序设置」页签里时，重新加载由父组件切换栏右侧的按钮统一提供，
         本页不再重复渲染自己的页签栏。独立访问时才需要它。 -->
    <div v-if="!props.embedded" class="page-bar">
      <h3>小程序页面样式</h3>
      <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
    </div>

    <!-- 拉取失败时表单停在各字段的初始默认值上，而本页「保存」是全量提交（所见即所存）。
         若此时照常提交，会把该企业已配好的背景、板块顺序、LOGO 档位、封面名称样式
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

    <p class="desc">设置小程序首页背景、视频下方公司名称与简介的大小/显示与简介最多显示几行、名片右上角 LOGO 的大小与位置、名片卡上显示哪些字段（公司名 / 查看案例按钮 / 手机 / 座机 / 邮箱 / 地址）、首页「经典业绩」与「业务服务」的先后顺序、三个板块是否整块显示与标题的改名、业绩分类与精选案例的展示数量与效果、「封面图名称」（封面图下是否再显示名称）、访客留资入口的标题，以及两个详情页是否显示「更新于」。</p>

    <!-- 表单宽度与「访客先看到谁」对齐（720）：560 时「从素材库选择」按钮的文字会被
         挤成两行，撑满卡片后这个窄表单也显得孤零零 -->
    <el-form label-width="120px" style="max-width: 720px">
      <!-- 模块顺序是产品约定：首页背景 → 板块顺序 → 详情页时间显示。
           三块都带标题，调整顺序时别只挪表单项、把标题留在原地。
           HomeLayout.spec.ts 有源码级守门钉死这个顺序。 -->
      <el-divider content-position="left">首页背景</el-divider>

      <el-form-item label="背景图">
        <UploadField v-model="bgImage" library-type="background" :multiple="false" tip="建议竖幅 750×1334 以上，JPG/PNG，≤10MB" />
        <div class="bg-hint">
          从素材库「背景」分类可直接选用内置高端商务背景；留空则保持小程序默认灰底。
        </div>
      </el-form-item>

      <el-form-item label="遮罩浓度">
        <div class="mask-row">
          <el-slider v-model="bgMask" :min="0" :max="100" :step="5" :disabled="!bgImage" style="flex: 1" />
          <span class="mask-val">{{ bgMask }}%</span>
        </div>
        <div class="bg-hint">
          数值就是黑色遮罩的不透明度：0% 为原图、25% 为叠一层 25% 不透明的黑、100% 全黑。
          背景图较花时调高可压暗，保证白色卡片与文字清晰可读。它不改变图片本身，只改变上面这层黑。
        </div>
      </el-form-item>

      <!-- 顶部主色浓度滑杆已移到「风格模板」页签（与品牌配色同页，调色即看即时预览），
           保存也归「保存风格」。后端 PUT 是部分更新，本页不提交该字段就不会冲掉它。 -->

      <el-form-item v-if="bgImage" label="效果预览">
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
              <span class="bp-sec-title">{{ firstBlock === 'service' ? '业务服务' : '经典业绩' }}</span>
              <span class="bp-grid"><i v-for="n in 4" :key="n" /></span>
            </div>
            <div class="bp-card bp-block">
              <span class="bp-sec-title">{{ firstBlock === 'service' ? '经典业绩' : '业务服务' }}</span>
              <span class="bp-grid"><i v-for="n in 4" :key="n" /></span>
            </div>
            <div class="bp-actions"><span>一键拨号</span><span>存入通讯录</span></div>
          </div>
        </div>
        <div class="bg-hint">按真机首页版式绘制的示意图（非真机截图）；背景含顶部整幅铺满，卡片浮在遮罩之上。拖动遮罩浓度可即时看深浅变化。</div>
      </el-form-item>

      <!-- 首页视频下方「公司名称 / 简介文字」的展示档位：四档 = 大 / 中 / 小 / 关闭。
           控件从「公司信息」「公司简介」页搬来，是因为客户按呈现效果反复调整这两处，
           归到「页面样式」页签和背景/顺序/时间档位放一起，改版式时一处就能配齐。
           物理列仍在 company_infos / company_profiles，本页经 home-layout 端点窄更新，
           不提交时保持原值（指针语义），不会冲掉别处字段。 -->
      <el-divider content-position="left">首页文字展示</el-divider>

      <p class="desc desc-tight">
        控制小程序首页视频下方两行文字的<strong>大小与是否显示</strong>。「关闭」时小程序端会移除该行节点、
        不再占用屏幕空间，方便随时调整首页留白。默认「大」与升级前一致。
      </p>

      <el-form-item label="公司名称">
        <el-radio-group v-model="companyNameScale">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中</el-radio>
          <el-radio value="small">小</el-radio>
          <el-radio value="hidden">关闭（不显示公司名）</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          只控制首页视频下方的<b>公司名一行</b>（及其分隔线），不影响顶栏简称与后台标识。
        </div>
      </el-form-item>

      <el-form-item label="简介文字">
        <el-radio-group v-model="introFontScale">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中</el-radio>
          <el-radio value="small">小</el-radio>
          <el-radio value="hidden">关闭（不显示简介）</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          只影响首页的<b>简介文字一段</b>，不改公司名与其它文字。关闭后首页不再渲染简介，
          腾出的空间给下面的板块。
        </div>
      </el-form-item>

      <el-form-item label="简介显示行数">
        <!-- 用数字档而不是 3/5/8 单选：库里这一列是 0~8 的任意值，
             单选组遇到 6 这类「不在这几档里」的存量值会一个都不选中，
             客户看到的就是「配置丢了」——和 LOGO 那两档当初踩的是同一个坑。 -->
        <el-input-number v-model="introClamp" :min="0" :max="8" :step="1" controls-position="right" />
        <div class="bg-hint">
          0 = <b>不限制</b>（全文显示，加这个设置前的样子）；填 1~8 表示最多显示几行。
          超过所选行数时，小程序上折叠并在末尾显示「<b>展开全文</b>」，访客点一下就能看全文。
          简介文字档设为「关闭」时本项不起作用（正文都不渲染，也就没有折叠）。
          8 是上限：再多就等于没截断，还不如直接填 0。
        </div>
      </el-form-item>

      <el-divider content-position="left">名片 LOGO</el-divider>

      <p class="desc desc-tight">
        名片卡右上角的企业 LOGO 原来是固定尺寸、固定位置：一张<strong>正方形或竖版</strong>的图会被缩到框内居中，
        左右各留一大块空白，看起来像「浮在偏左的位置」，小尺寸图尤其明显。这两组档位就是用来调它的。
      </p>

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
            title="当前是自定义组合，下面两档照常可调"
          >自定义</span>
        </div>
        <div class="bg-hint">
          预设只是「一次填好这两档」的快捷方式，点完仍可逐项微调。下面「LOGO 大小 / 位置」照常生效，
          库里存着的 9 种组合一种都没少——不在这几档里时显示「自定义」，它只是状态，点了不会重置。
        </div>
      </el-form-item>

      <el-form-item label="LOGO 大小">
        <el-radio-group v-model="logoSize">
          <el-radio value="small">小</el-radio>
          <el-radio value="medium">中（默认）</el-radio>
          <el-radio value="large">大</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          「中」就是加这个设置前的样子（高 44rpx、区块宽 150rpx），升级后没有任何变化。
        </div>
      </el-form-item>

      <el-form-item label="LOGO 位置">
        <el-radio-group v-model="logoAlign">
          <el-radio value="left">靠左</el-radio>
          <el-radio value="center">居中（默认）</el-radio>
          <el-radio value="right">靠右</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          只影响<strong>方块 / 竖版</strong> LOGO；<strong>横版长条</strong> LOGO 本来就会撑满整块区域，三档看不出差别。
          想在右上角再往右挪一点，选「靠右」。
        </div>
      </el-form-item>

      <el-form-item label="效果预览">
        <div>
          <!-- 预览必须按「当前风格」摆姿态。LOGO 区块在卡片里的落点由风格决定：
               标准/浅墨贴着卡片右边缘、暖色换行到姓名下方居中、青色因头像在右而落在中部。
               只画一种姿态，暖色 / 青色的客户就是对着一个不存在的落点调档位。 -->
          <div class="logo-preview">
            <!-- 用方块占位模拟「正方形 LOGO」——正是会被压缩、最能看出位置差别的那种。
                 区块与方块的尺寸按真实比例（1rpx = 0.5px @375）换算，别为了好看放大，
                 否则客户按预览调完到真机上会不一致；卡宽与头像只是示意。 -->
            <div class="lp-card" :class="`lp-layout-${logoLayout}`">
              <span class="lp-avatar" />
              <span class="lp-info">
                <span class="lp-line1">
                  <span class="lp-name-group">
                    <span class="lp-name">姓名</span>
                    <span class="lp-title">职位</span>
                  </span>
                  <span class="lp-slot" :class="[`lp-slot-${logoSize}`, `lp-align-${logoAlign}`]">
                    <span class="lp-img" :class="`lp-img-${logoSize}`" />
                  </span>
                </span>
              </span>
            </div>
          </div>
          <div class="bg-hint">
            当前风格：<strong>{{ logoStyleLabel }}</strong>。灰字「职位」与姓名同一行，彩色块代表方块 LOGO，虚线框是 LOGO 区块本身。
            <br />
            区块在卡片里的落点由「风格模板」决定（标准/浅墨贴右边缘、暖色换到姓名下方居中、青色落在头像左侧），
            本页只调区块<strong>内部</strong>的左 / 中 / 右。
          </div>
        </div>
      </el-form-item>

      <el-divider content-position="left">名片卡显示内容</el-divider>

      <p class="desc desc-tight">
        名片卡上半部分是访客第一眼看到的东西。行业不同、素材不同，有些字段<strong>宁可收掉也不要空着</strong>：
        纯线上服务的公司没有座机、没有门店地址，留着两行空标签只会把名片拉长；只放设计稿的企业不需要
        「查看案例」按钮。这些都是<b>关闭即整行移除</b>（不是留一条空白），下方内容会跟着上移。
        默认全部显示，与加这些开关之前完全一致。
      </p>

      <el-form-item label="卡片公司名">
        <el-switch v-model="showCompanyNameOnCard" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          企业全称那一行（<b>不是</b>上面「首页文字展示」里视频下方那行公司名，两者互相独立）。
          关掉后「查看案例」按钮会自动贴到右缘，不会悬在左边。
        </div>
      </el-form-item>

      <el-form-item label="查看案例按钮">
        <el-switch v-model="showCaseButton" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          名片卡右侧那个小药丸。关掉后访客仍可从「经典业绩」板块进入案例。
        </div>
      </el-form-item>

      <el-form-item label="手机号">
        <el-switch v-model="showContactPhone" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          关掉即整列移除（含<b>副手机号</b>——它是手机那一格的第二行，没有独立开关，
          单独留一个没有标签的号码更难理解）。
        </div>
      </el-form-item>

      <el-form-item label="座机号">
        <el-switch v-model="showContactLandline" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          员工没填座机时这一行本来就不渲染；这里管的是「有值也强制不显示」。
        </div>
      </el-form-item>

      <el-form-item label="邮箱">
        <el-switch v-model="showContactEmail" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">同上：空值本来就不渲染，这里管「有值也不显示」。</div>
      </el-form-item>

      <el-form-item label="地址">
        <el-switch v-model="showContactAddress" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          地址在名片卡里位于联系表<b>上方</b>、分隔线之外，由本开关单独控制：
          把上面三个联系项都关掉，它仍会照常显示（不会连带消失）。
        </div>
      </el-form-item>

      <el-divider content-position="left">板块显示</el-divider>

      <p class="desc desc-tight">
        三个板块可以<strong>整块</strong>收掉，不只是隐藏标题。收掉的是整块内容，下方板块会自动上移——
        这和「只隐藏标题」是两件事，别混用。
      </p>

      <el-form-item label="公司简介">
        <el-switch v-model="showProfileBlock" active-text="显示" inactive-text="整块不显示" />
        <div class="bg-hint">
          封面图 + 视频 + 视频下方文字整块。关掉后页面直接从名片卡进入业绩板块。
          「简介文字」档设为关闭只是不显示那段文字，本项关掉是连封面和视频一起收——需要哪种用哪种。
        </div>
      </el-form-item>

      <el-form-item label="业务服务">
        <el-switch v-model="showServiceBlock" active-text="显示" inactive-text="整块不显示" />
        <div class="bg-hint">
          服务卡片整块。做单一产品、不按「服务项」售卖的企业可以关掉。
          「板块顺序」里它仍会出现——顺序只决定它和其它板块的先后，不代表一定有内容。
        </div>
      </el-form-item>

      <el-form-item label="更多案例入口">
        <el-switch v-model="showMoreCases" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          业绩板块标题右侧的「更多案例 ▸」。案例很少、或案例本身就是全部内容的行业可以关掉，
          免得访客点进去只有几条。<!-- 0079 之前这里写的是「始终保留」，现已开放。 -->
        </div>
      </el-form-item>

      <el-divider content-position="left">板块标题</el-divider>

      <p class="desc desc-tight">
        名片首页三个板块的<strong>标题名称</strong>可改名、也可隐藏。改名后该企业的小程序名片页立即显示新名称；
        留空则恢复默认名。隐藏只收起标题文字和装饰线，板块内容照常显示——
        想把整块内容一起收掉，用上面「板块显示」。
      </p>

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
        <div class="bg-hint">
          预设只动下面三个「显示 / 隐藏」开关，不改名称；三个开关的 8 种组合都还能单独调。
          不在这几档里时显示「自定义」（只是状态，点了不会重置）。
        </div>
      </el-form-item>

      <el-form-item label="公司简介标题">
        <el-switch v-model="showIntroTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="introTitle" maxlength="32" placeholder="默认：公司简介"
          clearable style="margin-top:8px" />
        <div class="bg-hint">封面图左上角叠的标题；留空=用「公司简介」，隐藏后封面照常显示只是不叠字。</div>
      </el-form-item>

      <el-form-item label="经典业绩标题">
        <el-switch v-model="showAchievementTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="achievementTitle" maxlength="32" placeholder="默认：经典业绩"
          clearable style="margin-top:8px" />
        <div class="bg-hint">业绩板块顶部标题；「更多案例」入口是否显示由上面「板块显示」里单独控制。</div>
      </el-form-item>

      <el-form-item label="业务服务标题">
        <el-switch v-model="showServiceTitle" active-text="显示" inactive-text="隐藏" />
        <el-input v-model="serviceTitle" maxlength="32" placeholder="默认：业务服务"
          clearable style="margin-top:8px" />
        <div class="bg-hint">服务板块顶部标题；留空=用「业务服务」，隐藏后服务卡片照常显示。</div>
      </el-form-item>

      <el-divider content-position="left">板块顺序</el-divider>

      <p class="desc desc-tight">
        首页只有<strong>「经典业绩」与「业务服务」</strong>两块可交换先后——两者都是内容展示、诉求因企业而异
        （工程类想先亮案例，服务类想先推服务）。<strong>精选案例</strong>属于经典业绩内部，跟着一起动，不单独排序。
        其余位置固定：<strong>名片卡</strong>是身份锚点、<strong>公司简介</strong>是封面开场且绑定四种版式、
        <strong>访客留资入口</strong>固定在内容末尾作为转化收口、<strong>底部操作栏</strong>是拨号/存通讯录的固定两键。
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

      <p class="desc desc-tight">
        控制首页「经典业绩」板块的分类图标墙长度、精选案例每页铺几张（均分整行），以及精选案例的循环呈现方式。
        实际精选案例少于设置值时按实际数量显示，不会补空位。
      </p>

      <el-form-item label="业绩分类数量">
        <el-input-number v-model="categoryLimit" :min="0" :max="20" :step="1" controls-position="right" />
        <div class="bg-hint">0 = 首页不显示业绩分类图标墙（精选案例与「更多案例」入口照旧）；最多 20 个。</div>
      </el-form-item>

      <el-form-item label="精选案例数量">
        <el-input-number v-model="featuredCount" :min="0" :max="3" :step="1" controls-position="right" />
        <div class="bg-hint">0 = 不显示精选；1/2/3 = 每页并排 1/2/3 张铺满整行（一张铺满、两张各半、三张各三分之一）。精选多于每页张数时，选轮播效果才能翻看后面的页。</div>
      </el-form-item>

      <el-form-item label="循环呈现效果">
        <el-radio-group v-model="featuredEffect">
          <el-radio value="static">静态平铺</el-radio>
          <el-radio value="fade">淡入淡出</el-radio>
          <el-radio value="scroll">横向滚动</el-radio>
          <el-radio value="flip">立体翻转</el-radio>
        </el-radio-group>
        <div class="bg-hint">只有一张精选案例时始终静态显示；轮播自动循环，点图仍进案例详情。</div>
      </el-form-item>

      <!-- 0093：手势滑动开关，控制访客能否在多页轮播上直接左右滑着翻页。
           是纯交互开关，不改版式也不改自动轮播节奏，企业可按客群自行关闭。 -->
      <el-form-item label="手势滑动翻页">
        <el-switch v-model="featuredSwipeEnabled" active-text="允许滑动" inactive-text="仅自动轮播" />
        <div class="bg-hint">开启后，精选案例多页轮播时访客可直接左右滑动跟手翻页；关闭后仅保留自动轮播与点分页指示条翻页。仅对多页且非「静态平铺」生效，点图仍进案例详情，不影响页面上下滚动。</div>
      </el-form-item>

      <el-form-item label="精选案例裁切比例">
        <el-radio-group v-model="featuredRatio">
          <el-radio value="none">原图比例</el-radio>
          <el-radio value="16:9">16:9</el-radio>
          <el-radio value="4:3">4:3</el-radio>
          <el-radio value="2:1">2:1</el-radio>
          <el-radio value="1:1">1:1</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          默认「原图比例」不裁切。选比例后封面图按该比例居中裁切显示：以图片短边贴合容器，
          长边两端超出部分均匀裁掉——适合把不同尺寸的案例图统一成整齐的版式。
        </div>
      </el-form-item>

      <el-divider content-position="left">分页指示条</el-divider>

      <p class="desc desc-tight">
        精选案例超过每页张数并开启轮播时，案例下方会显示分页指示条。四项缺省都等于改造前的样式，不改不会有任何视觉变化。
      </p>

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
        <div class="bg-hint">
          预设只是「一次填好这四档」的快捷方式，下面四组档位照常生效，135 种组合一种都没少。
          不在这几档里时显示「自定义」（只是状态，点了不会重置）。
        </div>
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
        <div class="bg-hint">深色胶囊是紧凑小胶囊 + 白色高亮，深浅封面都清晰、更有质感；琥珀金高级稳重，深灰对比强、浅灰柔和。</div>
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

      <p class="desc desc-tight">
        当前的封面图（业绩分类方图、精选案例图、业务服务竖版卡）<strong>已经把名称画在图片里</strong>，所以默认不在图下再写一遍。
        如果你换成了不带文字的封面图，打开对应开关，名称就会显示在图片下方。
      </p>

      <!-- 两个开关分开：分类图与服务卡常常不是同一批素材风格，
           典型情况是「分类换了素图、服务卡仍是带字卡」，共用一个开关会逼客户二选一。
           精选案例是第三块独立素材（0065），同样各自一个开关。 -->
      <el-form-item label="业绩分类名称">
        <el-switch v-model="showCategoryName" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">打开后，每个业绩分类的封面图下方显示该分类名称；没有封面图时始终显示名称。</div>
      </el-form-item>

      <el-form-item label="精选案例名称">
        <el-switch v-model="showFeaturedName" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">打开后，每张精选案例的封面图下方显示案例名称；没有封面图时始终显示名称。</div>
      </el-form-item>

      <el-form-item label="业务服务名称">
        <el-switch v-model="showServiceName" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">打开后，每张业务服务卡片下方显示该服务标题；没有封面图时始终显示标题。</div>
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
        <div class="bg-hint">
          预设只是「一次填好下面五档」的快捷方式：点完仍可逐项微调，五组档位照常生效，
          648 种组合一种都没少。不在这几档里时显示「自定义」（只是状态，点了不会重置）。
          <b>上面三个「名称」开关没打开时，这里调的对齐与字体不会显示出来</b>——
          想看到效果，先把对应的名称开关打开。
        </div>
      </el-form-item>

      <el-form-item label="名称位置">
        <el-radio-group v-model="coverNameAlign">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="left">靠左</el-radio>
          <el-radio value="center">居中</el-radio>
          <el-radio value="right">靠右</el-radio>
        </el-radio-group>
        <div class="bg-hint">默认跟随整体风格（有的风格左对齐、有的居中），升级前后观感不变。选左/中/右后，三处名称统一按此对齐。</div>
      </el-form-item>

      <el-form-item label="名称字体">
        <el-radio-group v-model="coverNameFont">
          <el-radio value="default">系统字体（默认）</el-radio>
          <el-radio value="serif">宋体</el-radio>
          <el-radio value="sans">黑体</el-radio>
          <el-radio value="yahei">微软雅黑</el-radio>
          <el-radio value="kai">楷体</el-radio>
          <el-radio value="fangsong">仿宋</el-radio>
        </el-radio-group>
        <div class="bg-hint">小程序不能动态加载字体，这五款是随包内置的字体栈；在没装该字体的手机上会自动回退到系统相近字体。</div>
      </el-form-item>

      <el-form-item label="名称字号">
        <el-radio-group v-model="coverNameSize">
          <el-radio value="large">大</el-radio>
          <el-radio value="medium">中（默认）</el-radio>
          <el-radio value="small">小</el-radio>
        </el-radio-group>
        <div class="bg-hint">名称字号只有 24–26rpx，太小时「加粗」看不出效果；想让名称更醒目，建议先调成「大」。</div>
      </el-form-item>

      <el-form-item label="名称字重">
        <el-radio-group v-model="coverNameWeight">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="bold">加粗</el-radio>
          <el-radio value="normal">常规</el-radio>
        </el-radio-group>
        <div class="bg-hint">默认跟随整体风格；「常规」用于抹掉某些风格自带的加粗效果。</div>
      </el-form-item>

      <el-form-item label="名称倾斜">
        <el-radio-group v-model="coverNameStyle">
          <el-radio value="default">跟随风格（默认）</el-radio>
          <el-radio value="italic">斜体</el-radio>
          <el-radio value="normal">常规</el-radio>
        </el-radio-group>
        <div class="bg-hint">默认跟随整体风格；「常规」用于抹掉某些风格自带的倾斜效果。</div>
      </el-form-item>

      <el-divider content-position="left">详情页时间显示</el-divider>

      <p class="desc desc-tight">
        详情页原本固定显示「更新于 + 最后一次保存时间」。这个时间是运营保存内容的时刻，
        不是案例交付时间——批量整理内容时全站案例会显示同一天，精确到秒对访客也偏噪音。
        可以调成只到日，或直接关掉。
      </p>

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

      <p class="desc desc-tight">
        名片首页第一屏的<strong>员工头像</strong>可点开名片码，<strong>企业 LOGO</strong>（未配 LOGO 时为企业简称）可点开企业码，
        便于线下出示给对方扫码，或保存图片用于台卡、易拉宝等印刷物料。
      </p>
      <el-form-item label="点击弹码">
        <el-switch v-model="showCardCodeEntry" active-text="开启" inactive-text="关闭" />
        <div class="bg-hint">默认开启，纯增量交互不改变静态观感；关掉后头像与 LOGO 恢复静态展示。</div>
      </el-form-item>
      <template v-if="showCardCodeEntry">
        <el-form-item label="入口标识">
          <el-radio-group v-model="cardCodeBadgeStyle">
            <el-radio value="corner">扫码角标</el-radio>
            <el-radio value="dot">极简圆点</el-radio>
            <el-radio value="pill">「码」小药丸</el-radio>
            <el-radio value="none">不显示标识</el-radio>
          </el-radio-group>
          <div class="bg-hint">默认「扫码角标」与既有观感一致；选「不显示标识」后头像与 LOGO 仍可点击弹码，适合熟悉入口的老员工与追求纯净版面的企业。</div>
        </el-form-item>
        <el-form-item label="弹窗背景">
          <el-radio-group v-model="codeModalStyle">
            <el-radio value="classic">纯净白</el-radio>
            <el-radio value="brand">品牌浅渐变</el-radio>
            <el-radio value="frost">磨砂玻璃</el-radio>
            <el-radio value="ink">深墨蓝</el-radio>
          </el-radio-group>
          <div class="bg-hint">默认「纯净白」；无论选哪一档，小程序码本身始终落在纯白安全区上，不影响扫码识别。</div>
        </el-form-item>
      </template>

      <el-divider content-position="left">访客留资</el-divider>

      <p class="desc desc-tight">
        名片页内容流最下方有一个<strong>「留下联系方式」</strong>入口，访客看完名片可以直接把手机号留下，
        你在后台「访客线索」里能看到并跟进。不想在名片上收线索时，把下面的开关关掉即可。
      </p>

      <el-form-item label="留资入口">
        <el-switch v-model="showLeadEntry" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">
          关掉后访客在名片页看不到这个入口，<strong>已经收到的线索不受影响</strong>，
          名片页的拨号 / 存通讯录两个按钮也不受影响。
        </div>
      </el-form-item>

      <el-form-item label="入口标题">
        <!-- 留空而不是预填「留下联系方式」：预填会被当成客户自己起的名字，
             以后改产品默认文案时这些企业就跟着不更新了。空串 = 用默认名。 -->
        <el-input v-model="leadEntryTitle" maxlength="32" placeholder="默认：留下联系方式" clearable />
        <div class="bg-hint">
          留空 = 用「<b>留下联系方式</b>」（推荐，升级后文案改进会跟着更新）。
          下面那行小字由「联系承诺」天数自动生成，不开放自由填写——客户写「尽快」而天数填 7 时，
          两句话会自相矛盾。
        </div>
      </el-form-item>

      <!-- 承诺天数与内部的 SLA 提醒天数是两件事，这里刻意分开写：
           内部那个答「几天没联系要提醒管理员」，这个答「对访客承诺几天内联系」。
           合成一处，调内部提醒阈值就会悄悄改掉对外话术。 -->
      <el-form-item label="联系承诺">
        <el-input-number v-model="leadPromiseDays" :min="0" :max="30" :step="1" controls-position="right" />
        <!-- 单位跟着值走：0 时写「天内联系」会读成「0 天内联系」，比不写还费解 -->
        <span class="lead-unit">{{ leadPromiseDays > 0 ? '天内联系' : '（不承诺）' }}</span>
        <div class="bg-hint">
          0 = <strong>不承诺</strong>，只说「我会尽快联系您」（默认）。填 N 则访客提交后看到「我会在 N 天内联系您」，最多 30 天。
          <br />
          访客实际看到的：<b class="lead-sample">{{ promisePreview }}</b>
          <br />
          这只是<strong>对访客的承诺话术</strong>，与后台「线索超时提醒」的天数是两个独立设置，互不影响。
        </div>
      </el-form-item>

      <!-- 0094：门户员工名片墙开关。平台版门户点进企业后的企业门户页会列出
           「员工名片」宫格与「查看全部同事」；不希望对外列出员工个人名片的
           企业（客户资产归公司 / 统一品牌门面等诉求）可按企业自行关闭。 -->
      <el-divider content-position="left">门户员工名片墙</el-divider>

      <p class="desc desc-tight">
        平台版门户点击企业进入<strong>企业门户页</strong>后，页面下方会列出「员工名片」宫格与「查看全部同事」入口，
        方便访客按人找同事。不希望对外列出员工个人名片的企业可在此关闭。
      </p>

      <el-form-item label="员工名片墙">
        <el-switch v-model="showTeamWall" active-text="显示" inactive-text="隐藏" />
        <div class="bg-hint">
          默认显示；关掉后企业门户页收起员工宫格整块，门户也无法查看员工名单，
          但企业的 LOGO / 电话 / 地址 / 简介 / 视频 / 精选项目 / 业务服务照常展示。
          <strong>不影响员工自己分享出去的个人名片页</strong>，与员工端「我的」页功能授权也是两件事。
        </div>
      </el-form-item>

      <el-form-item>
        <!-- 内嵌时保存由父组件切换栏右侧按钮统一提供；独立访问才在本页渲染。
             「清除背景」是跟背景字段绑定的便捷操作，留在表单内不动。 -->
        <el-button v-if="!props.embedded" type="primary" :loading="saving" @click="save">保存</el-button>
        <el-button v-if="bgImage" link @click="clearBg">清除背景</el-button>
      </el-form-item>
    </el-form>
    <ImageViewer v-if="bgViewer && bgImage" :url-list="[bgImage]" @close="bgViewer = false" />
  </el-card>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref, computed, onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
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
import UploadField from '@/components/UploadField.vue'
import ImageViewer from '@/components/ImageViewer.vue'

// embedded=true：被「小程序设置」内嵌在「名片页面样式」页签里时，不再重复自己的标题。
const props = defineProps<{ embedded?: boolean }>()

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
// 首页背景（可选增强）：空串=不设背景；遮罩 0~100
const bgImage = ref('')
// 背景原图全屏查看器（点击效果预览块打开）
const bgViewer = ref(false)
const bgMask = ref(0)
// 顶部品牌主色浓度已移到「风格模板」页签管理（与品牌配色同页，调色即看即时预览）。
// 本页不读写、不提交该字段；后端 PUT 是部分更新，故保存本页不会冲掉它。
// 首页业绩分类 / 精选案例的展示配置（0049）。缺省取上限与 static，与升级前一致。
const categoryLimit = ref(20)
const featuredCount = ref(3)
const featuredEffect = ref<FeaturedEffect>('static')
// 精选案例手势滑动翻页开关（0093）：缺省 true = 多页轮播可直接左右滑动，
// 纯增量交互，关掉后退回自动轮播 + 分页指示条。
const featuredSwipeEnabled = ref(true)
// 0094：门户员工名片墙开关，缺省 true（存量企业零突变），只有后端显式 false 才算关闭。
const showTeamWall = ref(true)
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
const showCompanyNameOnCard = ref(true)
const showCaseButton = ref(true)
const showProfileBlock = ref(true)
const showServiceBlock = ref(true)
const showMoreCases = ref(true)
const showContactPhone = ref(true)
const showContactLandline = ref(true)
const showContactEmail = ref(true)
const showContactAddress = ref(true)
const introClamp = ref(0)
const leadEntryTitle = ref('')

// ---- 预设快捷条 ----------------------------------------------------------
// 这四组的自由度大到客户不知道从哪下手：封面图名称 5 维 648 种组合、分页指示条
// 4 维 135 种、LOGO 尺寸×位置 9 种、三个标题开关 8 种。预设把常见意图做成一键。
//
// 三条不变式（改这里之前先读）：
//   1. **底层字段一个都不删**：预设只是「一次写多个 ref」，每一档仍可单独微调，
//      648 / 135 / 9 / 8 种组合没有任何一种被锁在门外。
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
// 3 × 3 = 9 种，不是 6 宫格：尺寸和位置是两个独立轴，别按「六宫格」去想。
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
const logoStyleLabel = computed(() => LOGO_STYLE_LABELS[styleId.value] || LOGO_STYLE_LABELS.default)
const logoLayout = computed(() => LOGO_STYLE_LAYOUTS[styleId.value] || 'row')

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

const order = computed(() => {
  const rest = BLOCKS.filter((b) => b !== firstBlock.value)
  return [firstBlock.value, ...rest]
})

function blockLabel(b: string) {
  return b === 'achievement' ? '经典业绩' : '业务服务'
}

async function load() {
  loading.value = true
  try {
    const d = await getHomeLayout()
    if (d && d.order && d.order.length) firstBlock.value = d.order[0]
    bgImage.value = d?.bgImage || ''
    bgMask.value = d?.bgMask || 0
    // ?? 而非 ||：0（隐藏分类网格 / 隐藏精选案例）都是合法值
    categoryLimit.value = d?.categoryLimit ?? 20
    featuredCount.value = d?.featuredCount ?? 3
    featuredEffect.value = d?.featuredEffect || 'static'
    // 缺省 true：只有后端明确下发 false 才算关闭，旧后端不下发时仍保持开启
    featuredSwipeEnabled.value = d?.featuredSwipeEnabled !== false
    showTeamWall.value = d?.showTeamWall !== false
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
    showCompanyNameOnCard.value = d?.showCompanyNameOnCard !== false
    showCaseButton.value = d?.showCaseButton !== false
    showProfileBlock.value = d?.showProfileBlock !== false
    showServiceBlock.value = d?.showServiceBlock !== false
    showMoreCases.value = d?.showMoreCases !== false
    showContactPhone.value = d?.showContactPhone !== false
    showContactLandline.value = d?.showContactLandline !== false
    showContactEmail.value = d?.showContactEmail !== false
    showContactAddress.value = d?.showContactAddress !== false
    introClamp.value = d?.introClamp ?? 0
    leadEntryTitle.value = d?.leadEntryTitle || ''
    styleId.value = d?.styleId || 'default'
    // 全部字段都回填完才置成功：中途抛错会走到 catch，那一轮不能算加载成功。
    // refreshStyle 不置这个标记——它只重读风格用于 LOGO 预览姿态，本页表单没动过。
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
    // 背景与板块顺序一起提交：bgImage 传空串即清空（后端区分「未提供」与「空串」）。
    // 顶部浓度归「风格模板」页签管理，本页不提交（后端 PUT 部分更新，不会冲掉它）；
    // 两个时间档位全量带上（不传后端会保持原值，但这里本就都渲染出来了，
    // 全量提交更符合「所见即所存」）。
    await saveHomeLayout({
      order: order.value,
      bgImage: bgImage.value,
      bgMask: bgMask.value,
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
      showCompanyNameOnCard: showCompanyNameOnCard.value,
      showCaseButton: showCaseButton.value,
      showProfileBlock: showProfileBlock.value,
      showServiceBlock: showServiceBlock.value,
      showContactPhone: showContactPhone.value,
      showContactLandline: showContactLandline.value,
      showContactEmail: showContactEmail.value,
      showContactAddress: showContactAddress.value,
      showMoreCases: showMoreCases.value,
      introClamp: introClamp.value,
      leadEntryTitle: leadEntryTitle.value,
    })
    ElMessage.success('已保存小程序展示设置')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

function clearBg() {
  bgImage.value = ''
  bgMask.value = 0
}

// 只重读「当前风格」与名片卡 6 个展示信息开关，供 MpSettings 在「风格模板」
// 保存成功后调用（一次请求，不重复拉取）：
//  · LOGO 预览的姿态跟着风格走，客户刚换完风格回来看到的必须是新姿态；
//  · 名片卡 6 个开关与风格页 chips 是同一组字段，那边刚保存，本页若先打开过、
//    一直挂着，旧值再保存会把刚改的开关覆盖回去。
// 刻意不调 load()——那会把本页还没保存的编辑（背景图、板块顺序、档位）一起冲掉。
async function refreshStyle() {
  try {
    const d = await getHomeLayout()
    styleId.value = d?.styleId || 'default'
    showCompanyNameOnCard.value = d?.showCompanyNameOnCard !== false
    showCaseButton.value = d?.showCaseButton !== false
    showContactPhone.value = d?.showContactPhone !== false
    showContactLandline.value = d?.showContactLandline !== false
    showContactEmail.value = d?.showContactEmail !== false
    showContactAddress.value = d?.showContactAddress !== false
  } catch {
    /* 拦截器已提示；预览退回上一次的风格，不影响本页保存 */
  }
}

onMounted(load)

// 内嵌在「小程序设置」时，父组件用 ref 调这里的 load/save 来驱动切换栏右侧按钮的
// loading 态；首页样式页无「未填完不可保存」的限制，故不暴露 disabled 判定。
defineExpose({ load, save, loading, saving, refreshStyle, loadOk, canSave })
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
.desc {
  color: #606266;
  font-size: 13px;
}
/* 夹在两组表单之间的说明段：上下留白交给 el-form-item，自身别再撑开 */
.desc-tight {
  margin: 0 0 8px;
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
  margin-top: 6px;
  color: #909399;
  font-size: 12px;
  line-height: 1.6;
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
.mask-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}
.mask-val {
  width: 44px;
  flex-shrink: 0;
  color: #606266;
  font-size: 13px;
  text-align: right;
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
/* 效果预览：按真机首页版式复刻的中性占位示意图——
   背景整幅铺底（含顶部）+ 黑遮罩 + 半透明白卡片 + 悬浮操作条。
   以前只有一张图 + 一个白方块，客户看不出深浅是否合适（2026-11-25 用户反馈）。 */
.bg-preview {
  position: relative;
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
</style>
