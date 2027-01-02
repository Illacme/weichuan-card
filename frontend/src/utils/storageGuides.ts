// 存储模块的产品化事实表：面向用户，而不是面向代码。
//
// 这里集中维护四件事，页面只负责呈现，不再各自散落一段术语解释：
//   1. 整体架构的三种角色与配置流程（StorageOverview.vue）
//   2. 每个菜单 / 页签是干什么的（MENU_GUIDES / TAB_GUIDES）
//   3. 每个配置项的功能、值来源、规则限制、容易踩的坑（FIELD_GUIDES，喂给 FieldHelp）
//   4. 所有第三方平台的官方控制台 / 密钥管理 / 文档地址（*_GUIDES）
//
// 新增云厂商或改凭据形态时：后端 storage 包加枚举 + 本文件加一份 guide + 表单自动出现帮助。
// 链接只放厂商官方域名；已逐个核对可达性（Cloudflare dash 对脚本返回 403，浏览器正常）。

export interface GuideLink {
  label: string
  url: string
}

/** 一条「照着点就能配完」的操作步骤。 */
export interface GuideStep {
  /** 这一步要做什么（动词开头，用户视角） */
  action: string
  /** 直达链接：去哪个控制台做这件事 */
  url?: string
  /** 链接文字，省略时用「去操作 ↗」 */
  linkLabel?: string
  /** 做完把值填到表单哪一项。省略表示这步不产出表单值 */
  fill?: string
}

export interface FieldGuide {
  /** 表单字段名或表格列名 */
  field: string
  /** 用户看到的名字，和界面保持一致 */
  label: string
  /** 这项是干什么的：先用日常话讲，再补技术名 */
  usage: string
  /** 值从哪里来：去哪个后台、点哪几步 */
  source?: string
  /** 什么情况下才能生效、有什么填法限制 */
  rules?: string
  /** 容易踩的坑 / 出问题先看哪里 */
  note?: string
}

export interface PlatformGuide {
  key: string
  label: string
  /** 一句话说明这家是什么、适合谁 */
  summary: string
  /** 什么时候该选它 */
  when: string
  links: GuideLink[]
  /**
   * 按顺序照做就能把这家配完的步骤。每步尽量带直达链接与「填到哪」，
   * 让管理员不用把下面的 credential 文字和 links 列表自己对号入座。
   * 本地磁盘 / 不启用 CDN 这类不需要账号的，可以不写。
   */
  steps?: GuideStep[]
  /** 这家需要的凭据怎么拿、填到哪个框 */
  credential: string
}

// ── 整体架构：用三句话讲清"文件到底在哪、谁能看到" ──────────────────────────

export const ARCHITECTURE_POINTS = [
  {
    title: '文件先落在「存储」里',
    body: '图片、视频、小程序码都叫「文件对象」。系统默认把文件放在这台服务器自己的磁盘上——开箱即用，不依赖任何外部账号。接入云对象存储后，新文件就写进云端的「桶」里，容量和并发能力随之扩展。',
  },
  {
    title: '「分发」只负责让访问更快',
    body: 'CDN 是可选项：它把文件缓存在离访客更近的节点。不开 CDN 时访客直接从存储读取，功能完全正常；开了 CDN 后，后台替换同名文件时会自动通知 CDN 更新，也可以手动刷新。',
  },
  {
    title: '「绑定」决定哪家企业用哪套',
    body: '一套「文件存哪、怎么连」的设置，叫做一条「文件存储」。不特别指定时，所有企业共用同一条（全局默认）；也可以给某家企业单独指定自己的桶。改完绑定，新上传下一个请求就走新存储、不需要重启；若这家企业首次接云、换了桶或域名、或切换公开读，还要重新生成并 重新加载 nginx 回源配置，否则访客取图仍走旧地址。',
  },
] as const

export const DEFAULT_FACTS = [
  '初始状态：本地磁盘 + 不启用 CDN，不填任何云账号也能完整使用。',
  '系统自带三条文件存储与一条 CDN 分发，负责平台自己的文件和备份，不能删除。',
  '接云不会丢老文件：先用「迁移任务」把旧文件复制到新桶，再切换绑定；源桶原样保留。',
] as const

export interface SetupStep {
  no: number
  title: string
  when: string
  body: string
  tab: string
  action: string
}

export const SETUP_STEPS: SetupStep[] = [
  {
    no: 1,
    title: '先看清楚现在存哪',
    when: '第一次接手后台时',
    body: '页面顶部会直接告诉你当前文件和 CDN 的状态。只需要确认一件事：现在是不是本地磁盘。是的话就可以放心继续，不需要做任何改动。',
    tab: 'overview',
    action: '就在此页',
  },
  {
    no: 2,
    title: '需要更大容量时，新建文件存储',
    when: '本地磁盘不够、想用云盘时',
    body: '先在云平台创建存储桶并拿到密钥，再回到「文件存储」新建一条。填完点「自检」——通过才说明系统真的能读写这个桶。此时还不会影响任何现有文件。',
    tab: 'storage',
    action: '去新建文件存储',
  },
  {
    no: 3,
    title: '（可选）让访客访问更快',
    when: '访客分布广、图片加载慢时；不做也能正常用',
    body: '在云厂商开通 CDN，把一个域名 CNAME 解析到它给的目标地址，再回「CDN 分发」新建一条，填厂商凭据与那个公开域名。域名还没接入就先跳过——不加 CDN 只是远距离访问慢些，不影响功能。这一步只改访客侧 URL，不动文件存在哪。',
    tab: 'delivery',
    action: '去新建 CDN 分发',
  },
  {
    no: 4,
    title: '把老文件搬到新桶',
    when: '切换之前，且新桶是空的',
    body: '在「迁移任务」里选源存储和目标存储，先「试运行」看看数量对不对，再启动搬运。只复制不删除，失败的对象会列出清单。',
    tab: 'migration',
    action: '去创建迁移任务',
  },
  {
    no: 5,
    title: '切换生效',
    when: '迁移零失败之后',
    body: '到「绑定关系」选择新文件存储并保存，新上传下一个请求就走新桶。切错了可以一键回滚。若首次接云、换了桶或域名、或切换公开读，还要重新生成并 重新加载 nginx 回源配置，否则访客取图仍走旧地址。修改平台自己的存储或 CDN 凭据同样保存即生效，无需重启。',
    tab: 'binding',
    action: '去切换绑定',
  },
]

export const STORAGE_GLOSSARY: { term: string; meaning: string }[] = [
  { term: '文件对象', meaning: '一张图片、一段视频或一个小程序码文件。系统里叫「对象」，就是一份文件。' },
  { term: '文件存储', meaning: '一套「文件存哪、怎么连进去」的配置：用本地磁盘还是某个云桶、桶名、访问地址和密钥。可以建多套。' },
  { term: 'CDN 分发', meaning: '一套「让访客更快读到文件」的配置：用哪家 CDN、公开域名、刷新凭据。和文件存储互相独立，同一个桶可以配多套。' },
  // 「访问基址」与「公开域名」是整套配置里最容易混的一对：都长得像域名，但作用
  // 完全正交——基址在**写入侧**把上传返回的 URL 剥回对象键，公开域名在**出参侧**
  // 决定访客看到的地址。上一版写成「基址影响出参、公开域名盖过基址」，与后端
  // OriginFor / ResolveRef 的实际逻辑不符，会让管理员改错地方还以为生效了。
  { term: '访问基址', meaning: '文件上传成功后返回的 URL 前缀（如 https://cdn.example.com/uploads）。系统靠它识别文件属于哪套存储，以后更换访问域名时无需逐个改动文件。它不决定后台展示给访客的地址——那个只看「公开域名」。' },
  { term: '公开域名', meaning: 'CDN 分发里的访客域名（如 https://cdn.example.com）。只有文件存储是云驱动、公开读已开、且这里填了合法域名时，后台才把访客地址换成它；本地磁盘、私有桶或没填域名时，访客地址仍是后台同域名的 /uploads/…。' },
  { term: '绑定', meaning: '决定「哪家企业用哪套文件存储和 CDN 分发」。不单独指定时，所有人用全局默认那套。' },
  { term: '迁移任务', meaning: '把老桶里的文件复制到新桶，只复制不删除，用于切换前搬家。' },
  // 三条内置存储就是三个角色，名字本身就是职责，不再另起一套说法：
  // 主存储 / 应急存储 / 备份存储（2026-11-23 由「平台自身存储 / 平台本地存储 /
  // 平台本地镜像」两轮收敛而来）。
  { term: '主存储', meaning: '平台自己那份文件的落点：p/ 平台对象（素材采用 / 小程序码）和没单独指定存储的企业都写这里。' },
  { term: '应急存储', meaning: '主存储（云端）连不上时，上传还能落到的本地目录——保的是「还能用」，不是备份。' },
  { term: '备份存储', meaning: '上传成功后自动留的本地副本，只写不读；误删、误覆盖时用来找回。' },
  { term: '自检', meaning: '拿当前填的凭据真实访问一次桶或 CDN，确认能连通。保存配置前建议先点它。' },
]

// ── 侧栏菜单 / 页签说明：补上"这个入口是干什么的" ────────────────────────────
//
// 侧栏很窄，标签只用短名；悬停的 title 显示「短名：desc」，所以 desc 一律一句话、
// 用用户视角说清「这个入口管什么」，不写技术术语。detail 留作后续展开帮助用。
// 侧栏入口全量覆盖——少一条，那个入口就只剩标题重复一遍，等于没有说明。

export const MENU_GUIDES: Record<string, { desc: string; detail: string }> = {
  // 审核管理
  '/apply/open': {
    desc: '处理访客提交的名片开通申请',
    detail: '通过的那一刻才建员工账号，并弹出只展示一次的初始密码，记得线下通知本人。驳回要填原因。',
  },
  '/apply/modify': {
    desc: '处理员工提交的名片信息修改',
    detail: '按字段对比「原值 → 新值」再决定通过或驳回。旧值取的是提交时的员工资料，不是当前值。',
  },
  '/employees': {
    desc: '管理本企业的员工账号与启停',
    detail: '新增、停用、重置密码、查看二维码都在这里；初始密码只在新增和重置时弹一次。顶部的「员工自助样式」只影响员工个人名片页，不改变小程序企业主页的统一形象。',
  },
  '/wechat-bindings': {
    desc: '查看两个账号入口、代员工解绑',
    detail: '跨企业清单同时含微信登录与员工绑定两类账号。后台只能解绑，绑定必须本人在小程序完成；解绑会让该账号已签发的令牌全部失效。',
  },
  '/content-sec': {
    desc: '处置违规图片，一键下架',
    detail: '员工头像和名片文字由微信自动送检，命中违规会落到这里等人确认下架。',
  },
  // 数据统计
  '/stats': {
    desc: '看名片被浏览、被联系的统计',
    detail: '按时间看访问趋势与来源分布，记录每次访问，可导出 CSV。',
  },
  '/leads': {
    desc: '跟进访客主动留下的联系线索',
    detail: '按状态、来源和时间筛选留资线索，指定负责人并记录跟进；线索需访客明示同意，访客撤回后会被删除。',
  },
  '/lead-funnel': {
    desc: '看访客从留资到成交的转化漏斗',
    detail: '按日期看访客 → 留资 → 已跟进 → 已成交四步漏斗、访客留资率与成交率，并按来源、员工与每天拆分；只展示聚合计数，不含访客姓名与手机号。',
  },
  // 企业内容
  '/content/company-info': {
    desc: '填公司全称、简称、地址等基础资料',
    detail: '这里填的是要展示在名片上的企业身份信息；字号大小等版式选项在「小程序设置 → 名片页面样式」。',
  },
  '/content/company-profile': {
    desc: '写公司简介，配名片里的视频',
    detail: '简介文字与视频都在这一页；视频可选视频号、自托管 MP4 或腾讯视频，播放方式也在这里调。',
  },
  '/content/categories': {
    desc: '管业绩分类，用于首页分组',
    detail: '分类数量有界，可整表拖拽排序；添加后到「项目案例」里归到对应分类。',
  },
  '/content/projects': {
    desc: '管业绩案例，设首页精选',
    detail: '点「首页精选」就会出现在小程序首页三宫格；每页张数、循环效果与手势滑动开关在「小程序设置 → 名片页面样式」里调。',
  },
  '/content/services': {
    desc: '管业务服务，展示在名片上',
    detail: '服务条目按拖拽顺序展示，数量有界不分页。',
  },
  '/content/honors': {
    desc: '维护展示在企业主页的资质与荣誉',
    detail: '填写证书名称、颁发机构和获得时间并上传证书照片，访客可在小程序企业主页「资质荣誉」板块滑动查看、点开看大图；拖动行可调整展示顺序。',
  },
  '/content/mp-settings': {
    desc: '设访客先看到谁、名片长什么样',
    detail: '七个页签依次管「访客先看到谁、内容与展示、外观风格、对外物料、小程序企业主页、我的行业包（只读）、自定义字段」；小程序企业主页按访客第一眼顺序含首屏形象（头图、遮罩、一句话介绍与展示内容取舍）、访客留资与员工名片墙，员工「我的」页首屏与平台门户企业卡片收在页末「其他展示位置」；内容与展示按「板块与顺序、名片与简介、业绩与细节」三组展开，外观风格含顶部主色浓度、名片 LOGO 与封面图名称，对外物料含员工海报模板与微信转发缩略图、聊天标题。外观风格里的企业风格与配色同时作用于员工名片页与小程序企业主页；员工个人自选样式只影响员工名片页。可直接使用行业包自带的字段，也可自己新增，已填的值不会因改名或包升级丢失。',
  },
  '/content/notify': {
    desc: '配群机器人与企微定向提醒',
    detail: '两个页签管线索提醒往哪儿发：「群机器人」贴企微 / 钉钉 / 飞书 Webhook 发到销售群，零通讯录权限；「企微定向提醒」建企微自建应用并绑定成员 userid，把线索与到点跟进只推给名片主人本人、管理员待办只推给已绑定管理员。两条通道都不占小程序订阅配额，消息不含访客姓名与手机号。',
  },
  // 平台管理
  '/platform/overview': {
    desc: '跨企业看活跃度、线索、到期与存储',
    detail: '平台超管专属只读聚合：同一日期区间内各企业的独立访客、线索、成交、留资率与成交率，外加员工数、授权剩余天数与存储用量，可按线索量、到期、存储等排序，用于续费与客户成功。不含任何访客隐私；调整授权请到「企业管理 → 授权」。',
  },
  '/companies': {
    desc: '开通停用企业、管企业管理员',
    detail: '平台超管专属。新企业开通时可设试用席数与到期时间，改完下一请求即生效。',
  },
  '/platform/company-registers': {
    desc: '审核访客自助注册的企业申请',
    detail: '平台小程序访客提交的企业注册申请在这里审核，通过会建企业、管理员账号与试用授权；开启「免审核自动开通」后申请不再进入这里。',
  },
  '/platform/industry': {
    desc: '行业包配置与跨企业数据分布',
    detail: '两个页签：「行业包」看开通企业时套用的默认值（外观档位、分类骨架、板块标题、流程开关，随版本分发、后台只读，不含任何企业数据）；「行业看板」选包和维度，看绑定该包的启用企业在各分组的分享率、海报率和留资数，维度来自企业填写的行业字段，没填的归「未填写」组。',
  },
  '/platform/storage-profiles': {
    desc: '图片视频存哪、怎么加速访问',
    detail: '总览一句话说清现在存哪、CDN 开没开；要接云时点「展开帮助」看五步流程与各家官方地址。文件存储、CDN 分发、缓存刷新、迁移、绑定都在本页的页签里。',
  },
  '/platform/backup': {
    desc: '检查数据库和文件备份是否齐全',
    detail: '备份包含数据库、上传文件和密钥三部分，缺一件就恢复不了。这里看是否齐全、多新鲜，并可临时补一份。',
  },
  '/platform/settings': {
    desc: '运行参数；第一次部署先点配置向导',
    detail: '品牌名、上传大小、有效期等运行参数都在这里；第一次部署点右上角「配置向导」按顺序配，不必在几十项里自己找。存储连接和 CDN 凭据已收进「存储与分发」。',
  },
  '/platform/accounts': {
    desc: '管平台超管账号、重置密码',
    detail: '平台超管专属。可改名、新增、重置密码、删除账号。',
  },
  '/platform/audit-logs': {
    desc: '查后台写操作与登录失败记录',
    detail: '只读。保留天数在「系统设置 → 安全」里配，缺省不自动清理。',
  },
}

export const TAB_GUIDES: Record<string, { title: string; desc: string }> = {
  overview: { title: '总览', desc: '一句话说清文件现在存哪、CDN 开没开。要接云时再展开帮助看流程、官方地址与名词解释。' },
  storage: { title: '文件存储', desc: '管「文件存哪」。自带三条：主存储（写和读都走它）、应急存储（云端连不上时顶上）、备份存储（自动留副本）；你自己新建的才用来绑定企业或迁移。这里的「访问基址」决定访客地址前缀（配了 CDN 公开域名时以它为准）。' },
  delivery: { title: 'CDN 分发', desc: '管「访客怎么更快读到」。填的公开域名就是访客拿到的图片地址前缀；与存储互相独立，同一个桶可以配多套加速。' },
  refresh: { title: 'CDN 缓存刷新', desc: '手动让边缘缓存立刻失效。日常覆盖同名文件会自动刷新，这里只用于直接在桶里换过文件或要立刻清缓存。私有桶对象取图走临时签名、不经过 CDN，贴它的地址进来会提示无需刷新。' },
  binding: { title: '绑定关系', desc: '管「谁用哪套」。不单独指定就用全局默认；新上传下一个请求即生效，首次接云 / 换桶 / 切公开读还需重载 nginx 回源配置。' },
  migration: { title: '迁移任务', desc: '管「老文件怎么搬到新桶」。只复制不删除，零失败后才建议切换。' },
  // 标题必须与页签名一致：页签叫「服务器与上传」，说明却叫「主存储」，
  // 会让人以为这是同一页的两套东西。另外访问基址在「文件存储」里改，不在这里，
  // 写进这句描述会把管理员指到错误的页面。
  //
  // 为什么不再叫「平台自身配置」：那个名字听起来像「平台给所有企业的默认配置」，
  // 而真正的全局默认在「绑定关系」页签（tenant_id=0 那条）。本页只管这台服务器
  // 自己的落盘目录、上传/配额限制与备份开关。名字必须点明「服务器」，并在描述
  // 末尾主动消歧，否则管理员会来错地方找「默认配置」。
  platform: { title: '服务器与上传', desc: '管「这台服务器自己怎么存」：本地目录、上传大小与配额、备份开关。目录属于启动配置，改目录要重启；其余保存即生效。连接信息在「文件存储」改、CDN 凭据在「CDN 分发」改，都保存即生效。注意：这不是「所有企业的默认配置」——全局默认在「绑定关系」页签。' },
}

// ── 第三方平台：控制台 / 密钥 / 文档，全部给到可点开的官方地址 ────────────────

// 驱动短名：存储列表的「位置」列、绑定/迁移下拉、平台存储面板共用这一份。
// 以前三个组件各写一份，同一个 s3 分别叫「S3 兼容云」「S3（腾讯云 COS 等）」
// 「S3 兼容存储」——管理员会以为是三种不同的东西。
//
// **别在这里写长句**：下拉面板按最宽选项撑开，设置页每行只有约 320px，
// s3 曾写成「S3 兼容云存储：腾讯云 COS / 华为云 OBS / 七牛云 / AWS S3 / R2 等」，
// 面板宽到 528px 后 popper 翻到左侧盖住标签列（见 SettingRow.vue 的 2026-10-23 实测）。
// 完整覆盖面交给 STORAGE_FIELD_GUIDES.driver 的 FieldHelp 承载。
export const DRIVER_LABELS: Record<string, string> = {
  local: '本地磁盘',
  minio: 'MinIO',
  oss: '阿里云 OSS',
  s3: 'S3 兼容',
}

// 新建 / 编辑文件存储时的下拉候选，顺序即推荐顺序：自建 → 国内云 → 通用协议 → 本地。
// 括号里只点一家最有代表性的，用来让对应厂商的人认领自己——完整清单在 FieldHelp。
export const DRIVER_OPTIONS: { value: string; label: string }[] = [
  { value: 'minio', label: 'MinIO（自建）' },
  { value: 'oss', label: '阿里云 OSS' },
  { value: 's3', label: 'S3 兼容（腾讯云 COS 等）' },
  { value: 'local', label: '本地磁盘' },
]

export const DRIVER_GUIDES: Record<string, PlatformGuide> = {
  local: {
    key: 'local',
    label: '本地磁盘',
    summary: '文件直接存在这台服务器的硬盘上。',
    when: '默认选项。刚安装、磁盘够用、只想先跑起来时用它。',
    links: [],
    credential: '不需要任何账号或密钥。目录由「主存储」里的服务器上传目录决定。',
  },
  minio: {
    key: 'minio',
    label: 'MinIO',
    summary: '自建的对象存储，装在机房或自己的服务器上。',
    when: '希望数据留在内网、又想要对象存储的扩展能力时。',
    links: [
      { label: 'MinIO 官网', url: 'https://min.io/' },
      { label: '安装与部署文档', url: 'https://min.io/docs/minio/linux/index.html' },
    ],
    steps: [
      { action: '部署 MinIO 并创建一个桶', url: 'https://min.io/docs/minio/linux/index.html', linkLabel: '看安装文档', fill: '存储桶' },
      { action: '用部署时设定的 Root 账号（环境变量 MINIO_ROOT_USER / MINIO_ROOT_PASSWORD），不是去官网申请', fill: 'AccessKey / SecretKey' },
      { action: '填 MinIO 服务的地址与端口（如 9000）', fill: '服务地址' },
    ],
    credential: 'Root 用户名 / 密码在部署 MinIO 时自己设定（MINIO_ROOT_USER / MINIO_ROOT_PASSWORD），不是去官网申请。填在 AccessKey / SecretKey。',
  },
  oss: {
    key: 'oss',
    label: '阿里云 OSS',
    summary: '阿里云的对象存储，国内访问稳定、生态成熟。',
    when: '业务主要在国内、希望容量和带宽随用随扩时。',
    links: [
      { label: '对象存储 OSS 控制台', url: 'https://oss.console.aliyun.com/' },
      { label: '创建 AccessKey（RAM）', url: 'https://ram.console.aliyun.com/manage/ak' },
      { label: 'OSS 产品文档', url: 'https://help.aliyun.com/zh/oss/' },
      { label: '地域与 Endpoint 对照', url: 'https://help.aliyun.com/zh/oss/user-guide/regions-and-endpoints' },
    ],
    steps: [
      { action: '创建一个存储桶（Bucket）', url: 'https://oss.console.aliyun.com/', linkLabel: '去 OSS 控制台', fill: '存储桶' },
      { action: '创建一对 AccessKey', url: 'https://ram.console.aliyun.com/manage/ak', linkLabel: '去 RAM 创建', fill: 'AccessKey / SecretKey' },
      { action: '查桶所在地域对应的 Endpoint', url: 'https://help.aliyun.com/zh/oss/user-guide/regions-and-endpoints', linkLabel: '查对照表', fill: '服务地址' },
    ],
    credential: '在 RAM 控制台创建 AccessKey ID / Secret，填到 AccessKey / SecretKey；Endpoint 从「地域与 Endpoint 对照」复制，Bucket 填控制台里创建的桶名。',
  },
  s3: {
    key: 's3',
    label: 'S3 兼容存储',
    summary: '一套协议，覆盖腾讯云 COS、AWS S3、Cloudflare R2、七牛 Kodo、华为云 OBS 等。',
    when: '已经在某家云上开了桶、或想避免被单一厂商锁定时。先在下方选具体的服务商照着准备。',
    links: [
      { label: '腾讯云 COS 控制台', url: 'https://console.cloud.tencent.com/cos' },
      { label: '腾讯云 API 密钥', url: 'https://console.cloud.tencent.com/cam/capi' },
      { label: 'COS 的 S3 兼容配置指南', url: 'https://cloud.tencent.com/document/product/436/34688' },
      { label: 'AWS S3 控制台', url: 'https://s3.console.aws.amazon.com/s3/home' },
      { label: 'AWS 安全凭证', url: 'https://console.aws.amazon.com/iam/home' },
      { label: 'AWS S3 文档', url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/' },
      { label: 'Cloudflare R2 控制台', url: 'https://dash.cloudflare.com/' },
      { label: 'Cloudflare API Token', url: 'https://dash.cloudflare.com/profile/api-tokens' },
      { label: 'R2 的 S3 API 文档', url: 'https://developers.cloudflare.com/r2/api/s3/api/' },
      { label: '七牛云 Kodo 控制台', url: 'https://portal.qiniu.com/kodo/bucket' },
      { label: '七牛云密钥管理', url: 'https://portal.qiniu.com/user/key' },
      { label: '七牛云开发者文档', url: 'https://developer.qiniu.com/' },
      { label: '华为云 OBS 控制台', url: 'https://console.huaweicloud.com/obs/' },
      { label: '华为云访问密钥', url: 'https://console.huaweicloud.com/iam/' },
      { label: '华为云 OBS 文档', url: 'https://support.huaweicloud.com/obs/index.html' },
    ],
    steps: [
      { action: '按下方表格选一家，打开它的控制台', fill: '下面选「S3 兼容」的服务商' },
      { action: '创建一个存储桶', fill: '存储桶' },
      { action: '生成一对访问密钥（AccessKey / SecretKey）', fill: 'AccessKey / SecretKey' },
      { action: '复制该桶的 S3 端点，去掉 https://', fill: '服务地址（不带 https://）' },
    ],
    credential: '从这里选一家打开控制台创建桶并生成密钥，再回到本页填写。Endpoint 填该厂商控制台展示的「访问域名 / S3 端点」，不带 https://；密钥填 AccessKey / SecretKey。各家的具体入口见上面的链接。',
  },
}

// S3 兼容厂商各自的端点写法（示例值以控制台显示为准）
export const S3_VARIANTS: { label: string; endpoint: string; note: string }[] = [
  { label: '腾讯云 COS', endpoint: 'cos.ap-guangzhou.myqcloud.com', note: '地域不同前缀不同，控制台「桶列表 → 访问域名」可查' },
  { label: 'AWS S3', endpoint: 's3.ap-northeast-1.amazonaws.com', note: '换成本桶所在地域；Host Header 留空走路径风格' },
  { label: 'Cloudflare R2', endpoint: 's3.r2.cloudflarestorage.com', note: '部分账号需要带账号 ID，按控制台给出的 S3 API 地址填' },
  { label: '七牛云 Kodo', endpoint: 's3.cn-east-1.qiniucs.com', note: '按桶所在存储区域替换 cn-east-1' },
  { label: '华为云 OBS', endpoint: 'obs.cn-north-4.myhuaweicloud.com', note: '按桶所在区域替换 cn-north-4' },
]

export const CDN_GUIDES: Record<string, PlatformGuide> = {
  none: {
    key: 'none',
    label: '不启用 CDN',
    summary: '访客直接从存储读取文件。',
    when: '默认选项。站点访问量不大、或还在本地磁盘阶段时用它，不需要任何云账号。',
    links: [],
    credential: '不需要填任何东西。选择「不启用 CDN」即表示不做刷新。',
  },
  aliyun: {
    key: 'aliyun',
    label: '阿里云 CDN',
    summary: '阿里云的内容分发网络，适合国内访客。',
    when: '桶已在阿里云 OSS、访客主要在国内时。',
    links: [
      { label: '阿里云 CDN 控制台', url: 'https://cdn.console.aliyun.com/' },
      { label: '创建 AccessKey（RAM）', url: 'https://ram.console.aliyun.com/manage/ak' },
      { label: 'CDN 产品文档', url: 'https://help.aliyun.com/zh/cdn/' },
      { label: 'CDN 快速入门', url: 'https://help.aliyun.com/zh/cdn/getting-started/' },
    ],
    steps: [
      { action: '在 CDN 控制台添加加速域名，并完成 CNAME 解析', url: 'https://cdn.console.aliyun.com/', linkLabel: '去 CDN 控制台', fill: '公开域名' },
      { action: '创建一对 AccessKey', url: 'https://ram.console.aliyun.com/manage/ak', linkLabel: '去 RAM 创建', fill: 'AccessKey / SecretKey' },
    ],
    credential: '在 RAM 控制台创建 AccessKey，填到 AccessKey / SecretKey。资源标识不用填，系统按文件 URL 的域名自动定位加速域名。',
  },
  tencent: {
    key: 'tencent',
    label: '腾讯云 CDN',
    summary: '腾讯云的内容分发网络。',
    when: '桶在腾讯云 COS、或访客以国内为主时。',
    links: [
      { label: '腾讯云 CDN 控制台', url: 'https://console.cloud.tencent.com/cdn' },
      { label: '腾讯云 API 密钥', url: 'https://console.cloud.tencent.com/cam/capi' },
      { label: 'CDN 产品文档', url: 'https://cloud.tencent.com/document/product/228' },
    ],
    steps: [
      { action: '在 CDN 控制台添加加速域名，并完成 CNAME 解析', url: 'https://console.cloud.tencent.com/cdn', linkLabel: '去 CDN 控制台', fill: '公开域名' },
      { action: '在「访问管理 → API 密钥」拿 SecretId / SecretKey', url: 'https://console.cloud.tencent.com/cam/capi', linkLabel: '去 API 密钥', fill: 'AccessKey / SecretKey' },
    ],
    credential: '在访问管理 → API 密钥管理拿 SecretId / SecretKey，分别填到 AccessKey / SecretKey。资源标识不用填。',
  },
  edgeone: {
    key: 'edgeone',
    label: '腾讯云 EdgeOne',
    summary: '腾讯云的边缘安全加速平台，一个产品里同时管加速、缓存和安全防护。',
    when: '域名已接入 EdgeOne 站点、需要国内就近加速，或想在同一处同时配 WAF / 限流时。它和「腾讯云 CDN」是两个独立产品，别选错。',
    links: [
      { label: 'EdgeOne 控制台', url: 'https://console.cloud.tencent.com/edgeone' },
      { label: '腾讯云 API 密钥', url: 'https://console.cloud.tencent.com/cam/capi' },
      { label: 'EdgeOne 产品文档', url: 'https://cloud.tencent.com/document/product/1552' },
      { label: '清除缓存说明', url: 'https://cloud.tencent.com/document/product/1552/70759' },
    ],
    steps: [
      { action: '在 EdgeOne 控制台创建站点，并把域名接入（CNAME）', url: 'https://console.cloud.tencent.com/edgeone', linkLabel: '去 EdgeOne 控制台', fill: '公开域名' },
      { action: '在站点概览复制站点 ID（zone- 开头）', url: 'https://console.cloud.tencent.com/edgeone', linkLabel: '去复制站点 ID', fill: '站点 ID' },
      { action: '在「访问管理 → API 密钥」拿 SecretId / SecretKey', url: 'https://console.cloud.tencent.com/cam/capi', linkLabel: '去 API 密钥', fill: 'AccessKey / SecretKey' },
    ],
    credential: '在「访问管理 → API 密钥管理」拿 SecretId / SecretKey，分别填到 AccessKey / SecretKey。资源标识必须填**站点 ID**（形如 zone-2noz78a8ev6k，在 EdgeOne 控制台的站点概览里复制）——EdgeOne 按站点隔离缓存，不填就刷不动。',
  },
  qiniu: {
    key: 'qiniu',
    label: '七牛云 CDN',
    summary: '七牛云的融合 CDN，和七牛对象存储搭配最省事。',
    when: '桶在七牛 Kodo、或需要国内外混合加速时。',
    links: [
      { label: '七牛云 CDN 控制台', url: 'https://portal.qiniu.com/cdn' },
      { label: '七牛云密钥管理', url: 'https://portal.qiniu.com/user/key' },
      { label: '七牛云开发者文档', url: 'https://developer.qiniu.com/fusion' },
    ],
    steps: [
      { action: '在 CDN 控制台绑定加速域名', url: 'https://portal.qiniu.com/cdn', linkLabel: '去 CDN 控制台', fill: '公开域名' },
      { action: '在密钥管理复制 AccessKey / SecretKey', url: 'https://portal.qiniu.com/user/key', linkLabel: '去密钥管理', fill: 'AccessKey / SecretKey' },
    ],
    credential: '在密钥管理页面复制 AccessKey / SecretKey，填到 AccessKey / SecretKey。资源标识不用填。',
  },
  cloudflare: {
    key: 'cloudflare',
    label: 'Cloudflare',
    summary: '全球边缘网络，免费套餐就支持按 URL 刷新缓存。',
    when: '访客分布在全球、或桶在 Cloudflare R2 时。',
    links: [
      { label: 'Cloudflare 控制台', url: 'https://dash.cloudflare.com/' },
      { label: '创建 API Token', url: 'https://dash.cloudflare.com/profile/api-tokens' },
      { label: '刷新缓存文档', url: 'https://developers.cloudflare.com/cache/how-to/purge-cache/' },
      { label: '按单个 URL 刷新', url: 'https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-single-file/' },
    ],
    steps: [
      { action: '把域名添加到 Cloudflare 并完成接入', url: 'https://dash.cloudflare.com/', linkLabel: '去 Cloudflare 控制台', fill: '公开域名' },
      { action: '在站点「概览 → API」复制 Zone ID', url: 'https://dash.cloudflare.com/', linkLabel: '去复制 Zone ID', fill: 'Zone ID' },
      { action: '创建 API Token，权限包含 Cache Purge', url: 'https://dash.cloudflare.com/profile/api-tokens', linkLabel: '去创建 Token', fill: 'SecretKey（本厂商没有 AccessKey）' },
    ],
    credential: 'Token 在「我的个人资料 → API Tokens」创建，权限需包含 Cache Purge，填到 SecretKey（本厂商没有 AccessKey）。资源标识填 Zone ID，在控制台站点的「概览 → API」区域可见。',
  },
  cloudfront: {
    key: 'cloudfront',
    label: 'AWS CloudFront',
    summary: '亚马逊的全球 CDN，与 S3 原生集成。',
    when: '桶在 AWS S3、访客分布在全球时。',
    links: [
      { label: 'CloudFront 控制台', url: 'https://console.aws.amazon.com/cloudfront/v4/home' },
      { label: 'AWS 安全凭证', url: 'https://console.aws.amazon.com/iam/home' },
      { label: 'CloudFront 开发文档', url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/' },
      { label: '可信签名者设置', url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-trusted-signers.html' },
    ],
    steps: [
      { action: '创建一个 CloudFront 分发（Distribution）', url: 'https://console.aws.amazon.com/cloudfront/v4/home', linkLabel: '去 CloudFront 控制台', fill: '公开域名' },
      { action: '在分发列表复制 Distribution ID', url: 'https://console.aws.amazon.com/cloudfront/v4/home', linkLabel: '去复制 ID', fill: 'Distribution ID' },
      { action: '在 IAM 创建一对访问密钥', url: 'https://console.aws.amazon.com/iam/home', linkLabel: '去 IAM', fill: 'AccessKey / SecretKey' },
      { action: '把密钥的公钥加入「可信密钥组」，否则刷新会被拒', url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-trusted-signers.html', linkLabel: '看设置步骤' },
    ],
    credential: '在 IAM 创建一对访问密钥，填到 AccessKey / SecretKey；资源标识填 Distribution ID。使用前还需在 CloudFront 里把这对密钥的公钥加入「可信密钥组」，步骤见上面的签名者设置文档。',
  },
}

export function driverGuide(driver: string): PlatformGuide | null {
  return DRIVER_GUIDES[(driver || '').trim()] || null
}

export function cdnGuide(provider: string): PlatformGuide | null {
  return CDN_GUIDES[(provider || '').trim()] || null
}

// ── 表单字段说明：字段 → FieldHelp 的四段结构 ─────────────────────────────────

export const STORAGE_FIELD_GUIDES: Record<string, FieldGuide> = {
  name: {
    field: 'name', label: '名称',
    usage: '给这套存储配置起个自己看得懂的名字，方便在绑定和迁移时认出来。',
    rules: '只是显示名，不参与上传或读取，可以随便改。',
  },
  driver: {
    field: 'driver', label: '存储方式',
    usage: '决定文件写进哪里：本地磁盘，或某种云对象存储。',
    source: '「S3 兼容」不是某一家厂商，而是一套通用协议：腾讯云 COS、华为云 OBS、七牛云 Kodo、AWS S3、Cloudflare R2 等都能接，选中它之后表单下方会列出各家的服务地址写法。「阿里云 OSS」用自己的原生协议，「MinIO」用于自建机房。拿不准就先看「总览」里的默认说明：本地磁盘开箱即用，云平台需要自己开通。',
    rules: '系统自带的文件存储里，只有「主存储」能改这一项；另外两套锁定本地磁盘。',
    note: '保存即生效，无需重启；已有文件不会自动搬过去，换存储前先用「迁移任务」搬运。',
  },
  endpoint: {
    field: 'endpoint', label: '服务地址（Endpoint）',
    usage: '云厂商提供的 API 入口地址，系统靠它找到你的桶。',
    source: '在对应云厂商控制台的桶详情里复制「访问域名 / S3 端点」。本弹窗上方有直达链接。',
    rules: '只填主机名，不要带 https:// 和路径，例如 oss-cn-hangzhou.aliyuncs.com。',
    note: '填错会自检失败或全站图片打不开；点「自检」可以立刻验证。',
  },
  bucket: {
    field: 'bucket', label: '存储桶名（Bucket）',
    usage: '桶就是云端放文件的文件夹，所有图片视频都写进它。',
    source: '在云厂商控制台先创建一个桶，把桶名抄过来。',
    rules: '桶名通常是全局唯一的，创建后一般不能改名。',
    note: '公开读桶可直接访问；私有桶也能用，访客取图时由后端临时签名。两种都要填对访问基址。',
  },
  region: {
    field: 'region', label: '地域（Region）',
    usage: '桶所在的地理区域，部分厂商用它来定位服务。',
    source: '创建桶时选择的地域代码，例如 cn-hangzhou。',
    rules: 'S3 兼容存储可以留空，系统会尝试自动识别。',
  },
  baseUrl: {
    field: 'baseUrl', label: '访问基址',
    usage: '上传成功后返回的文件 URL 前缀。系统靠它识别文件属于哪套存储，以后更换访问域名时无需逐个改动文件。',
    source: '填你的 CDN 加速域名，或云厂商给的桶公开访问域名，例如 https://cdn.example.com/uploads。',
    rules: '必须是完整的 http(s) 开头地址，且要与上传器实际返回的前缀一致，否则系统无法识别文件归属。',
    note: '它只参与写入，不决定后台展示给访客的地址——那个由「CDN 分发」的公开域名决定。这里填错会让文件传成功了却存不进正确的引用，不是单纯显示问题。',
  },
  hostHeader: {
    field: 'hostHeader', label: 'Host Header',
    usage: '高级项：控制访问桶时用「路径风格」还是「虚拟主机风格」。',
    source: '云厂商的 S3 兼容文档会写明用哪种，通常留空即可。',
    rules: '留空 = 路径风格；填 <bucket>.域名 = 虚拟主机风格。',
    note: '选错会导致签名不一致、全部请求失败。不确定就留空并点自检。',
  },
  useSsl: {
    field: 'useSsl', label: '使用 HTTPS',
    usage: '系统连接云厂商 API 时是否走加密通道。',
    rules: '默认开启；阿里云 OSS 强制使用 HTTPS。',
  },
  publicRead: {
    field: 'publicRead', label: '公开读桶',
    usage: '决定访客取图时是直接从桶读取，还是由后端签发短时访问地址。',
    source: '要与云厂商控制台的桶权限保持一致；平台自身固定公开读。',
    rules: '可关闭：对象仍是本站 /uploads/ 地址，后端现签后跳转；仅绑定到企业的对象存储支持。',
    note: '切换后须重新生成并 重新加载 nginx 回源配置；小程序要把桶域名加入 downloadFile 合法域名，否则海报取不到图。私有桶不走客户 CDN，没开备份存储时没有副本。',
  },
  accessKey: {
    field: 'accessKey', label: 'AccessKey',
    usage: '访问云厂商 API 的账号标识，相当于「用户名」。',
    source: '本弹窗上方的「创建 AccessKey / 密钥管理」链接直达对应控制台页面。',
    rules: '编辑已有配置时留空表示不修改；新建时必填。',
    note: '保存后只回显掩码，忘记只能重新生成一对密钥。',
  },
  secretKey: {
    field: 'secretKey', label: 'SecretKey',
    usage: '与 AccessKey 配对的密钥，相当于「密码」。',
    source: '与 AccessKey 在同一页面一次性显示，本弹窗上方有直达链接。',
    rules: '编辑已有配置时留空表示不修改；新建时必填。',
    note: '以明文入库、回显只给掩码。请保管好数据库备份，并不要贴到聊天工具里。',
  },
  localDir: {
    field: 'localDir', label: '本地根目录',
    usage: '本地磁盘模式下，文件写在服务器的哪个目录。',
    source: '自己新建的文件存储可以自由指定；系统自带的那几条目录继承自「主存储」里的两个目录设置。',
    rules: '做迁移时源存储和目标存储必须是不同目录，否则同名文件会被覆盖。',
    note: '系统自带的文件存储目录在这里改不动，要去「服务器与上传」改服务器目录并重启服务（目录属于启动配置，不随档案热更新）。',
  },
}

export const DELIVERY_FIELD_GUIDES: Record<string, FieldGuide> = {
  name: STORAGE_FIELD_GUIDES.name,
  provider: {
    field: 'provider', label: 'CDN 厂商',
    usage: '选择用哪家的 CDN 来加速访问和刷新缓存。',
    source: '选好后本弹窗会显示这家的控制台、密钥、文档直达链接。',
    rules: '选「不启用 CDN」表示不做任何刷新，也不需要填凭据。',
    note: '保存即生效，无需重启；平台对象（小程序码 / 素材采用）的刷新会立即改用新厂商凭据。',
  },
  domain: {
    field: 'domain', label: '公开域名',
    usage: '访客拿到的图片地址会以这个域名开头，例如 https://cdn.example.com。前提：文件存储是云驱动且已开公开读；本地盘或私有桶即使填了也不会用它。',
    source: '在云厂商控制台把域名接入 CDN 并做 CNAME 解析后，把那个域名填这里。',
    rules: '填完整的 http(s)://域名，不要带路径，也不能带查询或片段。建议用 https——http 能存但浏览器会提示不安全。平台自身的 CDN 分发不填这项：平台对象走后台同域名的 /uploads/…。',
  },
  endpoint: {
    field: 'endpoint', label: '刷新接口地址',
    usage: '提交缓存刷新请求的地址。',
    source: '本弹窗上方的厂商文档里有默认值说明，通常不用填。',
    rules: '留空使用系统内置的厂商默认地址。',
  },
  resourceId: {
    field: 'resourceId', label: '资源标识',
    usage: '告诉厂商要刷新哪一块缓存：Cloudflare 填 Zone ID，CloudFront 填 Distribution ID，EdgeOne 填站点 ID。',
    source: 'Cloudflare 在站点「概览 → API」；CloudFront 在分发列表里；EdgeOne 在站点概览页复制 zone- 开头的站点 ID。上方链接直达控制台。',
    rules: '只有 Cloudflare、CloudFront、EdgeOne 需要填，其余厂商留空。EdgeOne 不填会直接刷新失败——它按站点隔离缓存。',
  },
  accessKey: {
    field: 'accessKey', label: 'AccessKey / Token',
    usage: '调用厂商刷新接口的账号标识。Cloudflare 不使用这一项。',
    source: '本弹窗上方的密钥管理链接直达。',
    rules: '编辑已有配置时留空表示不修改。',
  },
  secretKey: {
    field: 'secretKey', label: 'SecretKey / API Token',
    usage: '调用刷新接口的密钥。Cloudflare 把 API Token 填在这一项。',
    source: '本弹窗上方的密钥管理链接直达。',
    rules: '编辑已有配置时留空表示不修改。',
    note: '保存后不再回传真值，忘记只能重新生成。',
  },
}
