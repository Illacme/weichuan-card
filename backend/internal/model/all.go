package model

// All 返回需要建表的全部业务模型，是建表清单的**唯一权威来源**。
//
// 历史上这份清单被复制了三份（cmd/devserver 的 devModels、handler_test 的两处
// AutoMigrate），新增模型时漏改任何一份都不报编译错，只在运行期报
// `no such table`——曾因漏加 RevokedSession，被中间件「查询出错按已吊销处理」
// 放大成「登录成功后所有请求 401」。现在三处都改为调用本函数。
//
// 不含 `setting.Setting`：sys_setting 由 `setting.Init` 自行 AutoMigrate
// （两个入口都在建表后调用它），且 setting 包依赖 model，反向引用会成环。
func All() []interface{} {
	return []interface{}{
		&Employee{}, &CompanyInfo{}, &CompanyProfile{},
		&AchievementCategory{}, &ProjectCase{}, &BizService{},
		&HomeLayout{}, &StatEvent{}, &Admin{},
		&OpenApply{}, &CardModifyApply{}, &CompanyRegisterApply{},
		&RevokedSession{}, &Company{},
		&AuditLog{},              // 操作审计日志（后台写操作与登录失败留痕）
		&RateLimitHit{},          // 限流计数（多副本共享，见该类型注释）
		&PosterPref{},            // 海报个性化设置（自定义背景 + 版式，按员工一行）
		&CompanyWXApp{},          // 租户小程序凭据（按企业隔离，一个企业一个小程序）
		&MPRelease{},             // 小程序版本发布记录（平台代租户上传/提审/发布）
		&MediaCheck{},            // 图片/音频内容安全检测记录（异步送检 → 消息推送回调 → 后台下架）
		&TenantLicense{},         // 按租户（企业）的授权记录：席位 / 到期 / 功能开关（Phase 4）
		&StorageUsage{},          // 按租户累计的存储用量（上传字节数 / 文件数，配额检查用）
		&StorageBackfillRef{},    // 存量回填台账（P3；old_value 是回滚依据，见 migrations/0045）
		&StorageProfile{},        // 文件存储：多套连接配置，供绑定引用（0054）
		&DeliveryProfile{},       // CDN 分发配置：域名与刷新凭据，独立于存储（0054）
		&StorageBinding{},        // 文件存储绑定：全局默认 + 企业覆盖（0054）
		&StorageMigrationJob{},   // 一键迁移任务（0054）
		&StorageMigrationError{}, // 迁移失败对象清单（0054）
		&Lead{},                  // 访客明示留资线索（0070；PII 加密 + 撤回删除）
		&LeadFollow{},            // 线索跟进记录时间线（0101；内容加密，只增不改）
		&CompanyFieldDef{},       // P2 自定义字段定义（0083；行业包 fields 的租户落地）
		&CompanyFieldValue{},     // P2 企业级字段值（0083）
		&EmployeeFieldValue{},    // P2 员工级字段值（0083）
		&IndustryPackSetting{},   // 行业包运行时启用/停用覆盖（0085；未配置时跟随编译清单）
		&StaffStyleOverride{},    // 员工名片样式有限自助覆盖（0096；企业白名单开关控制是否生效）
		&PosterTemplate{},        // 企业级海报模板（0097；员工默认跟随，可自定义后恢复跟随）
		&CompanyWecomBot{},       // 企业微信群机器人通知配置（0100；新线索发到销售群）
		&CompanyWecomApp{},       // 企业微信自建应用定向提醒配置（0103；按 userid 精准派单）
		&NotifyDeliveryState{},   // 通知通道投递状态（0105；统一失败可见性，不含 PII）
		&WeeklyReport{},          // 每周经营周报快照与去重（0110；C2 周报提醒，只含聚合计数）
		&CompanyHonor{},          // 企业资质荣誉独立证书墙（0122；与业绩分类解耦）
	}
}
