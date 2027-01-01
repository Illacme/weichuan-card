import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/storageProfiles', () => ({
  listStorageProfiles: vi.fn().mockResolvedValue([]),
  listDeliveryProfiles: vi.fn().mockResolvedValue([]),
  listStorageBindings: vi.fn().mockResolvedValue({ global: {}, companies: [] }),
  saveGlobalBinding: vi.fn().mockResolvedValue({}),
}))
vi.mock('@/api/settings', () => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(async () => ({ code: 0, data: { restartKeys: [] } })),
  refreshPublicCache: vi.fn(async () => ({ code: 0, data: { cacheVersion: 2 } })),
  getPublicSettings: vi.fn(async () => ({ code: 0, data: { brand_name: '微传名片' } })),
  // 路径选择器：三项 pathKind 配置各自会打开一个弹窗，点「浏览…」时拉一次目录
  browseServerPaths: vi.fn(async () => ({
    code: 0,
    data: {
      kind: 'source_dir',
      path: '/opt',
      selected: '/opt',
      selectedIsDir: true,
      parent: '/',
      home: '/home/dev',
      entries: [],
      truncated: false,
      current: { ok: false, message: '当前目录还不能用' },
      suggestions: [],
    },
  })),
}))
vi.mock('@/api/mediaCheck', () => ({
  getMediaCheckConfig: vi.fn().mockResolvedValue({
    enabled: true,
    tokenReady: true,
    aesReady: true,
    credReady: true,
    pushUrl: 'https://wecard.ziyuanxingqiu.cn/api/wechat/msgpush',
    pending: 0,
    risky: 0,
  }),
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

import { ElMessage, ElMessageBox } from 'element-plus'
import { browseServerPaths, getSettings, refreshPublicCache, updateSettings } from '@/api/settings'
import { getMediaCheckConfig } from '@/api/mediaCheck'
import { useSettingsStore } from '@/store/settings'
import Settings from './Settings.vue'
import type { SettingItem } from '@/api/settings'

// 与后端 setting.registry 一致的夹具（分组 / 类型 / 值 / 生效方式元数据 / 中文名）
const items: SettingItem[] = [
  { key: 'brand_name', name: '品牌名称', group: 'general', type: 'string', value: '微传名片', description: '品牌名', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'miniprogram_base_url', name: '小程序接口基址', group: 'miniprogram', type: 'string', value: '', description: '小程序基址', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'default_company_id', name: '缺省租户', group: 'miniprogram', type: 'string', value: '', description: '平台小程序裸启动时展示的企业', secret: false, restart: false, readOnly: false, envVar: 'DEFAULT_COMPANY_ID', configured: false },
  { key: 'portal_company_scope', name: '门户企业范围', group: 'miniprogram', type: 'string', value: 'custom', options: ['all', 'platform', 'custom'], description: '平台门户展示哪些企业', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'portal_company_ids', name: '门户可见企业', group: 'miniprogram', type: 'string', value: '', description: '平台门户展示的企业白名单', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'portal_intro_desc', name: '门户介绍文案', group: 'miniprogram', type: 'string', value: '', description: '平台门户品牌区介绍', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'public_cache_ttl_seconds', name: '公开接口缓存时长', group: 'miniprogram', type: 'int', value: '0', description: '公开接口缓存时长', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'public_cache_version', name: '公开接口缓存版本', group: 'miniprogram', type: 'int', value: '1', description: '缓存版本', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'mp_register_enabled', name: '开放企业自助注册', group: 'miniprogram', type: 'bool', value: 'false', description: '平台小程序注册入口', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'mp_register_auto_approve', name: '注册申请免审核自动开通', group: 'miniprogram', type: 'bool', value: 'false', description: '注册申请自动开通', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'upload_allow_ext', name: '允许上传的文件类型', group: 'upload', type: 'string_slice', value: 'png,jpg', description: '扩展名', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'upload_max_mb', name: '单张图片大小上限', group: 'upload', type: 'int', value: '10', description: '上传上限', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'upload_video_max_mb', name: '单个视频大小上限', group: 'upload', type: 'int', value: '100', description: '视频上限', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'presign_put_ttl_minutes', name: '直传链接有效期', group: 'upload', type: 'int', value: '15', description: '预签名时效', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'sign_get_ttl_minutes', name: '签名下载链接有效期', group: 'upload', type: 'int', value: '30', description: '签名下载时效', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wx_appid', name: '小程序 AppID', group: 'wechat', type: 'string', value: '', description: 'AppID', secret: false, restart: false, readOnly: false, envVar: 'WX_APPID', configured: false },
  { key: 'wx_appsecret', name: '小程序 AppSecret', group: 'wechat', type: 'string', value: '******', description: 'AppSecret（敏感）', secret: true, restart: false, readOnly: false, envVar: 'WX_APPSECRET', configured: true },
  { key: 'wxacode_ttl_hours', name: '小程序码缓存时长', group: 'wechat', type: 'int', value: '720', description: '小程序码 TTL', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wxacode_sign_ttl_minutes', name: '小程序码签名链接有效期', group: 'wechat', type: 'int', value: '60', description: '小程序码签名时效', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wxacode_rate_limit_per_min', name: '微信公开接口频率限制', group: 'wechat', type: 'int', value: '30', description: '小程序码限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  // pathKind 三项：界面在文本框旁渲染「浏览…」按钮，点击弹出服务端目录选择器
  { key: 'mp_node_bin', name: 'Node 可执行文件', group: 'mpupload', type: 'string', value: '', description: 'Node 路径', secret: false, restart: false, readOnly: false, envVar: 'MP_NODE_BIN', pathKind: 'node_bin', configured: false },
  { key: 'mp_ci_module_dir', name: 'miniprogram-ci 安装目录', group: 'mpupload', type: 'string', value: '', description: 'ci 模块目录', secret: false, restart: false, readOnly: false, envVar: 'MP_CI_MODULE_DIR', pathKind: 'module_dir', configured: false },
  { key: 'mp_source_dir', name: '小程序源码目录', group: 'mpupload', type: 'string', value: '', description: '源码目录', secret: false, restart: false, readOnly: false, envVar: 'MP_SOURCE_DIR', pathKind: 'source_dir', configured: false },
  { key: 'mp_upload_timeout_sec', name: '上传超时（秒）', group: 'mpupload', type: 'int', value: '300', description: '超时', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wxacode_env_version', name: '小程序码环境版本', group: 'wechat', type: 'string', value: 'release', description: '出码指向哪个版本', secret: false, restart: false, readOnly: false, envVar: '', options: ['release', 'trial', 'develop'], configured: true },
  { key: 'access_token_ttl_minutes', name: '登录凭证有效期', group: 'auth', type: 'int', value: '15', description: 'access 有效期', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'login_rate_limit_per_min', name: '登录尝试频率限制', group: 'auth', type: 'int', value: '10', description: '登录限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  // 迁移 0059 / 0060：连接信息进文件存储、CDN 凭据进CDN 分发，sys_setting 只留两个指针
  { key: 'platform_storage_profile_id', name: '主存储配置', group: 'storage', type: 'string', value: '1', description: '指向系统自带的文件存储（系统自动维护）', secret: false, restart: true, readOnly: false, envVar: '', configured: true },
  { key: 'platform_delivery_profile_id', name: '平台自身 CDN 配置', group: 'storage', type: 'string', value: '1', description: '指向系统自带的 CDN 分发（系统自动维护）', secret: false, restart: true, readOnly: false, envVar: '', configured: true },
  { key: 'upload_dir', name: '服务器上传目录', group: 'storage', type: 'string', value: '', description: '本地落盘目录', secret: false, restart: true, readOnly: false, envVar: 'UPLOAD_DIR', configured: false },
  { key: 'mirror_dir', name: '备份存储目录', group: 'storage', type: 'string', value: '', description: '云对象本地副本目录', secret: false, restart: true, readOnly: false, envVar: 'MIRROR_DIR', configured: false },
  { key: 'local_mirror_enabled', name: '备份存储开关', group: 'storage', type: 'bool', value: 'true', description: '备份存储总闸', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'cookie_domain', name: '登录 Cookie 作用域', group: 'security', type: 'string', value: '', description: 'Cookie 作用域', secret: false, restart: true, readOnly: true, envVar: 'COOKIE_DOMAIN', configured: false },
  { key: 'cookie_secure', name: '登录 Cookie 强制 HTTPS', group: 'security', type: 'bool', value: 'false', description: 'Cookie Secure', secret: false, restart: true, readOnly: true, envVar: 'COOKIE_SECURE', configured: true },
  { key: 'db_dsn', name: '数据库连接串', group: 'security', type: 'string', value: '******', description: '数据库连接串', secret: true, restart: true, readOnly: true, envVar: 'DB_DSN', configured: true },
  { key: 'jwt_key', name: '登录签名密钥', group: 'security', type: 'string', value: '******', description: 'JWT 密钥', secret: true, restart: true, readOnly: true, envVar: 'JWT_KEY', configured: true },
  { key: 'pii_enc_key', name: '个人信息加密密钥', group: 'security', type: 'string', value: '******', description: 'PII 密钥', secret: true, restart: true, readOnly: true, envVar: 'PII_ENC_KEY', configured: true },
  { key: 'independent_lock', name: '独立版企业锁定', group: 'feature', type: 'bool', value: 'false', description: '独立版锁定', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'metrics_enabled', name: '开放监控指标', group: 'feature', type: 'bool', value: '', description: '指标开关', secret: false, restart: false, readOnly: false, envVar: 'METRICS_ENABLED', configured: false },
  { key: 'stat_retention_days', name: '统计数据保留天数', group: 'stats', type: 'int', value: '0', description: '埋点原始数据保留天数，超期自动清理。0=永不清理', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  // 以下 22 项补齐到与 registry 完全一致：契约测试从「夹具 ⊆ registry」收紧为相等，
  // 少一项就说明有配置项从未进过视图测试——registry 改了 group/type 也不会有人发现。
  { key: 'wx_upload_key', name: '小程序代码上传密钥', group: 'wechat', type: 'string', value: '******', description: '代码上传密钥', secret: true, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wx_msg_token', name: '消息推送 Token', group: 'wechat', type: 'string', value: '', description: '回调验签 Token', secret: false, restart: false, readOnly: false, envVar: 'WX_MSG_TOKEN', configured: false },
  { key: 'wx_msg_aeskey', name: '消息推送 EncodingAESKey', group: 'wechat', type: 'string', value: '******', description: '安全模式解密密钥', secret: true, restart: false, readOnly: false, envVar: 'WX_MSG_AESKEY', configured: true },
  { key: 'wx_tmpl_audit', name: '审核结果通知模板 ID', group: 'wechat', type: 'string', value: '', description: '订阅消息模板', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'wx_tmpl_audit_fields', name: '审核结果通知模板字段', group: 'wechat', type: 'string', value: 'thing1,phrase2,thing3', description: '模板字段名', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wx_tmpl_admin_todo', name: '管理员待办提醒模板 ID', group: 'wechat', type: 'string', value: '', description: '订阅消息模板', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'wx_tmpl_admin_todo_fields', name: '管理员待办提醒模板字段', group: 'wechat', type: 'string', value: 'thing1,thing2,thing3', description: '模板字段名', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'wx_tmpl_lead_notify', name: '新线索提醒模板 ID', group: 'wechat', type: 'string', value: '', description: '订阅消息模板', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'wx_tmpl_lead_notify_fields', name: '新线索提醒模板字段', group: 'wechat', type: 'string', value: 'thing1,thing2,thing3', description: '模板字段名', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'lead_sla_days', name: '线索 SLA 天数', group: 'leads', type: 'int', value: '3', description: '线索超时未联系天数', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'weekly_report_enabled', name: '每周经营周报', group: 'leads', type: 'bool', value: 'true', description: '每周经营周报开关', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'weekly_report_weekday', name: '周报发送星期', group: 'leads', type: 'int', value: '1', description: '1=周一 … 7=周日', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'weekly_report_hour', name: '周报发送时间（时）', group: 'leads', type: 'int', value: '9', description: '0~23 整点', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'poster_remind_enabled', name: '每日换一张提醒', group: 'feature', type: 'bool', value: 'true', description: '员工当天未保存海报时在我的页显示「今日新」', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'refresh_token_ttl_days', name: '免登录保持时长', group: 'auth', type: 'int', value: '30', description: '刷新凭证有效期', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'refresh_rate_limit_per_min', name: '凭证刷新频率限制', group: 'auth', type: 'int', value: '60', description: '刷新限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'upload_rate_limit_per_min', name: '匿名上传频率限制', group: 'auth', type: 'int', value: '20', description: '匿名上传限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'apply_open_rate_limit_per_min', name: '开通申请提交频率限制', group: 'auth', type: 'int', value: '10', description: '开通申请限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'company_register_rate_limit_per_min', name: '企业注册提交频率限制', group: 'auth', type: 'int', value: '5', description: '企业注册限流', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'audit_retention_days', name: '审计日志保留天数', group: 'stats', type: 'int', value: '0', description: '审计日志保留天数，0=不清理', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'content_sec_enabled', name: '内容安全检测', group: 'feature', type: 'bool', value: 'true', description: 'UGC 送检总闸', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'video_tencent_enabled', name: '腾讯视频档', group: 'feature', type: 'bool', value: '', description: '腾讯视频插件开关', secret: false, restart: false, readOnly: false, envVar: 'MP_TENCENT_VIDEO', configured: false },
  { key: 'storage_quota_mb', name: '企业存储配额', group: 'storage', type: 'int', value: '0', description: '单企业存储上限，0=不限', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'license_edition', name: '平台授权版本', group: 'license', type: 'string', value: 'platform', description: '平台授权标识', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'license_seats', name: '平台授权席位', group: 'license', type: 'int', value: '0', description: '平台授权席位，0=不限', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'license_features', name: '平台授权功能', group: 'license', type: 'string', value: '', description: '平台授权功能标识', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'license_expires_at', name: '平台授权到期时间', group: 'license', type: 'string', value: '', description: '平台授权到期（RFC3339）', secret: false, restart: false, readOnly: false, envVar: '', configured: false },
  { key: 'license_trial_enabled', name: '新租户自动试用', group: 'license', type: 'bool', value: 'true', description: '新企业默认给试用', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'license_trial_days', name: '试用天数', group: 'license', type: 'int', value: '14', description: '试用天数', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
  { key: 'license_trial_seats', name: '试用员工席位', group: 'license', type: 'int', value: '5', description: '试用席位数', secret: false, restart: false, readOnly: false, envVar: '', configured: true },
]

// 轻量 stub：仅渲染插槽 / 捕获 props，避免引入完整 Element Plus（jsdom 下过重易 OOM）。
const ElCard = defineComponent({
  name: 'ElCard',
  template: `<div class="el-card"><div class="el-card__header"><slot name="header" /></div><slot /></div>`,
})
// 渲染 title 与关闭按钮：真实 el-alert 会消费这两个 prop，
// stub 不渲染的话「待重启提示条」这类靠 title 传达的信息就断言不到。
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: {
    type: String,
    title: String,
    description: String,
    // 必须是 Boolean：模板里写无值属性 `closable` 时，只有声明为 Boolean 才会
    // 得到 true，字符串类型会拿到空串、v-if 判假，关闭按钮就渲染不出来
    closable: Boolean,
    showIcon: Boolean,
  },
  emits: ['close'],
  template: `<div class="el-alert"><div class="el-alert__title">{{ title }}</div><slot /><button v-if="closable" class="el-alert__close" @click="$emit('close')">×</button></div>`,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['size', 'effect', 'type'],
  template: `<span class="el-tag"><slot /></span>`,
})
// 开关改三态下拉：未设置（空串=回退环境变量）/ 开 / 关
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'disabled', 'fallbackPlacements'],
  emits: ['update:modelValue', 'change'],
  template: `<select class="el-select" :disabled="disabled" :value="modelValue" @change="$emit('change', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option :value="value">{{ label }}</option>`,
})
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue', 'min', 'disabled', 'controlsPosition'],
  emits: ['update:modelValue', 'change'],
  template: `<input class="el-input-number" type="number" :disabled="disabled" :value="modelValue" @input="$emit('change', Number($event.target.value))" />`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  // size 必须声明：否则 size="small" 会作为属性落到 <input> 上（非法值 + 警告）
  props: ['modelValue', 'placeholder', 'type', 'showPassword', 'disabled', 'size'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :type="type || 'text'" :disabled="disabled" :placeholder="placeholder" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'disabled', 'text', 'size'],
  template: `<button class="el-button" :disabled="disabled"><slot /></button>`,
})
// 配置向导：对话框。stub 不传送门，直接内联渲染，便于在 wrapper 里断言。
// 步骤条是自绘 button chips（可点击回跳 + 待配置计数），不再用 el-steps。
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title', 'width', 'closeOnClickModal'],
  template: `<div class="el-dialog" v-if="modelValue"><div class="el-dialog__title">{{ title }}</div><slot /><div class="el-dialog__footer"><slot name="footer" /></div></div>`,
})
// tooltip 拍平：触发徽标 + 说明文本一起渲染，便于断言说明仍在 DOM
const ElTooltip = defineComponent({
  name: 'ElTooltip',
  props: ['content', 'placement'],
  template: `<span class="el-tooltip"><slot /><span class="el-tooltip__content">{{ content }}</span></span>`,
})
// 门户企业多选：本文件只关心它接入了设置页草稿链，控件自身行为由 PortalCompanyPicker.spec.ts 覆盖
const PortalCompanyPickerStub = defineComponent({
  name: 'PortalCompanyPicker',
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template: `<div class="portal-company-picker-stub" @click="$emit('update:modelValue', '101,102')">{{ modelValue }}</div>`,
})

const mountOpts = {
  global: {
    // v-loading 来自 PathPickerDialog 的列表加载态；这里不引完整 EP，给个空指令即可，
    // 否则每个用例都会刷一条「Failed to resolve directive: loading」。
    directives: { loading: {} },
    stubs: {
      'el-card': ElCard,
      'el-alert': ElAlert,
      'el-tag': ElTag,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-input-number': ElInputNumber,
      'el-input': ElInput,
      'el-button': ElButton,
      'el-dialog': ElDialog,
      'el-tooltip': ElTooltip,
      'PortalCompanyPicker': PortalCompanyPickerStub,
    },
  },
}

async function setup() {
  localStorage.clear()
  setActivePinia(createPinia())
  const w = mount(Settings, mountOpts)
  await vi.waitFor(() => expect(getSettings).toHaveBeenCalled())
  await nextTick()
  return { w, store: useSettingsStore() }
}

// 定位辅助：一律「先找 key 所在的行，再找行内控件」。
// 早先按控件类型全局索引断言打偏过（分组顺序一变就错位），按 key 定位对顺序不敏感。
function rowOf(w: any, key: string) {
  const r = w.findAll('.row').find((x: any) => x.text().includes(key))
  expect(r, `未找到配置项行: ${key}`).toBeTruthy()
  return r!
}
// 非抛出版本：断言某行「不在场」（被搜索过滤隐藏时用）
function rowExists(w: any, key: string) {
  return w.findAll('.row').some((x: any) => x.text().includes(key))
}
function textInputOf(w: any, key: string) {
  return rowOf(w, key).find('input.el-input')
}
function numberInputOf(w: any, key: string) {
  return rowOf(w, key).find('input.el-input-number')
}
function selectOf(w: any, key: string) {
  return rowOf(w, key).find('select.el-select')
}
function saveButton(w: any) {
  return w.findAll('button.el-button').find((b: any) => b.text().includes('保存'))!
}
// 向导对话框内的定位：主列表与向导共用 SettingRow，不限定作用域会一行两处打偏
function dialogOf(w: any) {
  const dlg = w.find('.el-dialog')
  expect(dlg.exists(), '配置向导对话框未打开').toBe(true)
  return dlg
}
function dialogRow(w: any, key: string) {
  const r = dialogOf(w)
    .findAll('.row')
    .find((x: any) => x.text().includes(key))
  expect(r, `向导中未找到配置项行: ${key}`).toBeTruthy()
  return r!
}
function dialogButton(w: any, text: string) {
  const b = dialogOf(w)
    .findAll('button.el-button')
    .find((x: any) => x.text() === text)
  expect(b, `向导中未找到按钮: ${text}`).toBeTruthy()
  return b!
}
// 非抛出版本：断言向导中某行「不在场」（被 depState 置灰隐藏时用）
function dialogRowExists(w: any, key: string) {
  return dialogOf(w)
    .findAll('.row')
    .some((x: any) => x.text().includes(key))
}
function wizardEntryButton(w: any) {
  return w.findAll('button.el-button').find((b: any) => b.text().includes('配置向导'))!
}

describe('Settings 系统设置', () => {
  beforeEach(() => {
    vi.mocked(getSettings).mockReset()
    // 必须返回深拷贝：save() 的乐观推进会就地改 item.configured，
    // 直接返回共享 fixture 会把改动泄漏到后续测试（清空敏感项的测试就中过招）。
    vi.mocked(getSettings).mockImplementation(async () => ({ code: 0, data: items.map((it) => ({ ...it })) }) as any)
    vi.mocked(updateSettings).mockClear()
    vi.mocked(updateSettings).mockImplementation(async () => ({ code: 0, data: { restartKeys: [] } }))
    vi.mocked(ElMessage.success).mockClear()
    vi.mocked(ElMessage.warning).mockClear()
    // 破坏性确认默认「同意」：只有专门测取消行为的用例才改写为拒绝
    vi.mocked(ElMessageBox.confirm).mockReset()
    vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as any)
    // localStorage 每个用例清空：就绪清单展开态与向导「已看过」都是持久化状态，
    // 不清会在用例间互相污染（前一个用例点开过，后一个用例的默认值就变了）
    try {
      localStorage.clear()
    } catch {
      // jsdom 一定能读写；真出异常时至少不影响其它断言
    }
  })

  it('立即刷新缓存：按钮调用独立接口，不混进通用设置保存', async () => {
    const { w } = await setup()
    vi.mocked(refreshPublicCache).mockClear()
    const btn = w.findAll('button.el-button').find((b: any) => b.text().includes('立即刷新缓存'))
    expect(btn, '找不到「立即刷新缓存」按钮').toBeTruthy()
    await btn!.trigger('click')
    await nextTick()
    expect(refreshPublicCache).toHaveBeenCalledTimes(1)
    expect(updateSettings).not.toHaveBeenCalled()
    expect(ElMessage.success).toHaveBeenCalled()
  })

  it('公开接口缓存版本是内部项，不作为可手填的输入框暴露', async () => {
    const { w } = await setup()
    expect(rowExists(w, 'public_cache_version')).toBe(false)
    // 但 TTL 是管理员要调的，必须可见可改
    expect(rowExists(w, 'public_cache_ttl_seconds')).toBe(true)
  })

  it('按分组渲染全部配置项与说明（含存储与只读分组）', async () => {
    const { w } = await setup()
    const text = w.text()
    ;['通用', '小程序', '微信', '后台上传小程序代码', '登录与令牌', '安全与基础设施', '功能开关'].forEach(
      (g) => expect(text).toContain(g),
    )
    expect(text).toContain('brand_name')
    expect(text).toContain('品牌名')
    expect(text).toContain('wxacode_ttl_hours')
    expect(text).toContain('小程序码 TTL')
    // 后台上传小程序代码组：四项均渲染（环境与密钥是两条不同配置路径，必须都能看到）
    expect(text).toContain('mp_node_bin')
    expect(text).toContain('Node 可执行文件')
    expect(text).toContain('mp_source_dir')
    expect(text).toContain('MP_SOURCE_DIR')
    // 需重启 / 只读 / 敏感 标记都渲染出来
    expect(rowOf(w, 'db_dsn').text()).toContain('需重启')
    expect(rowOf(w, 'db_dsn').text()).toContain('只读')
    expect(rowOf(w, 'jwt_key').text()).toContain('敏感')
    // 环境变量名提示（只读项只告诉改法）
    expect(rowOf(w, 'db_dsn').text()).toContain('DB_DSN')
  })

  it('平台门户分区把范围、可见企业、介绍文案三项放在一起，可见企业用企业选择器而非手填 ID', async () => {
    const { w } = await setup()
    // 用户反馈过「在系统设置里找不到门户配置」：门户三项必须同处一个显眼分区。
    // 曾因新增 portal_company_scope 时漏登记分区键，它掉到分区外平铺区——
    // 用 DOM 顺序断言把「三项都在同一分区内」钉死，而不是只查分区标题存在。
    const card = w.findAll('.group-card').find((c: any) => c.find('.group-title').text() === '小程序')!
    const children = Array.from(card.element.children) as HTMLElement[]
    const subIdx = children.findIndex((el) => el.classList.contains('group-sub') && el.textContent!.includes('平台门户'))
    expect(subIdx, '找不到「平台门户」分区标题').toBeGreaterThanOrEqual(0)
    const nextSub = children.findIndex((el, i) => i > subIdx && el.classList.contains('group-sub'))
    const end = nextSub < 0 ? children.length : nextSub
    const keysInSection = children
      .slice(subIdx + 1, end)
      .filter((el) => el.classList.contains('row'))
      .map((el) => el.getAttribute('data-key'))
    expect(keysInSection).toEqual(['portal_company_scope', 'portal_company_ids', 'portal_intro_desc'])
    expect(rowOf(w, 'portal_company_ids').find('.portal-company-picker-stub').exists()).toBe(true)
    expect(rowOf(w, 'portal_company_ids').find('input.el-input').exists()).toBe(false)
    expect(rowOf(w, 'portal_intro_desc').find('input.el-input').exists()).toBe(true)

    // 控件改动走草稿 → 保存载荷仍是后端认的逗号串
    await rowOf(w, 'portal_company_ids').find('.portal-company-picker-stub').trigger('click')
    await nextTick()
    await saveButton(w).trigger('click')
    await nextTick()
    expect(updateSettings).toHaveBeenCalledWith({ portal_company_ids: '101,102' })
  })

  it('门户企业范围切到 all / platform 时收起白名单选择器，切回 custom 再显示', async () => {
    const { w } = await setup()
    const scope = selectOf(w, 'portal_company_scope')
    expect(scope.exists(), '门户企业范围应是枚举下拉，不是手填文本框').toBe(true)
    expect(scope.findAll('option').map((o: any) => o.attributes('value'))).toEqual(['', 'all', 'platform', 'custom'])
    // 默认 custom：白名单选择器在场
    expect(rowExists(w, 'portal_company_ids')).toBe(true)

    await scope.setValue('all')
    await nextTick()
    expect(rowExists(w, 'portal_company_ids'), 'all 模式下不该再让运营勾白名单').toBe(false)
    // 范围改动本身要能保存，且保存的是新值（切回 custom 后与初始相同就不 dirty 了）
    await saveButton(w).trigger('click')
    await nextTick()
    expect(updateSettings).toHaveBeenCalledWith({ portal_company_scope: 'all' })

    await scope.setValue('platform')
    await nextTick()
    expect(rowExists(w, 'portal_company_ids'), 'platform 模式下不该再让运营勾白名单').toBe(false)

    await scope.setValue('custom')
    await nextTick()
    expect(rowExists(w, 'portal_company_ids')).toBe(true)
  })

  it('数据统计组渲染 stat_retention_days 为整数输入框（默认 0 = 永不清理）', async () => {
    const { w } = await setup()
    // 新增的「数据统计」分组与其导语都应出现
    expect(w.text()).toContain('数据统计')
    expect(w.text()).toContain('审计与埋点数据的保留与自动清理')
    // 该项为 int 类型，应渲染成 el-input-number，而非文本框
    const num = numberInputOf(w, 'stat_retention_days')
    expect(num.exists()).toBe(true)
    expect((num.element as HTMLInputElement).value).toBe('0')
    // 不渲染「需重启」标记（即时生效的配置项）
    expect(rowOf(w, 'stat_retention_days').text()).not.toContain('需重启')
  })

  it('无修改时保存按钮禁用，不提交（含敏感项的掩码不被回传）', async () => {
    const { w } = await setup()
    expect(saveButton(w).attributes('disabled')).toBeDefined()
    await saveButton(w).trigger('click')
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('敏感项输入框留空：已配置的显示占位提示，不把掩码当值提交', async () => {
    const { w } = await setup()
    // AppID 未填时 AppSecret 按联动不占版面——按真实配置顺序先填 AppID
    await textInputOf(w, 'wx_appid').setValue('wx123')
    await nextTick()
    const input = textInputOf(w, 'wx_appsecret')
    // 后端只给掩码，界面输入框必须是空的（否则一保存就把 '******' 写进库）
    expect((input.element as HTMLInputElement).value).toBe('')
    expect(input.attributes('placeholder')).toContain('已配置')
    expect(input.attributes('type')).toBe('password')

    // 只改别的项，敏感项不应出现在载荷里
    await textInputOf(w, 'brand_name').setValue('朗汇机电')
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ wx_appid: 'wx123', brand_name: '朗汇机电' })
  })

  it('敏感项填新值才会提交；点「清除」则提交空串回退环境变量', async () => {
    const { w } = await setup()
    await textInputOf(w, 'wx_appid').setValue('wx123')
    await nextTick()
    await textInputOf(w, 'wx_appsecret').setValue('new-secret')
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ wx_appid: 'wx123', wx_appsecret: 'new-secret' })

    vi.mocked(updateSettings).mockClear()
    const clearBtn = rowOf(w, 'db_dsn').findAll('button.el-button')
    // db_dsn 是只读项，没有「清除」按钮；storage_secret_key 未配置，也没有；用 wx_appsecret 验证
    expect(clearBtn).toHaveLength(0)
    const secretClear = rowOf(w, 'wx_appsecret').findAll('button.el-button')
    expect(secretClear).toHaveLength(1)
    await secretClear[0].trigger('click')
    await nextTick()
    expect(saveButton(w).attributes('disabled')).toBeUndefined()
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    // 首次保存成功后 AppID 已推进为原值，二次保存只带清空项
    expect(updateSettings).toHaveBeenCalledWith({ wx_appsecret: '' })
  })

  it('只读项渲染为禁用控件，即使被改也不进提交载荷', async () => {
    const { w } = await setup()
    expect(textInputOf(w, 'db_dsn').attributes('disabled')).toBeDefined()
    expect(textInputOf(w, 'cookie_domain').attributes('disabled')).toBeDefined()
    expect(selectOf(w, 'cookie_secure').attributes('disabled')).toBeDefined()
    // 只读项仍展示当前值（敏感项展示掩码而非真实值）
    expect((textInputOf(w, 'db_dsn').element as HTMLInputElement).value).toBe('******')
    expect(selectOf(w, 'cookie_secure').element.value).toBe('false')

    // 绕过禁用直接触发 change，也不应产生变更
    await selectOf(w, 'cookie_secure').setValue('true')
    await nextTick()
    expect(saveButton(w).attributes('disabled')).toBeDefined()
  })

  it('开关三态：未设置 → 开，以 true/false 字符串提交', async () => {
    const { w } = await setup()
    const sel = selectOf(w, 'metrics_enabled')
    expect(sel.element.value).toBe('') // 未设置（跟随环境变量）
    await sel.setValue('true')
    await nextTick()
    expect(saveButton(w).attributes('disabled')).toBeUndefined()

    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ metrics_enabled: 'true' })
  })

  it('没有需重启项时不显示待重启提示', async () => {
    const { w } = await setup()
    // 必须改成与当前值不同的内容，否则 dirty=false、保存按钮是禁用的
    await textInputOf(w, 'brand_name').setValue('朗汇机电')
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(w.find('.restart-alert').exists()).toBe(false)
  })

  it('改品牌名保存后即时同步侧边栏品牌（store）', async () => {
    const { w, store } = await setup()
    await textInputOf(w, 'brand_name').setValue('朗汇机电')
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ brand_name: '朗汇机电' })
    expect(store.brandName).toBe('朗汇机电')
  })

  it('重置：把改动改回服务端原值，不再有变更', async () => {
    const { w } = await setup()
    const input = textInputOf(w, 'brand_name')
    await input.setValue('临时品牌')
    await nextTick()
    expect(saveButton(w).attributes('disabled')).toBeUndefined()

    const resetBtn = w.findAll('button.el-button').find((b: any) => b.text().includes('重置'))!
    await resetBtn.trigger('click')
    await nextTick()
    expect((input.element as HTMLInputElement).value).toBe('微传名片')
    expect(saveButton(w).attributes('disabled')).toBeDefined()
  })

  // 只写「只读」不够：运营会以为功能没生效。必须同时说清「现在配了没」和「去哪改」。
  it('只读项标明当前是否已配置，并给出部署环境的改法', async () => {
    const { w } = await setup()
    expect(rowOf(w, 'db_dsn').text()).toContain('已配置')
    // cookie_domain 未配置 = 进程在用内置缺省值，属上线前要修的项
    expect(rowOf(w, 'cookie_domain').text()).toContain('未配置')
    expect(rowOf(w, 'cookie_domain').text()).toContain('COOKIE_DOMAIN')
    // 改法要指向部署环境，而不是让人在本页白找
    expect(rowOf(w, 'db_dsn').text()).toContain('部署环境')
    expect(rowOf(w, 'db_dsn').text()).toContain('重启')
  })

  it('配置项以中文名为主标签，key 降级为灰字仍可对照', async () => {
    const { w } = await setup()
    const row = rowOf(w, 'brand_name')
    expect(row.find('.label-text').text()).toBe('品牌名称')
    expect(row.find('.label-key').text()).toBe('brand_name')
    // 只读的中文名同样渲染（数据库连接串）
    expect(rowOf(w, 'db_dsn').find('.label-text').text()).toBe('数据库连接串')
  })

  it('旧部署响应缺 name：标签回落显示 key，不留空白', async () => {
    vi.mocked(getSettings).mockImplementationOnce(async () => ({
      code: 0,
      data: items.map((it) => ({ ...it, name: undefined })),
    }) as any)
    const { w } = await setup()
    expect(rowOf(w, 'brand_name').find('.label-text').text()).toBe('brand_name')
    expect(rowOf(w, 'brand_name').find('.label-key').exists()).toBe(false)
  })

  it('访客线索组按分区展示：线索 SLA 与每周经营周报三项一组', async () => {
    const { w } = await setup()
    // 两个分区小标题都在
    const subs = w.findAll('.group-sub').map((el: any) => el.text())
    expect(subs).toContain('线索超时未联系（SLA）')
    expect(subs).toContain('每周经营周报')
    // 周报三项都在同一分区里：总开关 / 星期 / 时间
    expect(rowOf(w, 'weekly_report_enabled').exists()).toBe(true)
    expect(rowOf(w, 'weekly_report_weekday').exists()).toBe(true)
    expect(rowOf(w, 'weekly_report_hour').exists()).toBe(true)
  })

  it('每个分组展示导语：一句话说清管什么、什么时候动', async () => {
    const { w } = await setup()
    expect(w.text()).toContain('产品的基础展示信息') // general
    expect(w.text()).toContain('存储相关配置都在「存储与分发」') // 指路已改到新模块
    expect(w.text()).toContain('首次部署必配') // miniprogram
    // 10 个分组各一条导语（通用 / 小程序 / 微信 / 访客线索 / 后台上传代码 / 令牌 / 只读 / 开关 / 数据统计 / 授权）
    expect(w.findAll('.group-blurb')).toHaveLength(10)
    expect(w.text()).toContain('线索 SLA 超时天数') // leads
  })

  it('上线就绪清单默认收起为摘要条：点「查看详情」才展开，并记住选择', async () => {
    const { w } = await setup()
    // 常驻摘要条：一眼给出「还差几项」及其归属（本页可配 / 环境变量）
    expect(w.find('.ready-bar').exists()).toBe(true)
    // 迁移 0059 后存储连接信息不在 sys_setting，就绪清单从 7 项收敛到 6 项
    expect(w.text()).toContain('3 / 6 项就绪')
    expect(w.text()).toContain('还有 3 项待处理')
    // 清单本身默认不展开：本页主任务是改配置，不能被清单推到屏幕外
    expect(w.find('.ready-card').exists()).toBe(false)
    await w.find('.ready-bar-toggle').trigger('click')
    await nextTick()
    expect(w.find('.ready-card').exists()).toBe(true)
    expect(w.find('.ready-bar-toggle').text()).toBe('收起')
    await w.find('.ready-bar-toggle').trigger('click')
    await nextTick()
    expect(w.find('.ready-card').exists()).toBe(false)
  })

  it('全新部署（0 项就绪）时清单默认展开：这时它就是首配的导航图', async () => {
    vi.mocked(getSettings).mockImplementationOnce(async () => ({
      code: 0,
      data: items.map((it) => ({ ...it, value: '', configured: false })),
    }) as any)
    const { w } = await setup()
    // 0 就绪会自动拉起向导（stub 不传送门，页面本体仍在同一棵树上，可直接断言）
    expect(w.find('.el-dialog').exists()).toBe(true)
    expect(w.text()).toContain('0 / 6 项就绪')
    expect(w.find('.ready-card').exists()).toBe(true)
  })

  it('上线就绪面板：按「本页可配置 / 环境变量 / 配置文件」分组；只读项给可复制写法而非死路入口', async () => {
    const { w } = await setup()
    // 夹具已配置 jwt_key / pii_enc_key / db_dsn → 3/6；
    // cookie_secure=false、wx_appid 未配、miniprogram_base_url 未配；
    // 存储连接信息已进档案，不再出现在这份清单里
    expect(w.text()).toContain('上线就绪检查')
    expect(w.text()).toContain('3 / 6 项就绪')
    // 清单默认收起：点「查看详情」展开后再断言明细
    if (!w.find('.ready-card').exists()) {
      await w.find('.ready-bar-toggle').trigger('click')
      await nextTick()
    }
    const readyRows = w.findAll('.ready-row')
    expect(readyRows).toHaveLength(6)

    // 分两组呈现：本页可配 3 项（1 就绪） / 部署环境变量 4 项（3 就绪）
    expect(w.findAll('.ready-section-title')).toHaveLength(2)
    expect(w.text()).toContain('本页可配置')
    expect(w.text()).toContain('环境变量 / 配置文件')

    // 已就绪项：显示「已就绪」且无按钮
    const jwtRow = readyRows.find((r: any) => r.text().includes('登录签名密钥'))!
    expect(jwtRow.text()).toContain('已就绪')
    expect(jwtRow.findAll('button.el-button')).toHaveLength(0)

    // PII 密钥也是只读就绪项：与 jwt_key 同组呈现（界面改不了，只在部署环境配）
    const piiRow = readyRows.find((r: any) => r.text().includes('个人信息加密密钥'))!
    expect(piiRow).toBeTruthy()
    expect(piiRow.text()).toContain('已就绪')

    // 未就绪的可配置项：「去配置」按钮 + 原因提示；点击走 jumpTo（jsdom 无 scrollIntoView，不应抛错）
    const wxRow = readyRows.find((r: any) => r.text().includes('微信 AppID'))!
    expect(wxRow.text()).toContain('小程序码与微信登录依赖')
    const goBtn = wxRow.findAll('button.el-button')
    expect(goBtn).toHaveLength(1)
    expect(goBtn[0].text()).toBe('去配置')
    await goBtn[0].trigger('click')

    // 未就绪的只读项：不再给「查看」（跳过去只是一行改不了的灰行，等于死路），
    // 改为直接给出可复制的环境变量示例 + 重启提示
    const cookieRow = readyRows.find((r: any) => r.text().includes('登录 Cookie 强制 HTTPS'))!
    expect(cookieRow.text()).toContain('COOKIE_SECURE=true')
    // 改法要同时给出环境变量与配置文件两条路（多数部署是安装向导装的，值落在
    // data/runtime.env 而非环境变量），只提环境变量会让人找不到地方改
    expect(cookieRow.text()).toContain('设为环境变量，或写进配置文件 data/runtime.env，重启后生效')
    const cookieBtns = cookieRow.findAll('button.el-button')
    expect(cookieBtns).toHaveLength(1)
    expect(cookieBtns[0].text()).toBe('复制')
  })

  it('cookie_secure 置为 true 后该项就绪（生产 HTTPS 标准）', async () => {
    vi.mocked(getSettings).mockImplementationOnce(async () => ({
      code: 0,
      data: items.map((it) => (it.key === 'cookie_secure' ? { ...it, value: 'true' } : it)),
    }) as any)
    const { w } = await setup()
    expect(w.text()).toContain('4 / 6 项就绪')
  })

  it('PII 加密密钥未配置时进「环境变量」组：给可复制写法 + 点明形同明文的后果', async () => {
    vi.mocked(getSettings).mockImplementationOnce(async () => ({
      code: 0,
      data: items.map((it) => (it.key === 'pii_enc_key' ? { ...it, value: '', configured: false } : it)),
    }) as any)
    const { w } = await setup()
    if (!w.find('.ready-card').exists()) {
      await w.find('.ready-bar-toggle').trigger('click')
      await nextTick()
    }
    const piiRow = w
      .findAll('.ready-row')
      .find((r: any) => r.text().includes('个人信息加密密钥'))!
    expect(piiRow, '未配置的 PII 密钥应出现在就绪清单').toBeTruthy()
    // 后果要说透：不配不是「功能缺失」而是「敏感信息裸奔」——这条提示是清单存在的意义
    expect(piiRow.text()).toContain('形同明文')
    // 与 cookie_secure 同一改法呈现：可复制的环境变量示例，而不是改不了的死路入口
    expect(piiRow.text()).toContain('PII_ENC_KEY=<openssl rand -base64 32 的输出>')
    expect(piiRow.text()).toContain('设为环境变量，或写进配置文件 data/runtime.env，重启后生效')
    const btns = piiRow.findAll('button.el-button')
    expect(btns).toHaveLength(1)
    expect(btns[0].text()).toBe('复制')
  })

  // ---- P1：依赖联动（非搜索态按分支过滤） + 分组顺序 ----
  it('分组按依赖链排序：小程序与微信相邻，存储已搬走', async () => {
    const { w } = await setup()
    // 存储 / 上传两组已搬到存储与分发模块；这里只校验剩余组的顺序
    const order = w.findAll('.group-card').map((c: any) => c.find('.group-title').text())
    expect(order).toEqual([
      '通用',
      '小程序',
      '微信',
      '访客线索',
      '后台上传小程序代码',
      '登录与令牌',
      '安全与基础设施（只读）',
      '功能开关',
      '数据统计',
      '授权与试用',
    ])
  })

  it('组内分区：微信两分区，无分区组平铺', async () => {
    const { w } = await setup()
    const subs = (title: string) =>
      w
        .findAll('.group-card')
        .find((c: any) => c.find('.group-title').text() === title)!
        .findAll('.group-sub')
        .map((s: any) => s.text())
    // 微信组：凭据 / 小程序码 / 消息推送 / 订阅消息。后两区此前因夹具缺项从未被测到。
    expect(subs('微信')).toEqual(['小程序凭据', '小程序码', '消息推送（图片内容安全）', '订阅消息（审核结果通知）', '订阅消息（管理员待办提醒）', '订阅消息（新线索提醒）'])
    // 小程序组现在按「接入 / 平台门户 / 自助注册 / 缓存」分堆——
    // 门户两项此前混在十几个小程序项里，用户反馈过「在系统设置里找不到」
    expect(subs('小程序')).toEqual(['接入与缺省租户', '平台门户（平台版小程序首页）', '企业自助注册', '公开接口缓存'])
    // 无分区元数据的组（通用 / 令牌 / 只读 / 开关）不画小标题
    expect(subs('通用')).toEqual([])
  })

  it('配置向导：默认落在第一个未完成步骤，条件显隐与主列表一致', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 品牌名已配置 → 跳过；存储步有未配置项（upload_dir / mirror_dir）→ 落在第 2 步
    expect(dialogOf(w).text()).toContain('第 2 步 / 共 7 步')
    expect(dialogOf(w).text()).toContain('存储部署目录')
    // 迁移 0059 后这一步只管部署目录，驱动 / 桶 / 凭据已移进档案模块
    expect(dialogOf(w).text()).toContain('upload_dir')
    expect(dialogOf(w).text()).toContain('mirror_dir')
    expect(dialogOf(w).text()).not.toContain('storage_endpoint')
    expect(dialogOf(w).text()).toContain('存储与分发 → 文件存储')
  })

  it('向导「稍后再说」：恢复打开前的草稿，不产生任何提交', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    await dialogRow(w, 'upload_dir').find('input.el-input').setValue('/data/uploads')
    await nextTick()
    // 草稿已脏（主列表保存按钮可用）
    expect(saveButton(w).attributes('disabled')).toBeUndefined()

    await dialogButton(w, '稍后再说').trigger('click')
    await nextTick()
    // 对话框关闭、草稿复原、不提交
    expect(w.find('.el-dialog').exists()).toBe(false)
    expect(saveButton(w).attributes('disabled')).toBeDefined()
    expect(updateSettings).not.toHaveBeenCalled()
  })

  // ---- P1：存储连接信息指路 ----
  it('向导指路条只在第 1 步出现，讲清连接信息去档案模块配置', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 默认落在第 2 步（存储目录）：指路条不出现——已经看着存储项了
    expect(dialogOf(w).find('.wizard-preset').exists()).toBe(false)

    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('品牌与身份'))!
      .trigger('click')
    await nextTick()
    const hint = dialogOf(w).find('.wizard-preset')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('存储与分发 → 文件存储')
    expect(hint.text()).toContain('自检')
    // 连接信息不在向导里，不能再出现「演示 / 生产一键填驱动」的假入口
    expect(hint.findAllComponents({ name: 'ElButton' })).toHaveLength(0)
  })

  // ---- P2：向导内联格式校验 ----
  it('存储步不再有地址校验项：连接信息已进档案，向导不再制造假警报', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    expect(dialogRowExists(w, 'upload_base_url')).toBe(false)
    expect(dialogRowExists(w, 'storage_endpoint')).toBe(false)
    // 目录项没有默认值，点下一步正常放行（不会被已移走的字段拦住）
    await dialogButton(w, '下一步').trigger('click')
    await nextTick()
    expect(dialogOf(w).text()).toContain('第 3 步 / 共 7 步')
  })

  it('向导内联校验：小程序基址只收 https；「完成」前全步骤兜底', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 去小程序步，填 http:// 地址：后端只校验前缀能过，但小程序连不上，这里更严一档
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('小程序接入'))!
      .trigger('click')
    await nextTick()
    await dialogRow(w, 'miniprogram_base_url').find('input.el-input').setValue('http://mp.example.com')
    await nextTick()
    expect(dialogRow(w, 'miniprogram_base_url').text()).toContain('只支持 https')

    // 步骤条允许自由跳转：直接跳到安全确认步，再点「保存并完成」
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('安全确认'))!
      .trigger('click')
    await nextTick()
    await dialogButton(w, '保存并完成').trigger('click')
    await nextTick()
    // 被全步骤校验兜住：跳回出错步骤、不提交、对话框不关
    expect(dialogOf(w).text()).toContain('第 5 步 / 共 7 步')
    expect(updateSettings).not.toHaveBeenCalled()
    expect(w.find('.el-dialog').exists()).toBe(true)

    // 改成 https：校验放过，正常提交
    await dialogRow(w, 'miniprogram_base_url').find('input.el-input').setValue('https://mp.example.com')
    await nextTick()
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('安全确认'))!
      .trigger('click')
    await nextTick()
    await dialogButton(w, '保存并完成').trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ miniprogram_base_url: 'https://mp.example.com' })
  })

  // ---- P1：草稿暂存（刷新不丢） ----
  it('草稿暂存：刷新后恢复上次未保存的改动，可继续编辑', async () => {
    // 模拟「上次改到一半刷新了页面」：localStorage 里留着未保存草稿。
    // setup() 会先 clear，所以这里在挂载前重新种入
    localStorage.setItem(
      'settings_wizard_draft',
      JSON.stringify({ v: 1, draft: { brand_name: '改到一半的品牌' }, cleared: {} }),
    )
    setActivePinia(createPinia())
    const w = mount(Settings, mountOpts)
    await vi.waitFor(() => expect(getSettings).toHaveBeenCalled())
    await nextTick()
    // 草稿值回到输入框（而不是服务端原值），保存按钮可用
    expect((textInputOf(w, 'brand_name').element as HTMLInputElement).value).toBe('改到一半的品牌')
    expect(saveButton(w).attributes('disabled')).toBeUndefined()
    // 明确告知恢复了几项，避免「没改过却显示有变更」的困惑
    expect(
      vi.mocked(ElMessage.info).mock.calls.some((c: any[]) => String(c[0]).includes('已恢复上次未保存的 1 项改动')),
    ).toBe(true)
    // 暂存里没有的 key 不受影响
    expect((textInputOf(w, 'miniprogram_base_url').element as HTMLInputElement).value).toBe('')
  })

  it('草稿暂存：改动即写入；保存成功后清除，不恢复出已保存过的旧改动', async () => {
    const { w } = await setup()
    await textInputOf(w, 'brand_name').setValue('暂存测试')
    await nextTick()
    const raw = JSON.parse(localStorage.getItem('settings_wizard_draft')!)
    expect(raw.draft.brand_name).toBe('暂存测试')

    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    // 保存成功 = 草稿已落地，暂存必须清除（含 watch 在微任务里的兜底清除）
    await vi.waitFor(() => expect(localStorage.getItem('settings_wizard_draft')).toBeNull())
  })

  it('向导无改动时「完成」直接关闭，不发起空保存', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 从第 2 步一路点到安全确认（共 7 步）
    for (let i = 0; i < 5; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    expect(dialogOf(w).text()).toContain('第 7 步 / 共 7 步')
    expect(dialogOf(w).text()).toContain('安全确认')
    const finish = dialogButton(w, '完成')
    expect(finish.exists()).toBe(true)
    await finish.trigger('click')
    await nextTick()
    expect(w.find('.el-dialog').exists()).toBe(false)
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('向导有改动时「保存并完成」：提交变更、成功后关闭，且就绪统计即时推进', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    await dialogRow(w, 'upload_dir').find('input.el-input').setValue('/data/uploads')
    await nextTick()
    for (let i = 0; i < 5; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    // 最后一步点名「本次改动中需重启的项」（upload_dir 是 Restart 项）
    expect(dialogOf(w).text()).toContain('需重启服务后生效')
    const finish = dialogButton(w, '保存并完成')
    await finish.trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ upload_dir: '/data/uploads' })
    // 保存成功 → 对话框关闭；upload_dir 不属于上线就绪检查的 key，
    // 就绪数保持 4/7（不伪造进度），但该行「待配置」标记应随之消失
    expect(w.find('.el-dialog').exists()).toBe(false)
    expect(w.text()).toContain('3 / 6 项就绪')
  })

  it('全新部署（一项都没就绪）进入页面自动拉起配置向导', async () => {
    vi.mocked(getSettings).mockImplementationOnce(async () => ({
      code: 0,
      data: items.map((it) => ({ ...it, value: '', configured: false })),
    }) as any)
    const { w } = await setup()
    await vi.waitFor(() => expect(w.find('.el-dialog').exists()).toBe(true))
    // 品牌名也未配置 → 落在第 1 步
    expect(dialogOf(w).text()).toContain('第 1 步 / 共 7 步')
    expect(dialogOf(w).text()).toContain('品牌与身份')
  })

  // ---- P0：向导易用性优化 ----
  it('步骤条可点击回跳：从第 2 步点回第 1 步', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    const chip = dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('品牌与身份'))
    expect(chip, '未找到品牌步骤 chip').toBeTruthy()
    await chip!.trigger('click')
    await nextTick()
    expect(dialogOf(w).text()).toContain('第 1 步 / 共 7 步')
  })

  it('步骤条带每步待配置数：存储目录步亮 2', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    const chip = dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('存储目录'))
    // 夹具里平台档案指针已配置，本地上传目录 / 镜像目录未配 → 2 项待处理
    expect(chip!.find('.wizard-stepchip-count').text()).toBe('2')
    expect(dialogOf(w).text()).toContain('本步 2 项待配置')
  })

  it('步内小组标题：项多的步骤按主题分堆，与主列表分区同结构', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 默认落在存储目录步：指向与部署目录 / 备份存储两组
    expect(dialogOf(w).findAll('.wizard-group-title').map((t: any) => t.text())).toEqual([
      '指向与部署目录',
      '备份存储（可选）',
    ])
    expect(dialogRow(w, 'platform_storage_profile_id').exists()).toBe(true)
    expect(dialogRow(w, 'upload_dir').exists()).toBe(true)
    expect(dialogRow(w, 'mirror_dir').exists()).toBe(true)
    expect(dialogRowExists(w, 'storage_endpoint')).toBe(false)

    // 上传限制步：大小与类型 / 临时链接有效期（与主列表上传组一致）
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('上传限制'))!
      .trigger('click')
    await nextTick()
    expect(dialogOf(w).findAll('.wizard-group-title').map((t: any) => t.text())).toEqual([
      '大小与类型',
      '临时链接有效期',
    ])
    expect(dialogRow(w, 'upload_max_mb').exists()).toBe(true)
    expect(dialogRow(w, 'upload_allow_ext').exists()).toBe(true)
    // 预签名时效补齐进向导（原缺口：14 项不在任何步骤）
    expect(dialogRow(w, 'presign_put_ttl_minutes').exists()).toBe(true)
    expect(dialogRow(w, 'sign_get_ttl_minutes').exists()).toBe(true)

    // 小程序步：接入地址与缺省租户
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('小程序接入'))!
      .trigger('click')
    await nextTick()
    expect(dialogOf(w).findAll('.wizard-group-title').map((t: any) => t.text())).toEqual([
      '接入与缺省租户',
    ])
    expect(dialogRow(w, 'default_company_id').exists()).toBe(true)

    // 微信步：小程序凭据 / 小程序码缓存（原只有两项，缓存时效补齐）
    // chip 上用短名「微信配置」——全名「微信与小程序码」在等宽格子里会折行（见文件末尾的步骤条用例）
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('微信配置'))!
      .trigger('click')
    await nextTick()
    expect(dialogOf(w).findAll('.wizard-group-title').map((t: any) => t.text())).toEqual([
      '小程序凭据',
      '小程序码',
      '消息推送（图片内容安全）',
      '订阅消息（审核结果通知）',
      '订阅消息（管理员待办提醒）',
      '订阅消息（新线索提醒）',
    ])
    expect(dialogRow(w, 'wxacode_ttl_hours').exists()).toBe(true)
    expect(dialogRow(w, 'wxacode_sign_ttl_minutes').exists()).toBe(true)
    expect(dialogRow(w, 'wxacode_rate_limit_per_min').exists()).toBe(true)
    // AppID 未填：AppSecret 置灰不出现（填了 AppID 才需要配 Secret）
    expect(dialogRowExists(w, 'wx_appsecret')).toBe(false)

    // 无 groups 元数据的步骤（品牌）保持平铺，不画小标题
    await dialogOf(w)
      .findAll('.wizard-stepchip')
      .find((c: any) => c.text().includes('品牌与身份'))!
      .trigger('click')
    await nextTick()
    expect(dialogOf(w).findAll('.wizard-group-title')).toHaveLength(0)
    expect(dialogRow(w, 'brand_name').exists()).toBe(true)
  })

  it('格式关键项给示例占位与悬浮说明徽标', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 文件访问基址已移进档案模块，向导里只剩小程序接口基址需要讲格式
    for (let i = 0; i < 3; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    expect(dialogRow(w, 'miniprogram_base_url').find('input.el-input').attributes('placeholder')).toContain('https://')
    expect(dialogRow(w, 'miniprogram_base_url').text()).toContain('小程序直接连不上')
  })

  it('安全确认步：就绪清单 + 去配置跳回对应步骤 + 只读项给可复制写法', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    for (let i = 0; i < 5; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    const dlg = dialogOf(w)
    // 复用主页 checks 数据：分组 + 就绪数（夹具 4/7，local 驱动无文件访问基址项）
    expect(dlg.text()).toContain('上线就绪')
    expect(dlg.text()).toContain('3 / 6')
    expect(dlg.text()).toContain('本页可配置')
    expect(dlg.text()).toContain('只读项')
    // 只读未就绪项（cookie_secure）给可复制的环境变量写法
    expect(dlg.text()).toContain('COOKIE_SECURE=true')
    // 「去配置」跳回拥有该配置项的步骤：小程序接口基址 → 第 5 步（小程序接入）
    const row = dlg.findAll('.wizard-final-row').find((r: any) => r.text().includes('小程序接口基址'))
    expect(row, '未找到小程序接口基址行').toBeTruthy()
    await row!.find('button.el-button').trigger('click')
    await nextTick()
    expect(dialogOf(w).text()).toContain('第 5 步 / 共 7 步')
  })

  it('安全确认步：说明未进向导的项去哪了（有缺省、可在本页调）', async () => {
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    for (let i = 0; i < 5; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    // 首配路径只走最小集：有缺省 / 可选增强的项不占步骤，但必须说清去哪了，
    // 否则用户会以为系统里只有这几项，该调的限流永远找不到
    expect(dialogOf(w).text()).toContain('未进向导的项')
    expect(dialogOf(w).text()).toContain('登录限流')
    expect(dialogOf(w).text()).toContain('可在本页对应分组按需调整')
  })

  // ---- P2：搜索过滤 + 破坏性更改二次确认 ----
  it('搜索过滤：环境变量名可搜，未命中分组整组隐藏，无匹配给空态提示', async () => {
    const { w } = await setup()
    const search = w.find('input.head-search')
    // 环境变量名搜索（大小写不敏感）：DB_DSN → 只命中数据库连接串
    await search.setValue('db_dsn')
    await nextTick()
    expect(w.text()).toContain('匹配 1 /')
    expect(rowExists(w, 'db_dsn')).toBe(true)
    expect(rowExists(w, 'brand_name')).toBe(false)
    // 分组中文名也参与匹配：搜「小程序」出整个小程序组
    await search.setValue('小程序')
    await nextTick()
    expect(rowExists(w, 'miniprogram_base_url')).toBe(true)
    expect(rowExists(w, 'brand_name')).toBe(false)
    // 无匹配：空态提示 + 分组全部隐藏
    await search.setValue('zzz-不存在')
    await nextTick()
    expect(w.find('.filter-empty').exists()).toBe(true)
    expect(w.findAll('.group-card')).toHaveLength(0)
    // 清空搜索恢复全量
    await search.setValue('')
    await nextTick()
    expect(w.findAll('.group-card')).toHaveLength(10)
    expect(rowExists(w, 'brand_name')).toBe(true)
  })

  it('过滤不影响草稿：被搜掉的行保存时仍进载荷（草稿按 key 持有）', async () => {
    const { w } = await setup()
    await textInputOf(w, 'brand_name').setValue('朗汇机电')
    await w.find('input.head-search').setValue('minio_endpoint')
    await nextTick()
    expect(rowExists(w, 'brand_name')).toBe(false)
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith({ brand_name: '朗汇机电' })
  })

  it('无害改动不弹确认：品牌名随时可改，不该被二次确认骚扰', async () => {
    const { w } = await setup()
    await textInputOf(w, 'brand_name').setValue('朗汇机电')
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ brand_name: '朗汇机电' }))
    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  })

  it('清空敏感项同样需确认：消息讲清回退环境变量的后果', async () => {
    const { w } = await setup()
    await textInputOf(w, 'wx_appid').setValue('wx123')
    await nextTick()
    const secretClear = rowOf(w, 'wx_appsecret').findAll('button.el-button')
    await secretClear[0].trigger('click')
    await nextTick()
    await saveButton(w).trigger('click')
    await vi.waitFor(() => expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1))
    expect(vi.mocked(ElMessageBox.confirm).mock.calls[0][0]).toContain('回退环境变量')
    // 默认确认 → 正常提交空串
    expect(updateSettings).toHaveBeenCalledWith({ wx_appid: 'wx123', wx_appsecret: '' })
  })

  it('向导内破坏性改动：确认被取消则对话框不关、不提交', async () => {
    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
    const { w } = await setup()
    await wizardEntryButton(w).trigger('click')
    await nextTick()
    // 存储连接信息已进档案，这里用同样会触发破坏性确认的本地目录项
    await dialogRow(w, 'upload_dir').find('input.el-input').setValue('/mnt/new-uploads')
    await nextTick()
    for (let i = 0; i < 5; i++) {
      await dialogButton(w, '下一步').trigger('click')
      await nextTick()
    }
    await dialogButton(w, '保存并完成').trigger('click')
    await vi.waitFor(() => expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1))
    expect(updateSettings).not.toHaveBeenCalled()
    // 对话框保持打开，用户可改回来或重新确认
    expect(dialogOf(w).exists()).toBe(true)
  })

  // 三项路径配置各自要能弹出自己的选择器。
  // 2026-10-25 用户实测：只有「Node 可执行文件」能弹窗，另外两项点了没反应——
  // 根因是后端空切片序列化成 null，选择器渲染时对 null 取 .length 抛异常，
  // 弹窗体渲染失败。这里逐项验证「按钮存在 + 点开就是对应标题的弹窗」，防止回归。
  it('三项路径配置的「浏览…」都能打开各自的服务端选择器', async () => {
    const { w } = await setup()
    const cases = [
      ['mp_node_bin', 'node_bin', '选择 Node 可执行文件'],
      ['mp_ci_module_dir', 'module_dir', '选择 miniprogram-ci 安装目录'],
      ['mp_source_dir', 'source_dir', '选择小程序源码目录'],
    ]
    for (const [key, kind, title] of cases) {
      const row = rowOf(w, key)
      const btn = row.find('.path-browse')
      expect(btn.exists(), `${key} 缺少「浏览…」按钮`).toBe(true)

      await btn.trigger('click')
      await nextTick()
      // 弹窗按标题定位：三行同页，只按 .el-dialog 数量断言会分不清是谁打开的
      const dlg = w.findAll('.el-dialog').find((d) => d.text().includes(title))
      expect(dlg, `${key} 未打开「${title}」`).toBeTruthy()
      // 不只是壳子：弹窗挂载后要真的按对应 kind 去拉目录（pickerReady 是「首次点开才挂载」，
      // 少了这次请求就是空白弹窗）
      expect(browseServerPaths, `${key} 打开后未请求目录`).toHaveBeenCalledWith(kind, undefined)

      // 关掉再测下一项（取消按钮回写 visible=false）
      const cancel = dlg!.findAll('button.el-button').find((b) => b.text().includes('取消'))
      await cancel!.trigger('click')
      await nextTick()
      expect(
        w.findAll('.el-dialog').some((d) => d.text().includes(title)),
        `${key} 的弹窗关不掉`,
      ).toBe(false)
    }
  })
})

// 步骤条排版回归：弹窗宽度固定 720px，7 步挤在等宽网格里，标题一长就折行，
// 极端情况下（「后台上传小程序代码」9 字）会被逐字断成一列竖排——截图里出现过。
// 约束：chip 只用短名（≤6 字），全名靠进度行交代，两边都不丢信息。
describe('配置向导步骤条', () => {
  it('每个步骤 chip 的标题不超过 6 字，长名步骤在进度行仍显示全名', async () => {
    const { w } = await setup()
    const openBtn = w.findAll('button').find((b: any) => b.text() === '配置向导')
    expect(openBtn, '未找到「配置向导」按钮').toBeTruthy()
    await openBtn!.trigger('click')
    await nextTick()

    const chips = w.findAll('.wizard-stepchip')
    expect(chips.length, '向导步骤数变了？同步检查短名是否够用').toBe(7)
    for (const c of chips) {
      const title = c.find('.wizard-stepchip-title').text()
      expect(title.length, `步骤条标题「${title}」超过 6 字，等宽格子里会折行`).toBeLessThanOrEqual(6)
      expect(title.trim()).not.toBe('')
    }

    // 点进「代码上传」步：chip 上是短名，进度行必须给出全名，否则用户看不出这步到底在配什么
    const mpChip = chips.find((c: any) => c.text().includes('代码上传'))
    expect(mpChip, '「代码上传」步骤 chip 缺失').toBeTruthy()
    await mpChip!.trigger('click')
    await nextTick()
    expect(w.find('.wizard-progress').text()).toContain('后台上传小程序代码')
  })
})

describe('主存储与档案模块的边界', () => {
  it('系统设置不再内嵌默认档案选择器，只留到档案模块的指路', async () => {
    const { w } = await setup()
    expect(w.text()).not.toContain('保存默认档案')
    expect(w.text()).not.toContain('默认档案（推荐）')
    expect(w.text()).toContain('存储相关配置都在「存储与分发」')
    const link = w.find('a.storage-module-link')
    expect(link.exists()).toBe(true)
    // 首推总览：先把架构和当前状态讲清楚，再让人进具体配置页
    expect(link.attributes('href')).toBe('/platform/storage-profiles?tab=overview')
    expect(w.find('a.storage-module-secondary-link').attributes('href')).toBe('/platform/storage-profiles?tab=platform')
  })

  it('就绪清单里的存储项「去配置」跳到新模块，不在本页扑空', () => {
    const src = readFileSync('src/views/platform/Settings.vue', 'utf8')
    expect(src).toContain('it.group === \'storage\' || it.group === \'upload\'')
    expect(src).toContain('/platform/storage-profiles?tab=platform&focus=')
  })

  it('分组名叫「主存储」而不是「兜底」，并讲清连接信息已进档案', () => {
    const src = readFileSync('src/views/platform/Settings.vue', 'utf8')
    expect(src).toContain("storage: '主存储（启动配置）'")
    expect(src).not.toContain("storage: '平台兜底存储")
    // 「兜底」让人误以为这是不需要管的备用配置；这里其实是平台主落点
    expect(src).toContain('主存储的部署期事实')
    expect(src).toContain('存储与分发 → 文件存储')
    expect(src).not.toContain('storage_driver')
  })
})

describe('小白友好：微信组的消息推送地址提示', () => {
  it('微信组显示推送地址 + 复制按钮 + 填到微信后台的傻瓜指引', async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    // 本 describe 在主 describe 之外，吃不到它的 beforeEach：手动装上两个桩。
    // restoreMocks=true 会把 mock 工厂里的 mockResolvedValue 清掉，必须在这里重灌。
    vi.mocked(getSettings).mockResolvedValue({ code: 0, data: items.map((it) => ({ ...it })) } as any)
    vi.mocked(getMediaCheckConfig).mockResolvedValue({
      enabled: true,
      tokenReady: true,
      aesReady: true,
      credReady: true,
      pushUrl: 'https://wecard.ziyuanxingqiu.cn/api/wechat/msgpush',
      pending: 0,
      risky: 0,
    })
    // 跳过首配向导（否则全新部署态只渲染就绪面板，看不到配置列表）
    localStorage.setItem('settings_wizard_seen', '1')
    const w = mount(Settings, mountOpts)
    await vi.waitFor(() => expect(getSettings).toHaveBeenCalled())
    await vi.waitFor(() => expect(w.text()).toContain('https://wecard.ziyuanxingqiu.cn/api/wechat/msgpush'))
    // 提示块要有明确的操作指引：去微信公众平台 → 消息推送 → URL
    expect(w.text()).toContain('微信公众平台')
    expect(w.text()).toContain('消息推送')
    // 提供复制按钮，小白不用手抄地址
    expect(w.findAll('button').some((b: any) => b.text().includes('复制'))).toBe(true)
  })

  it('推送地址块待在「消息推送（图片内容安全）」分区内、Token 行上方，不在组顶部', async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.mocked(getSettings).mockResolvedValue({ code: 0, data: items.map((it) => ({ ...it })) } as any)
    vi.mocked(getMediaCheckConfig).mockResolvedValue({ pushUrl: 'https://wecard.ziyuanxingqiu.cn/api/wechat/msgpush' } as any)
    localStorage.setItem('settings_wizard_seen', '1')
    const w = mount(Settings, mountOpts)
    await vi.waitFor(() => expect(w.find('.msgpush-tip').exists()).toBe(true))

    // 找到「消息推送（图片内容安全）」这个分区小标题
    const subs = w.findAll('.group-sub')
    const pushSub = subs.find((s: any) => s.text() === '消息推送（图片内容安全）')
    expect(pushSub, '未找到消息推送分区标题').toBeTruthy()

    // 提示块必须是该标题的后续兄弟（分区内），且在 wx_msg_token 行之前
    const tip = w.find('.msgpush-tip')
    const tipEl = tip.element as HTMLElement
    const subEl = pushSub!.element as HTMLElement
    const inSameSection =
      subEl.nextElementSibling === tipEl ||
      Array.from({ length: 3 }).reduce<Element | null>((n) => (n ? n.nextElementSibling : null), subEl) === tipEl
    expect(inSameSection, '推送地址块没紧跟在消息推送分区标题后面').toBe(true)
    // 绝不能飘在「小程序凭据」标题之前（组顶部）。compareDocumentPosition 不依赖 DOM 层级。
    const credentialSub = subs.find((s: any) => s.text() === '小程序凭据')
    expect(credentialSub, '未找到小程序凭据标题').toBeTruthy()
    const FOLLOWING = 4 // Node.DOCUMENT_POSITION_FOLLOWING
    const tipAfterCredential = (credentialSub!.element as HTMLElement).compareDocumentPosition(tipEl) & FOLLOWING
    expect(tipAfterCredential, '推送地址块跑到了小程序凭据之前（组顶部位置错误）').toBeTruthy()
    // 提示块在 wx_msg_token 行之前（紧贴在分区标题下、Token 上方）
    const tokenRow = w.findAll('.row').find((r: any) => r.text().includes('wx_msg_token'))
    expect(tokenRow, '未找到 wx_msg_token 行').toBeTruthy()
    const tipBeforeToken = tipEl.compareDocumentPosition(tokenRow!.element as HTMLElement) & FOLLOWING
    expect(tipBeforeToken, '推送地址块应排在 wx_msg_token 行上方').toBeTruthy()
  })

  it('配置向导 720px 弹窗挂 resp-dialog，手机端切全屏不溢出', () => {
    const src = readFileSync('src/views/platform/Settings.vue', 'utf8')
    expect(src).toContain('class="wizard-dialog resp-dialog"')
  })
})
