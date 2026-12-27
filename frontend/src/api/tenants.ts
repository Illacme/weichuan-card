import http, { toPaged, type Paged } from './request'

// 企业管理（多租户第一期，仅平台超级管理员可用）：
// 开通/停用企业、企业管理员管理。企业管理员调用会被后端 403 拒绝。
// 列表走服务端分页（page/size/keyword/status），见 api/request.ts 的 Paged 约定。

export interface CompanyItem {
  id: number
  name: string
  shortName: string
  status: 'enabled' | 'disabled'
  /** 小程序接入方式（迁移 0087）：platform=平台统一版 / independent=企业自有小程序。
   *  决定企业管理页显示哪些操作，平台版的凭据/版本入口没有意义。 */
  mpMode?: 'platform' | 'independent'
  /** 登录页白标码（登录页根路径 /<白标码>）；命中后登录页显示该企业简称。空串 = 未配置 */
  loginCode?: string
  /** 是否开启该租户的「云对象本地镜像备份」（迁移 0056）。默认 false。 */
  localMirrorEnabled?: boolean
  createdAt: string
  employeeCount: number
  adminCount: number
  /** 该企业是否已配好独立小程序凭据（AppID + AppSecret 成对非空）。
   *  false 时企业员工生成海报码会回落到平台全局小程序——需要平台代填。 */
  wxConfigured?: boolean
  /** 已用存储（字节）。注意口径：**自本功能启用起累计的上传量**，
   *  不是磁盘真实占用（历史文件无法可靠归属租户，见后端 model.StorageUsage）。 */
  storageBytes?: number
  /** 是否有授权行。false = 未配置 = 不限制（存量企业升级后就是这种）。 */
  licenseExists?: boolean
  /** 版本标识：trial / platform / private，空串 = 未设置 */
  licenseEdition?: string
  /** 员工席位上限；0 = 不限制 */
  licenseSeats?: number
  /** 到期日 YYYY-MM-DD；空串 = 不过期 */
  licenseExpiresAt?: string
  /** 是否已过期（过期后该企业后台只读：能登录看，不能改） */
  licenseExpired?: boolean
  /** 开通时套用的行业包 code；空串 = 未绑定（存量企业 / 手动创建未选包） */
  industryPackCode?: string
  /** 当初应用的包版本；空串 = 未绑定 */
  industryPackVersion?: string
  /**
   * 记录的包版本落后于当前二进制里的包版本（该升级了）。
   * 未绑定 / 包已从二进制移除时为 false（后者是「不再认识这个包」，不是过时）。
   */
  industryPackOutdated?: boolean
}

export interface CompanyWXApp {
  /** 明文 AppID（只读回传，供界面展示当前值） */
  appId: string
  /** 是否成配好。false 包含两种情况：从没配过、只填了 AppID 而 Secret 被清空 */
  configured: boolean
  /** 该企业是否允许平台代发小程序版本。企业关掉后，后台一切提审/发布/撤回都会被拒 */
  releaseEnabled?: boolean
  /** 是否配了小程序「代码上传密钥」。与 AppSecret 是两把不同的钥匙：
   *  AppSecret 只能调提审/发布接口，上传代码只认这把。永不明文回传 */
  uploadKeyConfigured?: boolean
  /** 审核结果通知订阅模板 ID。仅企业独立版小程序需要（模板与 AppID 绑定，
   *  必须用企业自己账号下的模板）；平台模式留空、走系统设置里的全局那一份 */
  subscribeTmplId?: string
  /** 是否配了订阅模板（内容回明文，非密钥） */
  subscribeTmplConfigured?: boolean
  /** 订阅模板字段名，逗号分隔、顺序=事项/结果/备注。留空即用默认 thing1,phrase2,thing3 */
  subscribeTmplFields?: string
  /** 管理员待办提醒模板 ID。与审核结果模板分开：收件人 / 跳转页 / 配额都不同 */
  adminTodoTmplId?: string
  /** 管理员待办提醒模板字段名，顺序=事项/摘要/备注 */
  adminTodoTmplFields?: string
  /** 新线索提醒模板 ID。收件人是名片主人本人，与审核结果 / 管理员待办都分开 */
  leadNotifyTmplId?: string
  /** 新线索提醒模板字段名，顺序=事项/摘要/备注 */
  leadNotifyTmplFields?: string
  /** 该企业专属小程序源码目录（含 project.config.json）。空串 = 回落全局 MP_SOURCE_DIR。
   *  客户专属小程序把品牌名编译期写进源码，多客户各自一份目录，上传时按企业选。 */
  sourceDir?: string
}

export interface CompanyAdminItem {
  id: number
  username: string
  createdAt: string
  /** 是否绑定了小程序端免密登录用的微信。后端只回布尔与掩码，绝不回 openid 原文 */
  wechatBound?: boolean
  wxOpenidMasked?: string
}

// 企业列表（含员工/管理员数量），服务端分页 + 关键字（名称/简称）+ 状态 + 复合筛选。
// 这是「企业管理」页用的重接口：每条带员工数/授权/存储等统计，且受 maxPageSize=100 限制。
export function listCompanies(params: {
  page?: number
  size?: number
  keyword?: string
  status?: string
  mpMode?: string
  license?: string
  wxConfigured?: string
  pack?: string
} = {}): Promise<Paged<CompanyItem>> {
  return http.get('/admin/companies', { params }).then((r) => toPaged<CompanyItem>(r))
}

/**
 * 顶栏企业下拉专用的轻量全量接口。
 *
 * 为什么不用上面的 listCompanies：那个接口受分页 maxPageSize=100 限制，
 * 第 101 家起就列不出来（正式站朗汇正好是 101），且每条都带下拉用不到的统计。
 * 本接口只回 id/名称/简称/状态，不分页、一次拉全——企业数是可控的百级，
 * 全量也就几 KB。关键字仍走服务端过滤，与下拉的远程搜索对接。
 */
export interface CompanyOption {
  id: number
  name: string
  shortName: string
  status: 'enabled' | 'disabled'
}

export function listCompanyOptions(keyword?: string): Promise<CompanyOption[]> {
  return http
    .get<{ code: number; data?: CompanyOption[] }>('/admin/companies/options', {
      params: keyword ? { keyword } : {},
    })
    .then((r) => r.data || [])
}

// 开通企业：name 必填，shortName 为企业简称（侧边栏品牌名 + 公司信息简称初始值）；
// loginCode 为登录页白标码（登录链接 /<白标码>），可选，小写字母/数字/连字符，不能与后台路径同名；
// adminUsername + adminPassword 要么都填（一并建企业管理员），要么都不填；
// seedCategories 是否复制业绩分类模板（经典业绩 8 类，只带名称、可改名可删）。
// 后端用指针区分「没传」和「传 false」——没传按复制处理。
export function createCompany(payload: {
  name: string
  shortName?: string
  loginCode?: string
  adminUsername?: string
  adminPassword?: string
  seedCategories?: boolean
  /** 行业包 code：选了包就按行业一步到位（失败整体回滚）；留空 = 内置八类模板 */
  industryPackCode?: string
  /** 小程序接入方式，默认 platform；开通时就走自有小程序的传 independent */
  mpMode?: 'platform' | 'independent'
}) {
  return http.post<{
    code: number
    data?: {
      id: number
      name: string
      shortName: string
      industryPackCode?: string
      industryPackVersion?: string
    }
  }>('/admin/companies', payload)
}

// 编辑企业（名称 / 简称 / 白标码）：简称改后同步侧边栏品牌名，但不回写公司信息里的简称
// （公司信息简称仅用于小程序展示，由企业管理员在「公司信息」页自行维护）。
// loginCode 留空表示清除该企业白标码（登录页回落全局品牌）；后端按全量覆盖写入。
export function updateCompany(id: number, payload: { name: string; shortName?: string; loginCode?: string; localMirrorEnabled?: boolean }) {
  return http.put(`/admin/companies/${id}`, payload)
}

// 切换小程序接入方式（迁移 0087）。
// 从 independent 切回 platform 时，必须显式确认删除该企业的自有小程序凭据；
// 不确认后端会拒绝，避免「界面按平台版隐藏、运行期仍用企业 AppID」的半混合态。
export function setCompanyMPMode(
  id: number,
  mpMode: 'platform' | 'independent',
  clearCredentials = false,
) {
  return http.put(`/admin/companies/${id}/mp-mode`, { mpMode, clearCredentials })
}

// 停用 / 启用企业（停用后该企业的管理员与员工均不能登录）
export function setCompanyStatus(id: number, status: 'enabled' | 'disabled') {
  return http.post(`/admin/companies/${id}/status`, { status })
}

// 企业管理员列表：单个企业下的管理员数量天然有界（几个），不做分页，
// 保持返回数组——分页只为「会随时间增长」的列表服务，别为了统一而统一。
export function listCompanyAdmins(id: number) {
  return http.get<{ code: number; data?: CompanyAdminItem[] }>(`/admin/companies/${id}/admins`)
}

// 新增企业管理员
export function createCompanyAdmin(id: number, username: string, password: string) {
  return http.post(`/admin/companies/${id}/admins`, { username, password })
}

// 平台超管重置企业管理员密码 → 服务端生成并返回一次性初始密码。
// 与员工重置密码同口径：超管拿到后线下转交，且旧会话因安全戳自增立即失效。
// 后端只存哈希，这个密码只在这一次返回里出现，关掉就再也拿不回来。
export function resetCompanyAdminPassword(companyId: number, adminId: number) {
  return http
    .post(`/admin/companies/${companyId}/admins/${adminId}/reset-password`)
    .then((r: any) => r.initialPassword as string)
}

// ===== 租户小程序凭据（平台超管代填）=====
// 小程序有两种形态：平台模式一个 appid 服务所有企业（用 sys_setting 的全局那份）；
// 企业独立版每企业一个 appid，共用同一套后端，必须按租户隔离——不隔离的话
// 企业员工生成的小程序码指向的是平台小程序，扫进去跳到别人的名片。
// AppSecret 永不回传（与 sys_setting.wx_appsecret 同策略），configured 只表示「成对且非空」。
export function getCompanyWXApp(id: number) {
  return http.get<{ code: number; data?: CompanyWXApp }>(`/admin/companies/${id}/wechat`)
}

// 保存租户小程序凭据。
// 后端用指针区分三种意图：字段不出现 = 保持原值；传空串 = 显式清空；非空 = 覆盖。
// AppSecret / 上传密钥都不可回读，前端打开弹窗时框是空的，那只是「没改」而不是
// 「清空」——未改动的字段必须从 payload 里整个省略，否则一次「只改上传密钥」
// 就会把已有 AppSecret 清掉、静默回落平台小程序。
// AppID 留空 = 清空整份企业凭据、回落平台统一版（后端显式支持）。
// releaseEnabled 是「允许平台代发版本」开关：企业独立版的小程序归企业自己管，
// 关掉后后台登记/提审/发布/撤回全部 403。不传 = 保持原值（后端用指针区分
// 「没传」与「传了 false」，所以只改 AppID 的保存不会顺带关掉企业权限）。
// uploadKey 是小程序「代码上传密钥」（.key 文件内容），语义同 appSecret。
// 它与 AppSecret 不是同一把钥匙——上传代码只认它，见 api/mpRelease.ts 的 uploadMPRelease。
// subscribeTmplId / subscribeTmplFields 是审核结果订阅通知的模板（仅企业独立版需要，
// 因为模板与 AppID 绑定）：空串 = 清空并落回系统设置里的全局模板（平台模式）；
// 企业已是独立 AppID 却只清模板不留新值，后端视为「该企业不发订阅通知」。
// adminTodoTmplId / adminTodoTmplFields 同语义，但服务的是管理员待办提醒，
// 不能与审核模板混用（按模板计一次性订阅配额，且收件人/跳转页不同）。
export function saveCompanyWXApp(
  id: number,
  payload: {
    appId: string
    /** 不传=保持原值；空串=显式清空；非空=覆盖 */
    appSecret?: string
    releaseEnabled?: boolean
    /** 不传=保持原值；空串=显式清空；非空=覆盖 */
    uploadKey?: string
    subscribeTmplId?: string
    subscribeTmplFields?: string
    adminTodoTmplId?: string
    adminTodoTmplFields?: string
    leadNotifyTmplId?: string
    leadNotifyTmplFields?: string
    /** 空串 = 清空、回落全局 MP_SOURCE_DIR */
    sourceDir?: string
  }
) {
  return http.put(`/admin/companies/${id}/wechat`, payload)
}

// ===== 租户授权（B4：试用 → 转正 / 延期 / 改席位）=====
// 平台模式下开通企业会自动写一条试用授权（席位 + 到期日，口径见系统设置 → 授权）。
// 到期后该企业后台自动降级只读——**降权是自动的，恢复不是**，所以必须有这组接口，
// 否则"续费"要落到人工改数据库，收钱闭环断在一半。
export interface CompanyLicense {
  companyId: number
  /** 是否已有授权行。false = 未配置 = 不限制（存量企业） */
  exists: boolean
  edition: string
  /** 员工席位上限；0 = 不限制 */
  seats: number
  /** 到期日 YYYY-MM-DD；空串 = 不过期 */
  expiresAt: string
  features: string
  expired: boolean
  employeeCount: number
  /** 当前试用口径：界面提示"新开通的企业会拿到 N 席 / M 天" */
  trial: { enabled: boolean; days: number; seats: number }
}

export function getCompanyLicense(id: number) {
  return http.get<{ code: number; data?: CompanyLicense }>(`/admin/companies/${id}/license`)
}

// seats=0 表示不限席位，expiresAt 留空表示不过期——两者都是正式客户的常态，
// 后端用 map 写库以保证「清空到期」真的落成 NULL（结构体零值会被写成 0000-00-00）。
export function saveCompanyLicense(
  id: number,
  payload: { edition: string; seats: number; expiresAt: string; features: string }
) {
  return http.put(`/admin/companies/${id}/license`, payload)
}

// ===== 租户存储用量（B3）=====
export interface StorageUsageInfo {
  companyId: number
  bytes: number
  files: number
  quotaBytes: number
  /** 该租户的配额覆盖（MB）；0 = 未单独设置，跟随全局 */
  quotaMb: number
  percent: number
  humanBytes: string
  humanQuota: string
  unlimited: boolean
  quotaGlobal: number
  /** 平台配额是否适用于该企业；false = 该企业使用自有存储，平台配额不限制其上传（仅计量展示） */
  platformQuotaApplies: boolean
}

// 查某企业的用量与配额。不传 companyId 时后端按当前登录身份取（企业管理员即本企业）。
export function getStorageUsage(companyId?: number) {
  return http.get<{ code: number; data?: StorageUsageInfo }>('/admin/storage', {
    params: companyId ? { companyId } : {},
  })
}

// 设置某企业的配额覆盖（MB）。0 = 跟随全局设置。仅平台超管可用。
export function saveStorageQuota(companyId: number, quotaMb: number) {
  return http.put('/admin/storage/quota', { companyId, quotaMb })
}
