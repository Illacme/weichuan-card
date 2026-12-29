<template>
  <el-card :class="{ 'phone-mode': isPhone }">
    <div class="page-bar">
      <h3>公司简介</h3>
      <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
    </div>

    <el-form :model="form" label-width="140px" style="max-width: 680px">
      <el-form-item label="简介文字">
        <template #label>简介文字 <FieldHelp v-bind="HELP.introText" /></template>
        <el-input v-model="form.introText" type="textarea" :rows="5" placeholder="首页简介区文字" />
      </el-form-item>

      <!-- 简介展示档位（大/中/小/关闭）已迁到
           「小程序设置 → 名片页面样式」页签，与首页背景、板块顺序等版式配置放一起。 -->

      <el-form-item label="视频来源">
        <template #label>视频来源 <FieldHelp v-bind="HELP.videoSource" /></template>
        <el-select v-model="sourceUi" style="width: 100%; max-width: 280px">
          <el-option label="不展示视频（显示封面）" value="none" />
          <el-option label="微信视频号（推荐）" value="channels" />
          <el-option label="自托管 MP4（上传或直链）" value="mp4" />
          <el-option label="腾讯视频（插件）" value="tencent" :disabled="!vcap.tencentVideo" />
        </el-select>
      </el-form-item>

      <!-- 视频号档：顺序按**依赖**排，不按「哪个概念更重要」排。
           先给「播什么」——视频号 ID（哪个号）、feedId（哪一条）、feed-token（跨主体替代）；
           最后才选「怎么播」。播放方式放末尾是有意的：选「跳转」硬性要求 ID + feedId 同时存在，
           把开关摆在两个字段前面，就成了「先让你选、选完才告诉你缺东西」。
           凭证区内部也是依赖顺序：ID 定位视频号 → feedId 定位视频 → token 是同主体的替代品，
           放最后且与 feedId 相邻说明「二选一」。 -->
      <template v-if="form.videoSource === 'channels'">
        <!-- 视频号是四档里条件最绕的一档：内嵌看着体验最好，但同主体 / 跨主体走的是两条完全不同的凭证路径。
             把「先选哪条路」摆在字段前面，客户才不会拿一个不完整的 token 配出一张只显示封面的名片。 -->
        <div class="channels-guide">
          <div class="channels-guide-title">先选一条路：视频号怎么接进来</div>
          <div class="channels-guide-row is-best">
            <span class="channels-guide-tag">推荐 · 同主体</span>
            <span>视频号与小程序<strong>同主体</strong>（或已在开放平台关联）：填 <code>feedId</code>，内嵌播放最稳定。</span>
          </div>
          <div class="channels-guide-row is-token">
            <span class="channels-guide-tag">跨主体</span>
            <span>小程序须为<strong>非个人主体</strong>，且要拿到完整的 <code>feed-token</code>；条件多、不能自动播放。</span>
          </div>
          <div class="channels-guide-row is-redirect">
            <span class="channels-guide-tag">最省事</span>
            <span>只求能播、接受访客跳出去：填<strong>视频号 ID + feedId</strong> 并选「跳转打开」，无主体限制。</span>
          </div>
        </div>

        <el-form-item label="视频号 ID">
          <template #label>视频号 ID <FieldHelp v-bind="HELP.videoChannelId" /></template>
          <el-input v-model="form.videoChannelId" placeholder="sph 开头，视频号助手首页可查看" />
        </el-form-item>

        <el-form-item label="视频 feedId">
          <template #label>视频 feedId <FieldHelp v-bind="HELP.videoFeedId" /></template>
          <el-input v-model="form.videoFeedId" placeholder="视频号助手 → 动态管理 → 复制 feedId" />
        </el-form-item>

        <el-form-item label="feed-token">
          <template #label>feed-token <FieldHelp v-bind="HELP.videoFeedToken" /></template>
          <el-input
            v-model="form.videoFeedToken"
            :disabled="isChannelsRedirect"
            placeholder="跨主体才填：MP 平台开权限后移动端复制"
          />
          <!-- 只保留「当前填法不生效」这类当场要处理的动态警告；静态说明收进 ? 里 -->
          <InlineNotice v-if="form.videoFeedId.trim()" class="hint hint-warn" tone="warn">
            已经填了 feedId，<strong>这一项不会生效</strong>；跨主体请先把上面的 feedId 清空。
          </InlineNotice>
          <InlineNotice v-if="isChannelsRedirect" class="hint hint-warn" tone="warn">
            跳转播放用不到它。已填内容会保留，<strong>切回内嵌播放后继续生效</strong>。
          </InlineNotice>
          <InlineNotice v-if="tokenLooksBroken" class="hint hint-warn" tone="danger">
            feed-token 看起来<strong>没复制完整</strong>：完整值应以 <code>token/</code> 开头，是一长串。
            请按上面的接入指引重新获取；不完整的 token 在真机上只会显示封面。
          </InlineNotice>
        </el-form-item>

        <el-form-item label="播放方式">
          <template #label>播放方式 <FieldHelp v-bind="HELP.videoPlayMode" /></template>
          <el-radio-group v-model="form.videoChannelPlayMode">
            <el-radio value="embed">内嵌播放（留在本页）</el-radio>
            <el-radio value="redirect" :disabled="!canRedirect">跳转打开视频号</el-radio>
          </el-radio-group>
          <InlineNotice v-if="!canRedirect" class="hint hint-warn" tone="warn">
            还缺<strong>{{ missingForRedirect }}</strong>，补齐后「跳转打开」才可选。
          </InlineNotice>
          <InlineNotice v-if="embedMissingCredential" class="hint hint-warn" tone="danger">
            <strong>当前内嵌播放不会播视频。</strong>
            至少要填 feedId（同主体）或完整的 feed-token（跨主体）；现在保存，访客在真机上只会看到封面图。
            不确定怎么选，请看上方的接入指引。
          </InlineNotice>
        </el-form-item>
      </template>

      <!-- 腾讯视频档：vid 是唯一取片凭证（腾讯视频播放页 URL 末段），插件自带 bindplay
           所以 video_play 埋点也能记上——这是它相对视频号档的第二个好处 -->
      <template v-else-if="form.videoSource === 'tencent'">
        <el-alert v-if="!vcap.tencentVideo" type="warning" :closable="false" show-icon class="cap-alert">
          <template #title>{{ vcap.tencentReason || '当前部署未启用腾讯视频插件' }}</template>
        </el-alert>
        <el-form-item v-if="vcap.tencentVideo" label="视频 vid">
          <template #label>视频 vid <FieldHelp v-bind="HELP.videoVid" /></template>
          <el-input v-model="form.videoVid" placeholder="如 n0041aa087e（腾讯视频播放页地址末段）" />
        </el-form-item>
        <!-- 自动播放：腾讯视频插件的 autoplay **默认是 true**（与微信原生 video 相反），
             不显式关掉的话，访客一进名片页就带声音自己播起来。
             默认关（数据库默认 0）：名片页是被动打开的落地页，突然出声是负面体验。 -->
        <el-form-item v-if="vcap.tencentVideo" label="自动播放">
          <template #label>自动播放 <FieldHelp v-bind="HELP.videoAutoplay" /></template>
          <el-switch v-model="form.videoAutoplay" />
        </el-form-item>
      </template>

      <!-- 自托管 MP4 档：「上传到云存储」与「填写直链」在**小程序端完全等价**——
           company-video 里两者是同一个分支，都渲染原生 <video src>，访客看不出区别。
           差别只在「文件怎么放上去」，所以合成一档、内部二选一，
           不再让客户对着两个效果一样的选项猜。存库时仍分别写 upload / url。 -->
      <template v-else-if="isMp4">
        <!-- 历史配置落在不可用环境（以前配了 upload，现在存储退回本地磁盘）：
            不能静默改档，否则一保存就把客户的配置换掉了，只提示并让他自己选。 -->
        <el-alert v-if="mp4Mode === 'upload' && !cap.videoUpload" type="warning" :closable="false" show-icon class="cap-alert">
          <template #title>{{ cap.reason || '当前存储配置不支持视频上传' }}</template>
        </el-alert>

        <el-form-item label="交付方式">
          <template #label>交付方式 <FieldHelp v-bind="HELP.mp4Mode" /></template>
          <el-radio-group v-model="mp4Mode">
            <el-radio value="upload" :disabled="!cap.videoUpload">上传到云存储</el-radio>
            <el-radio value="url">填写 MP4 地址</el-radio>
          </el-radio-group>
          <InlineNotice v-if="!cap.videoUpload" class="hint hint-warn" tone="warn">
            {{ cap.reason || '当前存储配置不支持视频上传' }}
          </InlineNotice>
        </el-form-item>

        <!-- 复用通用上传组件（内部优先走直传预签名，失败回退普通上传） -->
        <el-form-item v-if="mp4Mode === 'upload' && cap.videoUpload" label="视频文件">
          <template #label>视频文件 <FieldHelp v-bind="HELP.videoFile" /></template>
          <UploadField
            v-model="uploadUrl"
            :multiple="false"
            accept="video/mp4"
            list-type="text"
            hide-library
            :max-m-b="cap.videoMaxMb"
            :tip="`仅支持 mp4，单文件 ≤${cap.videoMaxMb}MB`"
          />
        </el-form-item>

        <el-form-item v-if="mp4Mode === 'url'" label="MP4 地址">
          <template #label>MP4 地址 <FieldHelp v-bind="HELP.videoUrl" /></template>
          <!-- 占位符不再写死「https:// 开头」：CDN 只开了 http 的客户会以为自己填不了。
               http 能存也能播（下方有明文风险的提示），不该在输入框里先劝退。 -->
          <el-input v-model="externalUrl" placeholder="mp4 地址（http:// 或 https://）" />
        </el-form-item>

        <!-- 把最终要写进库的地址摆出来，并允许点开验证。
             小程序播不出来时，九成是这个地址本身在浏览器里就打不开
             （CDN 证书失效 / 对象不存在 / 相对路径没拼绝对 / 私有桶没签名）。
             不给这一行，客户只能对着小程序的黑屏 00:00 猜。 -->
        <el-form-item v-if="activeVideoUrl" label="最终播放地址">
          <template #label>最终播放地址 <FieldHelp v-bind="HELP.finalUrl" /></template>
          <div class="video-url-check">
            <a v-if="canOpenVideoUrl" :href="activeVideoUrl" target="_blank" rel="noopener noreferrer">{{ activeVideoUrl }}</a>
            <span v-else>{{ activeVideoUrl }}</span>

            <!-- 地址拼错是最常见的黑屏原因：这句用 ! 提醒，带出三个高频关键词，
                 展开的 ? 里还有完整规则；两处措辞不许各写一份导致互相打架。 -->
            <InlineNotice class="hint" tone="info">
              打开能播，小程序里才有戏。若对象存储文件名带<strong>目录前缀</strong>，「文件访问基址」也要带同样前缀；改完只影响新上传，已保存的地址要<strong>重新上传</strong>。
            </InlineNotice>
            <InlineNotice v-if="mainHttpHint" class="hint hint-warn" tone="danger">
              {{ mainHttpHint }}
            </InlineNotice>

            <div class="probe-row">
              <el-button size="small" :loading="probeLoading.main" :disabled="!canProbe(activeVideoUrl)" @click="testUrl('main')">
                测试地址
              </el-button>
              <InlineNotice v-if="!canProbe(activeVideoUrl)" class="hint" tone="info">
                站内相对路径请在浏览器里点开链接确认；服务端只测 http(s) 绝对地址
              </InlineNotice>
            </div>
            <div v-if="probeResult.main" class="probe-result" :class="probeOk.main ? 'is-ok' : 'is-bad'">
              {{ probeResult.main }}
            </div>
            <InlineNotice class="hint" tone="info">
              「测试地址」只是服务器发一次 HEAD，能通不代表手机一定能播，最后仍要在真机确认。
            </InlineNotice>
          </div>
        </el-form-item>
      </template>

      <!-- 兜底：四种视频档都可能播不出来，配置形态保持一致。
           但两条地址各占一个槽：channels / tencent 用 form.videoUrl（该档下它没有别的用途），
           upload / url 用 form.videoBackupUrl —— videoUrl 在主源保存时会被 videoUrlToSave()
           覆盖，复用就会把用户填的备用地址悄悄丢掉。 -->
      <el-form-item v-if="needFallback" label="兜底 MP4">
        <template #label>兜底 MP4 <FieldHelp v-bind="HELP.fallback" /></template>
        <el-checkbox v-model="form.videoFallbackUrl">
          {{ isMp4 ? '主 MP4 加载失败时切换到备用地址' : '主源播放失败时改用 MP4' }}
        </el-checkbox>
        <el-input
          v-if="form.videoFallbackUrl && isMp4"
          v-model="form.videoBackupUrl"
          class="fallback-input"
          placeholder="备用 mp4 地址（建议与主源用不同域名 / CDN）"
        />
        <el-input
          v-else-if="form.videoFallbackUrl"
          v-model="form.videoUrl"
          class="fallback-input"
          placeholder="兜底用的 mp4 地址（云存储或任意 CDN 均可）"
        />
        <InlineNotice v-if="form.videoFallbackUrl" class="hint" tone="info">
          主视频打不开时才用备用地址，<strong>只切一次</strong>；备用地址<strong>不能与主视频地址相同</strong>，最好换个域名或 CDN。
        </InlineNotice>
        <!-- 只提示、不拦截：同源的 http/https 写入侧已经宽容（否则「什么都没改、点保存就报
             地址不合法」，第五十九轮上线时真实发生过）。文案与主视频地址共用 httpPlainHint，
             两处不许各写一份。 -->
        <InlineNotice v-if="form.videoFallbackUrl && fallbackHttpHint" class="hint hint-warn" tone="danger">
          {{ fallbackHttpHint }}
        </InlineNotice>
        <!-- 四档共用一个按钮，但测的是各自的地址槽（fallbackUrlValue）：
             自托管 MP4 取 videoBackupUrl，视频号/腾讯视频取 videoUrl。别写成固定取某一列。 -->
        <div v-if="form.videoFallbackUrl" class="probe-row">
          <el-button size="small" :loading="probeLoading.backup" @click="testUrl('backup')">测试兜底地址</el-button>
        </div>
        <div v-if="form.videoFallbackUrl && probeResult.backup" class="probe-result" :class="probeOk.backup ? 'is-ok' : 'is-bad'">
          {{ probeResult.backup }}
        </div>
        <!-- 这里刻意不把备用地址再回显一遍（2026-11-06 用户反馈「为什么还显示个备用地址」）。
             上面的「最终播放地址」必须单列，因为它是 videoUrlToSave() 按档位算出来的，
             输入框里看到的未必是写库值；而 form.videoBackupUrl 原样写库、没有任何计算，
             再摆一个「备用地址：」只是把输入框里的内容重复一遍，反而像存在第二份配置。 -->
      </el-form-item>

      <el-form-item label="封面 / 占位图">
        <template #label>封面 / 占位图 <FieldHelp v-bind="HELP.cover" /></template>
        <UploadField v-model="form.cover" :multiple="false" accept="image/*" library-type="cover" />
      </el-form-item>

      <el-form-item>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { reactive, ref, computed, watch, onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import {
  getCompanyProfile,
  saveCompanyProfile,
  probeVideoUrl,
  getUploadCapability,
  getVideoCapability,
  type UploadCapability,
  type VideoCapability,
} from '@/api/content'
import UploadField from '@/components/UploadField.vue'
import FieldHelp from '@/components/FieldHelp.vue'
import InlineNotice from '@/components/InlineNotice.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：表单铺满、视频号接入指引取消 140px 左缩进并改竖排，避免窄屏被挤成细条。
const { isPhone } = useBreakpoint()

// 每个配置项的「功能 / 值来源 / 规则限制」集中在这里，模板只挂一个 FieldHelp 徽标。
// 早先这些说明是常驻的大段 .hint，页面一进来像说明书；现在默认只留一个 ?，
// 指针停留 / 点击才展开，客户能按同一套结构逐项查、逐项填。
//
// 文案里几处是踩过坑才定下来的口径，改的时候别顺手「简化」掉：
// ① feed-token 的 24 小时是「复制入口窗口」，不是 token 值本身过期；
// ② feedId 与 feed-token 同填时以 feedId 为准，跨主体必须清空 feedId；
// ③ 跳转播放只认视频号 ID + feedId，wx.openChannelsActivity 不收 feed-token。
const HELP = {
  introText: {
    title: '简介文字',
    usage: '写在这里的字，会显示在名片首页的简介区。',
    source: '您自己填写，保存后重新进入小程序就能看到。',
    rules: '普通文字即可；留空就不显示这一段。',
    note: '字大字小在「小程序设置 → 名片页面样式」里调，这里不用管。',
  },
  videoSource: {
    title: '视频来源',
    usage: '决定名片页里播什么：视频号、自己上传的视频、腾讯视频，或者只放一张封面图。',
    source: '从下拉框里选一种。微信视频号最省事：视频放微信，您不用付存储和流量费。',
    rules:
      '选「自托管 MP4」要花您自己的云存储和流量；选「腾讯视频」要先在功能开关里打开，并在小程序后台授权插件。',
    note: '视频号封面上的名称和推荐角标是微信自带的，去不掉；想画面干净就选 MP4。',
  },
  videoChannelId: {
    title: '视频号 ID',
    usage: '告诉微信要播放哪个视频号。选「跳转打开」时必填。',
    source: '打开视频号助手，首页就能看到，一般以 sph 开头。',
    rules: '内嵌播放也建议填。只填它还不够，还要填下面的 feedId 才能指定具体哪条视频。',
  },
  videoFeedId: {
    title: '视频 feedId',
    usage: '告诉微信要播放这个号里的哪一条视频。',
    source: '视频号助手 → 动态管理 → 找到那条视频 → 复制 feedId。',
    rules: '小程序和视频号是同一个主体（或在开放平台里关联）时用它，填一次长期有效。',
    note:
      '如果和下面的 feed-token 都填了，微信只认 feedId；跨主体时要把这里清空。纯图片的视频号内容不支持内嵌。跳转播放也必须填本项。',
  },
  videoFeedToken: {
    title: 'feed-token',
    usage: '视频号和小程序不是同一个主体时，用它来放行内嵌播放。',
    source:
      '在 MP 平台打开「获取视频号视频 ID 权限」，同一操作者在手机上复制；完整值以 token/ 开头，是很长的一串。',
    rules:
      '小程序必须是非个人主体，访客微信版本要支持（基础库 2.31.1 以上）；这种方式不允许自动播放，访客要自己点。',
    note:
      '24 小时说的是「开权限后多久还能复制」，不是 token 会过期；完整复制出来的 token 可以一直用，不必反复重取。报错 1416106 通常是复制不全或和小程序不匹配。',
  },
  videoPlayMode: {
    title: '播放方式',
    usage: '决定访客点视频后，是在名片页里直接看，还是跳到视频号去看。',
    source: '默认「内嵌播放」；想让访客跳出去就用「跳转打开」。',
    rules: '内嵌：留在本页，访客不离开小程序。跳转：会离开小程序，也记不到播放统计，但不限主体。',
    note:
      '跳转必须同时填视频号 ID 和 feedId，而且不认 feed-token；跳转后视频由视频号页面加载，所以这一档不再提供兜底 MP4。',
  },
  videoVid: {
    title: '视频 vid',
    usage: '腾讯视频插件靠这个编号找到视频。',
    source: '把视频传到腾讯视频并过审，播放页网址里 page/ 和 .html 中间那段就是 vid。',
    rules: '只能填腾讯视频的 vid，填 mp4 网址没用；没过审的视频播不出来。',
    note: '免费版插件片头广告去不掉；创作号上传时选「企业 / 商业」分类更稳。',
  },
  videoAutoplay: {
    title: '自动播放',
    usage: '控制访客一进名片页，视频是不是自己开始播。',
    source: '开关状态就是保存的值。',
    rules: '建议保持关闭。腾讯视频插件默认会自动播，所以这里必须显式关掉，否则访客一进来就带声音播放。',
    note: '改完保存，重新进入小程序即可生效。',
  },
  mp4Mode: {
    title: '交付方式',
    usage: '决定视频文件怎么放到网上：由我们帮您传，或者您自己给一个网址。',
    source: '上传走已配置的对象存储；直链由您提供。两种方式在小程序里看起来完全一样。',
    rules: '上传时单个文件不能超过能力上限；存储费、流量费和视听资质都由您自己负责。',
  },
  videoFile: {
    title: '视频文件',
    usage: '把视频传到后台配置的对象存储，上传完地址会自动填好。',
    source: '浏览器直接传到 OSS / COS / MinIO，不经过应用服务器。',
    rules: '只支持 mp4，大小不能超过上面的上限；如果对象存储没配跨域规则，会退回服务器中转，大文件会慢。',
  },
  videoUrl: {
    title: 'MP4 地址',
    usage: '直接填写一个已经能在网上打开播放的 MP4 网址。',
    source: '您自己的 CDN 或对象存储链接都可以。',
    rules: '先用浏览器打开试试，能播再填；正式环境请用 https。http 能存，但微信对明文地址的支持在变化，真机可能黑屏。',
    note: '我们不托管这个文件，流量费由存储服务商收取，视听资质要自行具备。',
  },
  finalUrl: {
    title: '最终播放地址',
    usage: '这里显示的是实际保存、也是小程序真正去播的地址。视频黑屏时先看这里。',
    source: '上传档取上传得到的地址，直链档取您填写的地址，自动算出来，不用手填。',
    rules:
      '点开链接应该能直接播放。如果对象存储里文件名带目录前缀（如 aitel/xxx.mp4），「文件访问基址」也要带同样前缀，不然会拼出一个 404 地址；改配置只影响新上传，已保存的地址要重新上传才会更新。',
    note: '「测试地址」只是服务器发一次 HEAD，成功不代表手机一定能播。',
  },
  fallback: {
    title: '兜底 MP4',
    usage: '主视频播不出来时，自动换一段 MP4 接着播，避免访客看到黑屏。',
    source: '自托管 MP4 档填「备用地址」；视频号 / 腾讯视频档填「兜底地址」。',
    rules:
      '只切一次；备用地址不能与主视频地址相同，最好换一个域名或 CDN；开着但不填地址会被拦下不能保存。跳转播放档不需要兜底。',
    note: '填完先在浏览器里打开一次，确认备用视频本身能播。',
  },
  cover: {
    title: '封面 / 占位图',
    usage: '视频还没加载出来时显示这张图；选「不展示视频」时，它就是名片页上的主图。',
    source: '从图库选一张，或本地上传。',
    rules: '建议用竖版、和名片配色一致的图；不填这一块就空着。',
  },
}

const loading = ref(false)
const saving = ref(false)
const form = reactive({
  id: 1,
  introText: '',
  videoSource: 'none',
  videoChannelId: '',
  // 视频号档播放方式：embed=<channel-video> 原位内嵌（历史行为），
  // redirect=wx.openChannelsActivity 跳转打开视频号视频页。
  videoChannelPlayMode: 'embed',
  videoFeedId: '',
  videoFeedToken: '',
  videoVid: '',
  videoUrl: '',
  videoFallbackUrl: false,
  // 自托管 MP4 档的备用地址。与主源、与「视频号/腾讯视频的兜底地址」都分开存：
  // 一个 videoUrl 装不下三条语义，共用就会在保存时互相覆盖。
  videoBackupUrl: '',
  videoAutoplay: false,
  cover: '',
})

// 「自托管 MP4」两种交付方式各自的值，**不能共用一个字段**。
//
// 踩过的坑：upload 与 url 曾经共用 form.videoUrl，于是从「填写 MP4 地址」
// 切到「上传到云存储」时，上传组件把那个外部链接当成「已选中的视频文件」
// 显示出来（`video-langhui....mp4` + 一个绿色对勾）——看起来像已经上传好了，
// 实际那个文件根本不在云存储里。反过来也成立：上传得到的地址会跑进直链输入框。
//
// 四个来源各占一个槽，切换交付方式时谁都不动，只按当前档位取用：
//   uploadUrl          云存储上传得到的地址
//   externalUrl        手填的外部直链
//   form.videoUrl      视频号 / 腾讯视频档的「兜底 MP4」（后端只有这一个字段装它）
//   form.videoBackupUrl 自托管 MP4 档的「备用 MP4」（主源失败时切换）
// 后两个不能合并：自托管档保存时 videoUrl 会被主源覆盖。
const uploadUrl = ref('')
const externalUrl = ref('')

// 存储能力：决定「云存储上传」档可选与否。探测失败按不可用处理（界面禁用并给出原因）。
const cap = ref<UploadCapability>({
  driver: 'unknown',
  presign: false,
  videoUpload: false,
  videoMaxMb: 100,
  reason: '',
})

// 视频来源能力：决定「腾讯视频」档可选与否（部署级开关，探测失败按不可用处理）。
const vcap = ref<VideoCapability>({ tencentVideo: false, tencentReason: '' })

// 四种视频档都可能播不出来：视频号（组件报错 / feed-token 失效）、
// 腾讯视频（插件未授权 / vid 未过审）、自托管 MP4（CDN 证书失效、对象被删、域名欠费）。
// 所以四档都给同样的兜底配置，只有 none（本来就不展示视频）不需要。
//
// 例外是「跳转播放」：点封面后访客已经离开小程序，视频由视频号页面自己加载，
// 主源失败这件事在小程序里根本不会发生，兜底 MP4 永远不会被触发。
// 摆一个「配了也不生效」的开关比不摆更糟（客户会以为已经做了兜底），所以这一档不给。
//
// 但「兜底地址」不是同一个槽：
//   channels / tencent → form.videoUrl（这两档下它没有别的用途）
//   upload / url       → form.videoBackupUrl（videoUrl 在主源保存时会被 videoUrlToSave()
//                        覆盖，复用就等于把用户填的备用地址悄悄丢掉）
const isChannelsRedirect = computed(
  () => form.videoSource === 'channels' && form.videoChannelPlayMode === 'redirect'
)
const needFallback = computed(() => form.videoSource !== 'none' && !isChannelsRedirect.value)

// ---- 自托管 MP4：把 upload 与 url 合成一档 ----
//
// 为什么合：小程序端 company-video 里两者是**同一个分支**
// （`if ((source === 'upload' || source === 'url') && url) return 'mp4'`），
// 都渲染原生 <video src>，访客看到的一模一样。差别只在「文件怎么放上去」：
//   upload 我们帮客户传到已配置的对象存储（客户不必自己有存储）
//   url    客户填一个现成的 https mp4
// 并列成两个平级选项，客户只能对着两个效果相同的选项猜「到底选哪个」。
//
// 存库时仍分别写 upload / url：后端取值、历史数据、开放接口、小程序组件全都不动，
// 合并只发生在后台这一层。所以「videoSource === 'upload' || 'url'」这个判断是
// 存量的兼容点——历史配置回显也靠它。
const isMp4 = computed(() => form.videoSource === 'upload' || form.videoSource === 'url')

// 下拉的界面值：mp4 ←→ upload/url 的映射。写回时只改 videoSource，不新增字段。
const sourceUi = computed({
  get: () => (isMp4.value ? 'mp4' : form.videoSource),
  set: (v: string) => {
    if (v !== 'mp4') {
      form.videoSource = v
      return
    }
    // 从别的档切进来：能上传就默认上传（客户最省事），
    // 不能上传就直接落到直链——否则一进来就看到一个灰掉的单选项。
    form.videoSource = cap.value.videoUpload ? 'upload' : 'url'
  },
})

// 子选择。它就是 videoSource 本身，不另存一份状态：
// 两份状态一旦不同步，界面显示「上传」而库里存的是 url，保存后视频就没了。
const mp4Mode = computed({
  get: () => (form.videoSource === 'url' ? 'url' : 'upload'),
  set: (v: string) => {
    form.videoSource = v === 'url' ? 'url' : 'upload'
  },
})

// ---- 视频号播放方式：内嵌播放 vs 跳转打开 ----
//
// 两者是官方并列能力，差别不在「效果好坏」，而在「访客是否离开小程序」：
// embed 用 <channel-video> 原位播放；redirect 用 wx.openChannelsActivity 跳到视频号视频页。
// 必须由客户显式选择，不能按 feedId / feed-token 自动切换——自动切换会把
// 「要求原位播放」和「接受跳走播放」混成一件事，出问题也说不清当时走的哪条路。
//
// redirect 的硬前提：官方接口只认 finderUserName（视频号 ID）+ feedId，
// feed-token 在这个接口里没有位置，所以两个字段缺一个就不让选。
const canRedirect = computed(() => !!form.videoChannelId.trim() && !!form.videoFeedId.trim())
const missingForRedirect = computed(() => {
  const missing: string[] = []
  if (!form.videoChannelId.trim()) missing.push('视频号 ID')
  if (!form.videoFeedId.trim()) missing.push('feedId')
  return missing.join(' 和 ')
})

// 内嵌播放看着是「默认档」，实际凭证要求比跳转苛刻：
// 同主体要有 feedId，跨主体要有完整的 feed-token。截图里客户填的是
// `AThgKwzk` 这种短值（没有 token/ 前缀），几乎必然是复制被截断，
// 真机只会显示封面。所以界面实时告知 + 保存前再拦一道，不能让这种配置静默存下去。
const tokenLooksBroken = computed(
  () =>
    form.videoSource === 'channels' &&
    !isChannelsRedirect.value &&
    !!form.videoFeedToken.trim() &&
    !/^token\//i.test(form.videoFeedToken.trim())
)
const embedMissingCredential = computed(
  () =>
    form.videoSource === 'channels' &&
    !isChannelsRedirect.value &&
    !form.videoFeedId.trim() &&
    !form.videoFeedToken.trim()
)

// 当前会写进库、也最终交给小程序 <video src> 的那个地址。
// 保存与「最终播放地址」展示必须取同一个值，所以抽成一份：
// 两处各写一遍三元表达式，改一处漏一处就是「显示的和存的不是一回事」。
function videoUrlToSave(): string {
  return form.videoSource === 'upload'
    ? uploadUrl.value
    : form.videoSource === 'url'
      ? externalUrl.value
      : form.videoUrl
}

// 只在「自托管 MP4」档展示：其余档位下这一列装的是兜底地址，
// 它已经有自己的输入框，再摆一遍只会让人分不清哪个才是主视频源。
const activeVideoUrl = computed(() => (isMp4.value ? videoUrlToSave() : ''))
// 只有 http(s) 绝对地址与站内相对路径才允许变成可点链接。
// videoUrl 是后台自由文本，直接绑 href 的话 `javascript:` 之类会变成可点链接；
// 非预期格式只作纯文本展示（仍能看出填了什么，便于排查）。
const canOpenVideoUrl = computed(() => /^(https?:\/\/|\/)/i.test(activeVideoUrl.value))

// 兜底地址：四档共用 videoFallbackUrl 这一个开关，但地址槽按档位分开。
// 校验「开了兜底却没填地址」也必须按槽取值，否则 MP4 档会拿主源地址冒充备用地址，
// 拦不住真正没填的情况（主源永远非空）。
const fallbackUrlValue = computed(() => (isMp4.value ? form.videoBackupUrl : form.videoUrl))

// 「地址是 http 明文」的统一口径，主源与兜底共用一份：两处各写一遍，改一处漏一处
// 就是同一件事在界面上有两种说法。
// 为什么只提示不拦截：媒体资源的 src 历史上不校验业务域名，http 在真机上能播；
// 但微信在收紧（基础库 3.8.7 起 image 在开发版/体验版已不支持 http 图片）。
// 拦下来会把「存量地址 + 什么都没改」的客户卡死在保存按钮上——第五十九轮真实发生过。
function httpPlainHint(scene: string): string {
  return (
    '地址是 http://：可以保存，但微信在收紧明文资源（基础库 3.8.7 起 image 在开发版 / 体验版' +
    '已不支持 http 图片），生产环境请务必用 https://，否则可能「配置看着正常、' +
    scene +
    '」。'
  )
}

// 主视频地址（只有 MP4 档才有；其余档位 activeVideoUrl 恒为空）。
const mainIsHttp = computed(() => /^http:\/\//i.test(activeVideoUrl.value.trim()))
const mainHttpHint = computed(() => (mainIsHttp.value ? httpPlainHint('真的播起来时黑屏') : ''))

const fallbackIsHttp = computed(() => /^http:\/\//i.test(fallbackUrlValue.value.trim()))
const fallbackHttpHint = computed(() =>
  fallbackIsHttp.value ? httpPlainHint('真到兜底时黑屏') : ''
)

// ---- 「测试地址」：两个槽各自的结果，互不覆盖 ----
// 之所以不共用一个 result：主源与兜底地址常常一好一坏，同时把结论摆出来才看得出
// 「备用也挂了」还是「备用是好的、只是主源配错」。
type ProbeKey = 'main' | 'backup'
const probeLoading = reactive<Record<ProbeKey, boolean>>({ main: false, backup: false })
const probeResult = reactive<Record<ProbeKey, string>>({ main: '', backup: '' })
const probeOk = reactive<Record<ProbeKey, boolean>>({ main: false, backup: false })

function clearProbe(key: ProbeKey) {
  probeResult[key] = ''
  probeOk[key] = false
}

// 地址一改，上一次的结论立刻作废。留着「✓ 可访问」却指向一个已经改过的地址，
// 比不显示更危险——用户会以为新地址也验过了。多源 watch 分别比对新旧值，
// 只清真正变了的那一侧，别把另一条刚测好的结果一起抹掉。
watch([activeVideoUrl, fallbackUrlValue], ([newMain, newBackup], [oldMain, oldBackup]) => {
  if (newMain !== oldMain) clearProbe('main')
  if (newBackup !== oldBackup) clearProbe('backup')
})

// 服务端只接 http(s) 绝对地址；站内 /uploads/... 相对路径由浏览器点开链接自查，
// 不能拿去让服务器探自己（那正是 SSRF 要挡的形态）。
function canProbe(url: string): boolean {
  return /^https?:\/\//i.test((url || '').trim())
}

async function testUrl(key: ProbeKey) {
  const url = (key === 'main' ? activeVideoUrl.value : fallbackUrlValue.value).trim()
  clearProbe(key)
  if (!url) {
    ElMessage.warning('请先填写地址')
    return
  }
  if (!canProbe(url)) {
    probeResult[key] = '站内相对路径请在浏览器里点开链接确认；服务端只测 http(s) 绝对地址'
    return
  }
  probeLoading[key] = true
  try {
    const r = await probeVideoUrl(url)
    probeOk[key] = !!r.reachable
    probeResult[key] = r.message || (r.reachable ? '地址可访问' : '地址不可访问')
  } catch (e: any) {
    // 接口层用了 __silent，拦截器不弹红条，错误文案（含后端拦下的原因）在这里落地
    probeOk[key] = false
    probeResult[key] = e?.message || '探测失败，请稍后重试'
  } finally {
    probeLoading[key] = false
  }
}

async function load() {
  loading.value = true
  try {
    const d = await getCompanyProfile()
    Object.assign(
      form,
      {
        videoSource: 'none',
        videoChannelId: '',
        videoChannelPlayMode: 'embed',
        videoFeedId: '',
        videoFeedToken: '',
        videoVid: '',
        videoUrl: '',
        videoFallbackUrl: false,
        // 后加的列：历史行没有这一项，必须给默认值，否则切档时残留上一次的值
        videoBackupUrl: '',
        videoAutoplay: false,
      },
      d
    )
    // 该列是后加的，历史行可能为空串
    form.videoSource = d.videoSource || 'none'
    // 播放方式同为新列：空串 / 脏值一律回落到内嵌播放（= 升级前行为），
    // 否则单选组会因为值不在枚举里而显示成「两个都没选中」。
    form.videoChannelPlayMode = d.videoChannelPlayMode === 'redirect' ? 'redirect' : 'embed'
    // 后端只有一个 videoUrl，分不清它当初是「上传得到的」还是「手填的」——
    // 按 videoSource 归位即可：upload / url 是主视频源，其余档位下它是兜底地址
    // （兜底输入框直接绑 form.videoUrl，见模板）。
    const vurl = d.videoUrl || ''
    uploadUrl.value = form.videoSource === 'upload' ? vurl : ''
    externalUrl.value = form.videoSource === 'url' ? vurl : ''
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function loadCapability() {
  try {
    cap.value = await getUploadCapability()
  } catch {
    // 探测失败按「不可用」处理。这里必须自己兜住：onMounted 里是裸调用，
    // 让 rejection 冒出去会变成浏览器的 Uncaught (in promise)，在前端监控里
    // 就是一条看不出所以然的错误；同时给出可读原因，别只留默认文案。
    cap.value = { ...cap.value, videoUpload: false, reason: '存储能力探测失败，暂时无法上传视频' }
  }
}

async function loadVideoCapability() {
  try {
    vcap.value = await getVideoCapability()
  } catch {
    // 同上：探测失败按「不可用」处理，并给出可读原因
    vcap.value = { tencentVideo: false, tencentReason: '视频来源能力探测失败，暂时无法选择腾讯视频' }
  }
}

async function save() {
  // 开了兜底却不填地址，等于没兜底——直接拦住，避免存一个永远不生效的开关。
  // 两档各查各的槽：查 form.videoUrl 在自托管 MP4 档会误判（主源永远非空，
  // 拦不住「备用地址没填」），查 videoBackupUrl 在视频号档又永远为空。
  if (needFallback.value && form.videoFallbackUrl && !fallbackUrlValue.value.trim()) {
    ElMessage.warning('已开启兜底，请填写兜底 MP4 地址')
    return
  }
  // 备用地址与主源填成同一个 URL，同样是「存了也永远不生效」的配置：
  // 小程序端切换条件是 `backup !== currentSrc`，地址相同就不切，主源一失败
  // 直接显示「视频加载失败」，兜底开关形同虚设（2026-11-06 截图反馈：两个输入框
  // 都是 http://qiniu.ziyuanxingqiu.cn/video-langhui.mp4）。
  // 只对自托管 MP4 档比较：视频号 / 腾讯视频档的主源是 feedId / vid，不是 URL，
  // 且其兜底地址在 form.videoUrl，拿它跟 videoBackupUrl 比没有意义。
  // 主源取 videoUrlToSave() 而不是某个输入框，保证与真正写库的值同源。
  if (
    needFallback.value &&
    form.videoFallbackUrl &&
    isMp4.value &&
    form.videoBackupUrl.trim() &&
    form.videoBackupUrl.trim() === videoUrlToSave().trim()
  ) {
    ElMessage.warning('备用地址不能与主视频地址相同，请换用另一个域名或 CDN 的地址')
    return
  }
  // 跳转打开只认视频号 ID + feedId（wx.openChannelsActivity 没有 feed-token 参数）。
  // 这一条排在下面「feedId 或 feed-token 二选一」之前：两条都能拦住非法配置，
  // 但顺序决定用户看到哪句话——先冒「二选一」会让人以为填 feed-token 就能跳转。
  // 单选项置灰又拦不住「先选跳转、再清空 feedId」和直接调接口，所以保存前再拦一道。
  if (form.videoSource === 'channels' && form.videoChannelPlayMode === 'redirect' && !canRedirect.value) {
    ElMessage.warning(`跳转播放需要同时填写${missingForRedirect.value}`)
    return
  }
  // 不完整的 token 必然播不出来，别让它带着「已保存」的假象留在库里
  if (tokenLooksBroken.value) {
    ElMessage.warning('feed-token 不完整：完整值应以 token/ 开头，请按接入指引重新复制')
    return
  }
  // feedId（同主体）与 feed-token（跨主体）二选一，feedId 优先；两个都空则播不了任何东西
  if (form.videoSource === 'channels' && !form.videoFeedId.trim() && !form.videoFeedToken.trim()) {
    ElMessage.warning('视频号档需要填写 feedId（同主体）或 feed-token（跨主体）')
    return
  }
  // 「自托管 MP4」两个子模式各自的空值拦截：选了档却没有一个能播的地址，
  // 存下去就是一张永远播不出视频的名片，而界面上看不出任何异常。
  // 注意各查各的槽：查 form.videoUrl 会误判——它是「兜底地址」，这两个档位下根本不参与。
  if (form.videoSource === 'upload' && !uploadUrl.value.trim()) {
    ElMessage.warning('请先上传视频文件，或改用「填写 MP4 地址」')
    return
  }
  if (form.videoSource === 'url' && !externalUrl.value.trim()) {
    ElMessage.warning('请填写 MP4 地址')
    return
  }
  // 腾讯视频档只有 vid 一个凭证，空着就是配了个永远播不出来的档
  if (form.videoSource === 'tencent' && !form.videoVid.trim()) {
    ElMessage.warning('腾讯视频档需要填写 vid')
    return
  }
  saving.value = true
  try {
    // 不提交档位字段：后端为指针部分更新（nil=不写），避免把样式页设置冲掉。
    await saveCompanyProfile({
      introText: form.introText,
      videoSource: form.videoSource,
      videoChannelId: form.videoChannelId,
      // 始终随表单提交：切到别的视频档再切回来时，客户选过的播放方式不会丢。
      videoChannelPlayMode: form.videoChannelPlayMode,
      videoFeedId: form.videoFeedId,
      videoFeedToken: form.videoFeedToken,
      videoVid: form.videoVid,
      // 取值规则见 videoUrlToSave()（与「最终播放地址」展示同源）
      videoUrl: videoUrlToSave(),
      videoFallbackUrl: form.videoFallbackUrl,
      // 自托管 MP4 档的备用地址。与 videoUrl 独立一列，服务端各存各的；
      // 始终随表单提交（和 videoVid / videoChannelId 一样，不按档位裁剪），
      // 切档再切回来时用户填过的值不会丢。
      videoBackupUrl: form.videoBackupUrl,
      videoAutoplay: form.videoAutoplay,
      cover: form.cover,
    })
    ElMessage.success('已保存')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  load()
  loadCapability()
  loadVideoCapability()
})
</script>

<style scoped>
.video-url-check {
  max-width: 620px;
  line-height: 1.6;
  word-break: break-all;
}
.video-url-check a {
  color: #409eff;
  text-decoration: none;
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
/* 视频号接入指引：这块是决策信息，必须常驻可见，
   否则客户拿着不完整的 token 一路配到底，真机只看到封面还不知道为什么。
   左边距跟表单 label-width 对齐，视觉上归属于这一档而不是飘在页面顶部。 */
.channels-guide {
  margin: 0 0 16px 140px;
  padding: 10px 12px;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  background: #fafcff;
}
.channels-guide-title {
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.channels-guide-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.7;
  color: #303133;
}
.channels-guide-tag {
  flex: 0 0 82px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
}
.channels-guide-row.is-best .channels-guide-tag {
  color: #2f8f4e;
  background: #f0f9eb;
}
.channels-guide-row.is-token .channels-guide-tag {
  color: #a9701b;
  background: #fdf6ec;
}
.channels-guide-row.is-redirect .channels-guide-tag {
  color: #2f6fb5;
  background: #ecf5ff;
}
.channels-guide code {
  padding: 0 3px;
  border-radius: 2px;
  background: #eef1f6;
  font-size: 11px;
}
.hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}
.hint-warn {
  color: #e6a23c;
}
.cap-alert {
  margin-bottom: 12px;
}
.fallback-input {
  margin-top: 8px;
}
.probe-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.probe-row .hint {
  margin-top: 0;
}
.probe-result {
  margin-top: 8px;
  padding: 6px 10px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.6;
  word-break: break-all;
}
.probe-result.is-ok {
  color: #67c23a;
  background: #f0f9eb;
}
.probe-result.is-bad {
  color: #d03050;
  background: #fef0f0;
}
.phone-mode .page-bar {
  flex-wrap: wrap;
  gap: 8px;
}
.phone-mode .el-form {
  max-width: 100%;
}
.phone-mode .channels-guide {
  margin-left: 0;
}
.phone-mode .channels-guide-row {
  flex-direction: column;
  gap: 4px;
}
.phone-mode .channels-guide-tag {
  flex: none;
}
.phone-mode .probe-row .el-button {
  min-height: 34px;
}
</style>
