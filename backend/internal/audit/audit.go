// Package audit 管理操作审计：把后台的写操作与登录失败记进 audit_log，
// 回答「谁在什么时候、对什么对象、做了什么、成功没有」。
//
// 约定（重要）：
//   - 只记**写操作**（含失败 / 被拒的尝试）与登录失败；只读查询不记，否则日志量会淹没有用信息。
//   - Detail 里**绝不能出现明文敏感值**（密钥 / 密码 / 连接串 / token）。
//     需要记录「改了什么」时，敏感项只写「已修改」——审计表一旦泄密，
//     就与它存在的初衷（安全追责）相悖。
//   - 写入失败只打日志、不影响主流程：审计是旁路，不能因为记不下来就让业务失败。
package audit

import (
	"encoding/json"
	"log"
	"time"

	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 动作常量：命名沿用「对象.动作」，便于按前缀聚合统计。
const (
	ActionSettingUpdate = "setting.update"
	// ActionCacheRefresh：后台点「立即刷新缓存」递增公开接口缓存版本号。
	// 这是一个明确的运维动作（影响所有访客的缓存键），必须留痕。
	ActionCacheRefresh = "cache.refresh"

	ActionLoginFail = "login.fail"
	ActionLogin     = "login.success"
	ActionLogout    = "logout"
	ActionPassword  = "password.change"
	// ActionAdminMobileLogin：管理员在小程序端登录（密码 / 微信免密）。
	// 与 PC 的 Cookie 登录不同，这条通路签发的令牌落在手机本地，能直接审批申请，
	// 属于「谁在什么时候拿到了管理员身份」的关键证据，必须留痕。
	ActionAdminMobileLogin = "admin.mobile_login"
	// ActionAdminWXBind：管理员把当前微信绑定到后台账号，之后可免密进审核。
	// 绑定等于给这个微信号开通管理员入口，是特权动作。
	ActionAdminWXBind = "admin.wx_bind"
	// ActionAdminTodoSubscribe：管理员在小程序里开启 / 关闭待办提醒。
	// 开启意味着这个微信会收到主动推送（与免密登录是不同的授权），
	// 事后要能回答「谁在什么时候打开了谁的待办通知」。
	ActionAdminTodoSubscribe = "admin.todo_subscribe"
	// ActionAdminWXUnbind / ActionEmployeeWXUnbind：后台代解绑微信。
	// 解绑会同时自增安全戳令该账号已签发的令牌立即失效（手机丢失时的救济动作），
	// 事后要能回答「谁在什么时候断掉了哪个账号的免密入口」。
	ActionAdminWXUnbind    = "admin.wx_unbind"
	ActionEmployeeWXUnbind = "employee.wx_unbind"
	// ActionWechatLookup 按完整 openid 反查它绑到了哪些账号（平台超管专属）。
	// 只读却特意破例留痕：这是把「微信身份 → 后台账号/企业」关联起来的少数入口，
	// 谁在什么时候查过哪个微信必须有据可查。Detail 只记命中条数，
	// 绝不写 openid 原文或掩码（见 employee.export 的破例约定）。
	ActionWechatLookup = "wechat.lookup"

	ActionAdminCreate = "admin.create"
	ActionAdminRename = "admin.rename"
	ActionAdminReset  = "admin.reset_password"
	ActionAdminDelete = "admin.delete"

	ActionCompanyCreate     = "company.create"
	ActionCompanyUpdate     = "company.update"
	ActionCompanyStatus     = "company.status"
	ActionCompanyAdminAdd   = "company.admin.create"
	ActionCompanyAdminReset = "company.admin.reset_password"
	// ActionCompanyCreateWithPack 按行业包开通企业（开通时一次性套用外观 / 分类 / 文案）。
	//
	// 单独一个动作而不是复用 company.create：普通开通只建一家空企业，按包开通则
	// 决定了这家企业**开箱长什么样**（风格、色系、九类骨架）。出客诉时先要回答的
	// 就是「这家当初套的是哪个包、哪个版本」，混进 company.create 里查不出来。
	// Detail 记包 code 与版本，不记包内容（内容是编译内置的，按 code+version 可查）。
	ActionCompanyCreateWithPack = "company.create_with_pack"
	// ActionCompanyPackUpgrade 把已绑定行业包的企业升级到当前二进制里的版本。
	//
	// 这是会改客户现网展示配置的写动作（外观 / 标题 / 留资承诺 / 分类），
	// 且它刻意跳过「客户已改」的项——事后必须能回答「谁在什么时候把哪家从
	// 哪个版本升到哪个版本、改了几项、保留了几项」，不能混在 company.update 里。
	// Detail 记版本号与计数，不记客户内容原文。
	ActionCompanyPackUpgrade = "company.pack_upgrade"
	// ActionCompanyPackBind 未绑定企业首次绑定行业包。
	//
	// 这是会把一批默认配置（外观 / 标题 / 留资承诺 / 分类骨架）落到客户现网的写动作，
	// 必须能回答「谁在什么时候给哪家绑了哪个包、改了几项、保留了几项」。
	ActionCompanyPackBind = "company.pack_bind"
	// ActionCompanyPackSwitch 已绑定企业换到另一个行业包。
	//
	// 换包不改历史业务数据（不删分类与案例），但会改现网展示默认与新增分类，
	// 必须记清从哪个包换到哪个包、版本与保留项计数。
	ActionCompanyPackSwitch = "company.pack_switch"
	// ActionCompanyPackFieldBackfill 给已开通企业补齐行业包后来新增的字段定义。
	//
	// 这是命令行运维动作（没有登录用户上下文），只补定义不写值，但仍会改变
	// 企业后台将来显示哪些字段、端上名片将来显示哪些行，必须能回答「什么时候
	// 给哪家补了哪些字段、依据哪个包」。Detail 记包 code / 版本 / 字段 key 列表，
	// 不记任何字段值。
	ActionCompanyPackFieldBackfill = "company.pack_field_backfill"
	// ActionCompanyPackIconBackfill 给已开通企业补齐包分类后来声明的默认封面图。
	//
	// 命令行运维动作（无登录用户上下文），只补 Icon 为空的已有同名分类，
	// 不覆盖客户换过的图；Detail 记包 code / 版本 / 实际补上的分类名列表。
	ActionCompanyPackIconBackfill = "company.pack_icon_backfill"
	// ActionIndustryPackStatus 平台超管启用 / 停用内置行业包（只影响后续开通 / 绑包 / 换包 / 升级）。
	//
	// 与 company.* 四类包动作分开：那些改的是**某家企业**的现网配置，这条改的是
	// **所有部署共用的包资产**能否继续被选用。已开通企业不受影响，但「谁在什么时候
	// 把哪个包停掉了」必须可查——否则运营会以为包从清单里消失了。
	ActionIndustryPackStatus = "industrypack.status"
	// ActionCompanyLicense 改某企业的授权（席位 / 到期 / 功能开关）。
	// 「改授权」直接决定客户能不能继续用：延长是收钱、缩短/过期是停服，
	// 两边都会引起客诉，必须留痕（谁在什么时候把谁的到期日改成了哪天）。
	ActionCompanyLicense = "company.license"
	// ActionCompanyStorageQuota 改某企业的存储配额（MB）。
	// 与授权同理：调大是让客户继续上传，调小可能立刻让上传失败，属计费/限流动作。
	ActionCompanyStorageQuota = "company.storage_quota"
	// ActionMPEntry 改某企业「小程序默认进入」（名片墙 / 指定员工名片）。
	// 这一项决定**所有访客**扫进来第一眼看到谁：从名片墙改成指定员工，
	// 等于把公司的门面从「全员」换成「一个人」，客户发现时通常已经很晚了。
	ActionMPEntry = "mp_entry.update"

	// ActionTenantStorageUpdate 平台超管代某企业填/改「自有对象桶」配置（含凭据）。
	//
	// 单独一个动作而不是复用 company.update：这条配置里装的是**客户的云凭据**，
	// 改它等于把该企业的文件流向改到另一个桶。出事时要能回答「谁在什么时候
	// 把哪家企业的文件指到了哪里」，混在「编辑企业」里就查不出来了。
	// Detail 只记 driver / endpoint / bucket / enabled 与「凭据是否被改」，
	// 绝不记 AccessKey / SecretKey（连掩码都不记，理由见 audit 包头部约定）。
	ActionTenantStorageUpdate = "storage.config.update"
	// ActionTenantStorageCheck 对某企业的桶做连通性自检。
	// 只读动作（不发对象、不写库业务数据），但它是**唯一的出向请求入口之一**，
	// 且要回写 status / last_error，沿用 url_probe 的破例留痕口径。
	// 成功失败都记：失败记录本身就是「这家企业配错了、什么时候发现的」的证据。
	ActionTenantStorageCheck = "storage.config.check"
	// ActionTenantStorageReset 删除某企业的自有存储配置 = 切回平台存储。
	// 后果是「该企业已有对象仍留在自己的桶里，但新上传回到平台盘」——
	// 这个切换点必须留痕，否则将来对账时无法解释「为什么这家企业的对象
	// 一半在一个桶、一半在平台盘」。
	ActionTenantStorageReset = "storage.config.reset"
	// ActionTenantStorageRekey 换 PII_ENC_KEY 后，对租户存储凭据做「旧密钥解密 → 新密钥重加密」回填。
	// 属高危运维动作（批量改写客户的云凭据密文），必须留痕：记录处理了多少行、是否提供了旧密钥，
	// 但绝不记录任何凭据明文 / 掩码。谁来执行由调用方决定（CLI 子命令记为 ActorSystem）。
	ActionTenantStorageRekey = "storage.config.rekey"
	// ActionStorageProfileUpdate 新建 / 修改一套存储或分发档案。
	// 档案是全局共享的连接信息与凭据：改一次会影响所有绑定它的企业，
	// 必须能回答「谁在什么时候把哪套档案的桶地址改成了什么」。
	ActionStorageProfileUpdate = "storage.profile.update"
	// ActionStorageProfileDelete 删除一套档案。删除前由接口挡住仍有绑定的档案，
	// 但删除动作本身仍要留痕（凭据随行消失，不可恢复）。
	ActionStorageProfileDelete = "storage.profile.delete"
	// ActionStorageProfileCheck 对档案做连通性自检，成功失败均留痕。
	ActionStorageProfileCheck = "storage.profile.check"
	// ActionStorageBindingUpdate 改全局默认或某企业的档案绑定。
	// 这是「文件到底写去哪」的最终开关，即时生效且影响面大，必须留痕。
	ActionStorageBindingUpdate = "storage.binding.update"
	// ActionStorageBindingRollback 把绑定一键切回切换前的档案（previous → current，交换）。
	// 与 update 分开记：回滚是「出事后的应急动作」，审计要能一眼定位谁在什么时候退回去，
	// 而不是混在一堆正常改绑里逐条翻 detail。
	ActionStorageBindingRollback = "storage.binding.rollback"
	// ActionStorageMigration 创建 / 启动 / 取消一键迁移任务。
	// 迁移会复制对象并可能自动切换绑定，属高危批量动作。
	ActionStorageMigration = "storage.migration"

	ActionEmployeeCreate = "employee.create"
	ActionEmployeeUpdate = "employee.update"
	// ActionEmployeeEntries 后台调整员工的小程序菜单功能授权（操作列「功能授权」弹窗）。
	// 这是权限配置变更，不是资料编辑——谁能看到哪些内部入口属于授权决定，必须能追到
	// 「谁在什么时候改了哪个员工的四项开关」。Detail 只记布尔值，不含 PII。
	ActionEmployeeEntries = "employee.entries"
	ActionEmployeeReset   = "employee.reset_password"
	ActionEmployeeStatus  = "employee.status"
	// ActionEmployeeCancel 员工本人注销账号（PIPL 删除权）：删除员工记录及关联 PII。
	// 这是不可逆的特权动作，必须留痕——否则「谁注销了谁、什么时候」无从查起。
	ActionEmployeeCancel = "employee.cancel"
	// ActionEmployeeExport 后台导出某员工个人信息（PIPL 查阅复制权协助义务）。
	// 虽是只读查询，但「把一个人的全部 PII 打包导出」本身就是高风险动作，
	// 必须留痕（与审计包「只读不记」的约定在此处特意破例，见文件头说明）。
	ActionEmployeeExport = "employee.export"
	// ActionEmployeeExportBatch 后台批量导出本租户全部员工 PII（CSV）。
	// 只读但「一次性带走全租户 PII」风险更高，沿用 employee.export 的破例留痕约定。
	ActionEmployeeExportBatch = "employee.export_batch"
	// ActionEmployeeWXBind 员工本人在「我的」页把微信绑到账号（含换微信号的覆盖写）。
	// 绑定等于给这个微信开了「免密进账号」的入口：手机丢失 / 微信号借人时，
	// 事后要能回答「谁在什么时候把哪个微信绑到了哪个账号」。与 admin.wx_bind 同构，
	// 差别是操作者为员工自己（actor_type=employee）。Detail 里绝不写 openid 或掩码——
	// 掩码同样是可关联的标识碎片，见 handler/wechat_binding.go 的统一口径。
	ActionEmployeeWXBind = "employee.wx_bind"
	// ActionStaffStyleReset 企业管理员一键清空本企业全部员工的样式覆盖（全部恢复跟随企业）。
	// 影响所有员工已保存的自选风格 / 名片卡背景，属于批量破坏性写操作，必须留痕。
	ActionStaffStyleReset = "staffstyle.reset"
	// ActionPosterTemplateSave 企业管理员保存本企业的海报模板（员工默认跟随）。
	ActionPosterTemplateSave = "poster.template.save"
	// ActionPosterTemplateReset 企业管理员把海报模板恢复为内置默认（删掉企业模板行）。
	ActionPosterTemplateReset = "poster.template.reset"
	// ActionWecomBotSave 企业管理员保存 / 启停企业微信群机器人通知（0100）。
	// Detail 只记是否改了地址与开关，绝不写 webhook 原文（含 key）。
	ActionWecomBotSave = "wecom.bot.save"
	// ActionWecomBotDelete 企业管理员解除企业微信群机器人绑定（删掉配置行）。
	ActionWecomBotDelete = "wecom.bot.delete"
	// ActionWecomBotTest 企业管理员点「发送测试」，验证群机器人是否接通。
	ActionWecomBotTest = "wecom.bot.test"
	// ActionWecomAppSave 企业管理员保存 / 启停企业微信自建应用定向提醒（0103）。
	// Detail 只记是否改了凭据与开关，绝不写 secret 原文。
	ActionWecomAppSave = "wecom.app.save"
	// ActionWecomAppDelete 企业管理员解除企业微信自建应用绑定（删掉配置行，保留成员映射）。
	ActionWecomAppDelete = "wecom.app.delete"
	// ActionWecomAppTest 企业管理员点「发送测试」，验证自建应用定向消息是否接通。
	ActionWecomAppTest = "wecom.app.test"
	// ActionWecomAppUserids 企业管理员批量维护管理员 / 员工的企微 userid 定向映射。
	// Detail 只记变更条数，不记 userid 原文。
	ActionWecomAppUserids = "wecom.app.userids"
	// ActionNotifyPreferenceSave 管理员 / 员工本人开关企微或钉钉定向提醒（0106）。
	// Detail 只记开关值，不记 userid 原文。
	ActionNotifyPreferenceSave = "notify.preference.save"

	ActionApplyApprove = "apply.approve"
	ActionApplyReject  = "apply.reject"

	// 企业自助注册：访客提交（匿名公开端点，无 actor）+ 平台超管审核。
	// 与 apply.* 分开——那条是员工加入已有企业，这条是创建全新企业，
	// 出问题时先要分清是哪条队列。提交也留痕（记企业名称 + 是否自动开通），
	// 便于追查「这台机器上谁在刷注册」。
	ActionCompanyRegisterSubmit  = "company.register_submit"
	ActionCompanyRegisterApprove = "company.register_approve"
	ActionCompanyRegisterReject  = "company.register_reject"

	// 备份：执行与下载。两者都是「数据离开系统边界」的动作——
	// 执行产出一份可下载的全量副本，下载则把它带走。只读但必须留痕，
	// 沿用 employee.export 的破例约定（见文件头）。
	ActionBackupRun      = "backup.run"
	ActionBackupDownload = "backup.download"

	// 小程序版本发布（代租户提审 / 发布）。这条链上每个动作都对应微信侧的
	// 真实后果（提审消耗审核额度、发布改变线上行为），所以逐个登记，
	// 且轮询导致的被动状态同步只在**状态真的变了**时记一条。
	ActionMPReleaseCreate    = "mp_release.create"
	ActionMPReleaseSubmit    = "mp_release.submit_audit"
	ActionMPReleaseStatus    = "mp_release.audit_status"
	ActionMPReleaseRelease   = "mp_release.release"
	ActionMPReleaseUndoAudit = "mp_release.undo_audit"
	// ActionMPReleaseUpload 后台代传代码。与上面几个动作不同，它**不改变微信侧
	// 业务状态**（只是生成体验版），但它是整条链上唯一「把代码送上服务器」的
	// 动作，且会消耗一次编译+上传——必须留痕，否则「这版代码是谁传的」无从查起。
	ActionMPReleaseUpload = "mp_release.upload"

	// ActionMediaTakedown 图片内容安全「下架」：把已确认违规的对象覆盖成占位图。
	// 这条必须留痕——覆盖是不可逆的（原图当场丢失），事后要能回答
	// 「谁在什么时候下的架、依据是哪条检测结论」。
	ActionMediaTakedown = "media_check.takedown"

	// ActionAuditPurge 按保留期清理审计日志（后台定时任务，见 purge.go）。
	// 删审计日志是最该被追责的动作之一：能删日志的人同时也能抹掉自己的痕迹。
	// 留痕后审计页能回答「清掉了多少条、按多少天的保留期清的」。
	ActionAuditPurge = "audit.purge"

	// ActionStatPurge 按保留期清理埋点原始数据（后台定时任务，见 handler/stat_purge.go）。
	// stat_events 只增不减，长期堆积会拖慢统计聚合与 CSV 导出；清理动作本身留痕，
	// 使后台审计页能看到「什么时候、按多少天、清了多少条」。
	ActionStatPurge = "stat.purge"

	// 访客线索闭环：提交（匿名，只记 staffId/source，不记任何 PII）、
	// 后台跟进（改状态 / 负责人 / 备注）与访客撤回（物理删除）。
	// 撤回必须留痕：PIPL 删除权被执行过这件事本身，是事后回应投诉的唯一证据。
	ActionLeadSubmit = "lead.submit"
	ActionLeadFollow = "lead.follow"
	// ActionLeadFollowCreate 新增一条跟进记录（员工 / 管理员在小程序或后台记录一次联系）。
	// 与 ActionLeadFollow 区分：后者是改状态/负责人/备注，前者是只增不改的时间线记录。
	// 只记渠道 / 状态 / 是否约了下次跟进，不记内容原文（内容可能含手机号）。
	ActionLeadFollowCreate = "lead.follow.create"
	ActionLeadWithdraw     = "lead.withdraw"
	// ActionLeadExport 批量导出线索 CSV。单列一个动作而不是复用查看类动作：
	// 导出是「把明文 PII 复制到本机」，与在页面上看一条是两种风险等级，
	// 审计里必须能单独筛出来。
	ActionLeadExport = "lead.export"
	// ActionEmployeeLeadNotify：员工在小程序里开启 / 关闭「新线索提醒」。
	// 开启意味着这个微信会收到主动推送（与免密登录是不同的授权），
	// 事后要能回答「谁在什么时候打开了自己的线索通知」。
	ActionEmployeeLeadNotify = "employee.lead_notify"

	// ActionCDNRefresh CDN 缓存刷新失败（覆盖写后让边缘旧缓存失效，见 handler.refreshCDN）。
	// 这是异步 best-effort 动作，失败不阻断主流程——但「文件改了、CDN 却没刷」会表现为
	// 线上仍是旧图，且只在下次换图那一刻才暴露。失败的告警单独留痕，事后才能回答
	// 「这次刷新什么时候、对几个 URL 失败了」。Detail 只记 url_count，绝不写错误原文或 URL：
	// 刷新错误常带连接串 / 签名 token，审计表一旦泄密反而比不记更糟。
	ActionCDNRefresh = "cdn.refresh"

	// ActionMirrorBackup 本地镜像回拉失败（异步 best-effort，见 internal/mirror）。
	// 对象已成功写入云桶，回拉只影响备份完整性，绝不能让上传报错；但没有留痕
	// 就等于「以为有备份、其实没有」，所以每次失败单独记一条。Detail 只记
	// tenant_id / key 前缀长度等元数据，不写底层错误（可能带桶名与内部路径）。
	ActionMirrorBackup = "storage.mirror_fail"

	// ActionStorageObjectDelete 平台超管删除单个对象（云桶 + 本地镜像双清）。
	// 删除不可逆且会留下裂图引用，因此必须显式二次确认才放行；审计只记
	// tenant_id / 扩展名，不记对象键（键里可能带业务标识）。
	ActionStorageObjectDelete = "storage.object_delete"

	// ActionURLProbe 后台「测试地址」：服务端会按管理员填的 URL 发一次出向 HEAD。
	// 按审计包「只读不记」的约定本不该留痕，但它能把服务器当代理访问任意主机，
	// 是典型 SSRF 入口——谁在什么时候测过哪个 host、结果如何必须有据可查。
	// 刻意只记 host，不记 path/query（常带签名 token）。
	ActionURLProbe = "url_probe.check"

	// ActionLicenseExpiring 授权临近到期 / 已到期（后台定时任务，见 license/remind.go）。
	// 这条不是「谁做了什么」，而是**系统在什么时候提醒过谁**——它是「我们提醒了、
	// 客户没续」与「我们根本没提醒就把他停服了」之间唯一的证据。
	// 按档位变化记录（warn → urgent → expired），不按天记，否则审计表会变成闹钟。
	ActionLicenseExpiring = "license.expiring"

	// 内容管理写操作（见 handler/content.go）。此前整份 content.go 零审计：
	// 客户名片页展示什么的最终决定权都在这几个接口，主页被人改了却查不出是谁。
	// 三张内容表共用「对象.编辑」一个动作，Detail 里的 op 区分 create / update / delete，
	// 既不炸审计字典，也能回答「谁在什么时候动了哪一行」。
	ActionContentInfo     = "content.info"
	ActionContentProfile  = "content.profile"
	ActionContentCategory = "content.category"
	ActionContentProject  = "content.project"
	ActionContentService  = "content.service"
	// 0122：企业资质荣誉（独立证书墙，与业绩分类解耦）
	ActionContentHonor = "content.honor"
	ActionContentLayout   = "content.layout"
	// ActionContentSort 批量排序（三个资源共用 /sort 路由），TargetID 记完整路由。
	ActionContentSort = "content.sort"

	// P2 自定义字段（见 handler/field.go）：字段定义决定端上渲染什么，字段值决定
	// 对外展示什么，两者都必须能回答「谁在什么时候改的」。Detail 只记字段名、
	// 类型、范围，不记值本身——客户填的可能是经营信息，审计不该多存一份。
	ActionFieldCreate    = "field.create"
	ActionFieldUpdate    = "field.update"
	ActionFieldDelete    = "field.delete"
	ActionFieldValueSave = "field.value_save"
)

// ResultSuccess / ResultFail 操作结果。
const (
	ResultSuccess = "success"
	ResultFail    = "fail"
)

// ActorType 操作者类型。
const (
	ActorAdmin     = "admin"
	ActorEmployee  = "employee"
	ActorAnonymous = "anonymous"
	// ActorSystem 系统自身（无 gin 上下文的后台任务，如审计日志按保留期清理）。
	// 不能归到 anonymous：anonymous 的语义是「未登录的人」，而清理是系统在无人
	// 值守时做的动作——混在一起会让「有人未登录就删了日志」变成假警报。
	ActorSystem = "system"
)

// Sensitive 敏感值在审计详情里的占位符。
// Detail 里凡是需要表达「这个值改了但不记录内容」的地方一律用它。
const Sensitive = "******"

// Entry 一条审计记录（调用方按需填字段，未填的由 Record 从 gin 上下文补齐）。
type Entry struct {
	Action     string         // 见动作常量
	TargetType string         // setting / admin / company / employee ...
	TargetID   string         // 目标标识（字符串，兼容非数字主键）
	Detail     map[string]any // 变更摘要（敏感值用 Sensitive 占位）
	Result     string         // ResultSuccess / ResultFail；为空视同 success
	ActorName  string         // 可选：接口已知用户名时传入（登录失败时还没有身份）
	ActorType  string         // 可选：系统动作填 ActorSystem；留空则按 gin 上下文判定
}

// Record 写入一条审计日志：操作者身份优先从 gin 上下文取（中间件已注入），
// 取不到时降级为 anonymous（如登录接口本身失败）。
// 写入失败只打印 [WARN] 并继续——审计是旁路，不能因为它失败就让业务请求失败。
func Record(db *gorm.DB, c *gin.Context, e Entry) {
	if db == nil {
		return
	}
	actorType, actorID, companyID := ActorAnonymous, int64(0), int64(0)
	if c != nil {
		actorID = c.GetInt64("staffId")
		companyID = c.GetInt64("companyId")
		switch {
		case actorID == 0:
			actorType = ActorAnonymous
		case c.GetString("role") == "employee":
			actorType = ActorEmployee
		default:
			actorType = ActorAdmin
		}
	}
	// 显式指定的操作者类型优先（系统动作没有 gin 上下文，只能由调用方指定）
	if e.ActorType != "" {
		actorType = e.ActorType
	}
	result := e.Result
	if result == "" {
		result = ResultSuccess
	}
	// 操作人姓名：调用方没给（多数接口只知道自己的 id）时按 id 反查一次。
	// 不能省——日志里只有 actor_id 的话，管理员还得自己去 admin 表对号，等于没记。
	actorName := e.ActorName
	if actorName == "" && actorID > 0 {
		actorName = lookupName(db, actorType, actorID)
	}
	// 系统动作没有 id 可反查，给个固定展示名——否则审计列表里这一行操作人是空的。
	if actorName == "" && actorType == ActorSystem {
		actorName = "系统"
	}

	detail := ""
	if len(e.Detail) > 0 {
		if b, err := json.Marshal(e.Detail); err == nil {
			detail = string(b)
		}
	}

	ip := ""
	if c != nil {
		ip = c.ClientIP()
	}

	row := model.AuditLog{
		ActorType:  actorType,
		ActorID:    actorID,
		ActorName:  actorName,
		CompanyID:  companyID,
		Action:     e.Action,
		TargetType: e.TargetType,
		TargetID:   e.TargetID,
		Detail:     detail,
		IP:         ip,
		Result:     result,
		CreatedAt:  time.Now(),
	}
	if err := db.Create(&row).Error; err != nil {
		log.Printf("[WARN] audit record failed (action=%s): %v", e.Action, err)
	}
}

// lookupName 按操作人类型与 id 反查姓名（后台操作低频，多一次查询可接受）。
// 查不到时返回空串而不是报错：审计不能因为名字查不到就整条不记。
func lookupName(db *gorm.DB, actorType string, actorID int64) string {
	switch actorType {
	case ActorAdmin:
		var a model.Admin
		if err := db.Select("username").First(&a, "id = ?", actorID).Error; err == nil {
			return a.Username
		}
	case ActorEmployee:
		var e model.Employee
		if err := db.Select("name").First(&e, "staff_id = ?", actorID).Error; err == nil {
			return e.Name
		}
	}
	return ""
}

// DetailKeys 把「变更了哪些设置项」转成审计详情；敏感项只记「已修改」，不落明文。
// isSecret 由调用方传入（setting.IsSecret），避免本包反向依赖 setting 的内部实现。
func DetailKeys(values map[string]string, isSecret func(string) bool) map[string]any {
	out := make(map[string]any, len(values))
	for k, v := range values {
		if isSecret != nil && isSecret(k) {
			// 敏感项：只表达「改动了」，值的有无用 changed/cleared 区分
			if v == "" {
				out[k] = map[string]any{"changed": true, "cleared": true}
			} else {
				out[k] = Sensitive
			}
			continue
		}
		out[k] = v
	}
	return out
}
