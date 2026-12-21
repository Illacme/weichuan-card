import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import SetupInstaller from './SetupInstaller.vue'
import type { SetupStatus } from '@/api/setup'

// 安装向导的接口层整体 mock：这里验证的是「表单校验 → 确认 → 调安装 → 进度状态」
// 这条链路，不碰真实后端。element-plus 只用到 ElMessage（命令式），mock 掉即可。
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api/setup', () => ({
  testConnection: vi.fn(),
  install: vi.fn(),
  fetchSetupStatus: vi.fn(),
  getSetupStatus: vi.fn(),
}))

import { testConnection, install as runInstall } from '@/api/setup'

// 轻量 stub：jsdom 下挂真实 Element Plus 太重（且会 OOM），只保留「v-model + 点击」语义。
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'type', 'showPassword', 'autocomplete'],
  emits: ['update:modelValue'],
  // 注意：stub 的 template 是运行时编译的，不能写 TS 断言（`as HTMLInputElement`）
  template: `<input class="stub-input" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['loading', 'type', 'size'],
  emits: ['click'],
  template: `<button class="stub-btn" @click="$emit('click')"><slot /></button>`,
})
const ElCheckbox = defineComponent({
  name: 'ElCheckbox',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  // 支持点击切换：v-model 靠 update:modelValue 回写，stub 不实现这个事件
  // 就没法在测试里勾选（曾经漏了，结果「勾选演示数据」这类用例根本点不动）。
  template: `<label class="stub-chk" @click="$emit('update:modelValue', !modelValue)"><slot /></label>`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<select class="stub-select" :value="modelValue"
    @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option class="stub-option" :value="value">{{ label }}</option>`,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="stub-alert" :data-type="type">{{ title }}</div>`,
})
// 测试里把 el-tooltip 拍平：触发徽标 + 说明文本一起渲染，便于断言说明仍在 DOM。
const ElTooltip = defineComponent({
  name: 'ElTooltip',
  props: ['content', 'placement'],
  template: `<span class="stub-tip"><slot /><span class="stub-tip-content"><slot name="content">{{ content }}</slot></span></span>`,
})

const stubs = {
  'el-input': ElInput,
  'el-button': ElButton,
  'el-checkbox': ElCheckbox,
  'el-select': ElSelect,
  'el-option': ElOption,
  'el-alert': ElAlert,
  'el-tooltip': ElTooltip,
}

function status(over: Partial<SetupStatus> = {}): SetupStatus {
  return {
    configured: false,
    missing: [],
    envText: 'DB_DSN=sqlite:///data/weichuan.db\nJWT_KEY=generated',
    hint: '',
    installable: true,
    engines: ['mysql', 'sqlite'],
    sqlitePath: './data/weichuan.db',
    configFile: './data/runtime.env',
    adminUser: 'admin',
    mysqlHint: {
      host: 'mysql',
      port: '3306',
      user: 'root',
      database: 'weichuan',
      note: '检测到编排环境',
    },
    ...over,
  }
}

function mountInstaller(s: SetupStatus = status()) {
  return mount(SetupInstaller, { props: { status: s }, global: { stubs } })
}

// 表单字段靠 label 文本定位：模板结构是 <label>文本<el-input/></label>，
// 用索引取输入框会在增删字段时静默错位。
// 必须限定在某个 section 内查找：「数据库」与「管理员账号」两块都有叫「密码」的字段，
// 全局找会命中 MySQL 密码而不是管理员密码（这曾让测试静默测错对象）。
function block(w: ReturnType<typeof mountInstaller>, title: string) {
  const s = w.findAll('section').find((x) => x.text().includes(title))
  if (!s) throw new Error(`未找到区块：${title}`)
  return s
}

function field(root: ReturnType<typeof block>, label: string) {
  const l = root.findAll('label').find((x) => x.text().trim().startsWith(label))
  if (!l) throw new Error(`未找到字段：${label}`)
  return l.find('input')
}

function button(w: ReturnType<typeof mountInstaller>, text: string) {
  const b = w.findAll('button').find((x) => x.text().includes(text))
  if (!b) throw new Error(`未找到按钮：${text}`)
  return b
}

describe('SetupInstaller', () => {
  beforeEach(() => {
    vi.mocked(runInstall).mockReset()
    vi.mocked(testConnection).mockReset()
  })

  it('渲染安装向导骨架与编排环境预填值', async () => {
    const w = mountInstaller()
    // 预填发生在 onMounted，DOM 更新在下一拍才落地
    await nextTick()
    expect(w.text()).toContain('安装向导')
    expect(w.text()).toContain('选择数据库')
    expect(w.text()).toContain('管理员账号')
    // compose 环境（mysqlHint）预填：主机是服务名 mysql
    const db = block(w, '选择数据库')
    expect((field(db, '主机').element as HTMLInputElement).value).toBe('mysql')
    expect((field(db, '用户名').element as HTMLInputElement).value).toBe('root')
  })

  it('数据库卡片讲清「生产选 MySQL、单机选 SQLite」的判断依据，而不是只贴一句「适合生产」', async () => {
    const w = mountInstaller()
    const db = block(w, '选择数据库').text()
    // 引导语必须点出两者的分界（正式对外 / 单机小体量），并说明换库不用换包
    expect(db).toContain('正式对外、要长期升级选 MySQL 8')
    expect(db).toContain('单机小体量或先试用选 SQLite')
    expect(db).toContain('同一个后端程序')
    // MySQL 要给生产理由：版本化迁移（升级路径）+ binlog（增量备份），不是空泛的「适合生产」
    expect(db).toContain('生产推荐')
    expect(db).toContain('版本化迁移')
    expect(db).toContain('binlog')
    // SQLite 不能只说「试用」——单机长期运行也合法，且要说清并发边界
    expect(db).toContain('轻量单机')
    expect(db).toContain('单台服务器长期运行都够用')
    expect(db).toContain('多副本并发写')
  })

  it('管理员密码不足 8 位时拦在本地，不发安装请求', async () => {
    const w = mountInstaller()
    await field(block(w, '管理员账号'), '密码').setValue('short')
    await button(w, '开始安装').trigger('click')
    expect(w.text()).toContain('管理员密码至少 8 位')
    expect(w.find('.si-confirm').exists()).toBe(false)
    expect(runInstall).not.toHaveBeenCalled()
  })

  it('两次密码不一致时拦在本地', async () => {
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-124')
    await button(w, '开始安装').trigger('click')
    expect(w.text()).toContain('两次输入的管理员密码不一致')
    expect(runInstall).not.toHaveBeenCalled()
  })

  it('校验通过后先出现确认条，确认才真正调安装接口', async () => {
    vi.mocked(runInstall).mockResolvedValue({
      ok: true,
      driver: 'mysql',
      dsn: 'root:******@tcp(mysql:3306)/weichuan',
      configFile: './data/runtime.env',
      restarted: false,
      message: '',
    })
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-123')
    await button(w, '开始安装').trigger('click')

    expect(w.find('.si-confirm').exists()).toBe(true)
    expect(runInstall).not.toHaveBeenCalled() // 还没确认

    await button(w, '确认安装').trigger('click')
    await vi.waitFor(() => expect(runInstall).toHaveBeenCalledTimes(1))

    const payload = vi.mocked(runInstall).mock.calls[0][0]
    expect(payload.engine).toBe('mysql')
    expect(payload.dbHost).toBe('mysql')
    expect(payload.dbName).toBe('weichuan')
    expect(payload.adminPass).toBe('installer-pass-123')

    // 进入进度区；restarted=false（Windows / 托管环境）要给人工重启提示
    expect(w.text()).toContain('安装进度')
    expect(w.text()).toContain('请手动重启服务')
  })

  it('安装接口报错时回显错误且停留在表单', async () => {
    vi.mocked(runInstall).mockRejectedValue(new Error('目标数据库已初始化（已有 1 个管理员账号）'))
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-123')
    await button(w, '开始安装').trigger('click')
    await button(w, '确认安装').trigger('click')

    await vi.waitFor(() => expect(w.find('.stub-alert').exists()).toBe(true))
    expect(w.text()).toContain('目标数据库已初始化')
    // 进度区在模板里常驻（v-show），不能靠 text() 判断是否切走了表单
    expect(w.find('.si-psteps').isVisible()).toBe(false)
  })

  it('测试连接成功展示 driver 与备注', async () => {
    vi.mocked(testConnection).mockResolvedValue({
      driver: 'mysql',
      dsn: 'root:******@tcp(mysql:3306)/weichuan',
      willCreate: true,
      note: '数据库不存在，安装时将自动创建',
    })
    const w = mountInstaller()
    await field(block(w, '选择数据库'), '密码').setValue('db-secret')
    await button(w, '测试连接').trigger('click')

    await vi.waitFor(() => expect(w.find('.stub-alert').exists()).toBe(true))
    expect(w.find('.stub-alert').attributes('data-type')).toBe('success')
    expect(w.text()).toContain('连接正常（mysql）')
  })

  it('手动配置入口展开后可复制兜底配置文本', async () => {
    const w = mountInstaller()
    await button(w, '手动配置（不使用安装向导）').trigger('click')
    await nextTick()
    expect(w.text()).toContain('手动配置（不使用安装向导）')
    expect(w.text()).toContain('DB_DSN=sqlite:///data/weichuan.db')
  })

  it('高级选项用悬浮徽标承载说明，默认不占版面', () => {
    const w = mountInstaller()
    // 说明以悬浮「?」徽标形式存在，文本仍在 DOM（stub 拍平）可断言
    const badges = w.findAll('.stub-tip .si-hint')
    expect(badges.length).toBeGreaterThanOrEqual(2)
    expect(w.text()).toContain('登录签名密钥')
    expect(w.text()).toContain('至少 16 位')
    expect(w.text()).toContain('所有人已登录的状态立即失效')
    expect(w.text()).toContain('登录 Cookie 加 Secure 标记')
    expect(w.text()).toContain('浏览器只在 HTTPS 连接下发送')
  })

  it('管理员步骤含「装载演示企业数据」勾选项，默认不勾（商用零数据基线）', async () => {
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    const chk = admin.find('.si-demo .stub-chk')
    expect(chk.exists()).toBe(true)
    expect(w.text()).toContain('同时装载演示企业数据（朗汇机电样板）')
    expect(w.text()).toContain('不勾选则装完是空白系统')
    // 填合法密码才能越过本地预检、进入确认条
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-123')
    // 默认不勾：确认条列出的是「空白（装完先创建企业）」
    await button(w, '开始安装').trigger('click')
    expect(w.find('.si-confirm').exists()).toBe(true)
    // 仅看确认块：勾选项的 label 还在隐藏的管理员步骤里，整体 text() 会误命中
    const confirm = w.find('.si-confirm')
    expect(confirm.text()).toContain('空白（装完先创建企业）')
    expect(confirm.text()).not.toContain('装载演示企业数据（朗汇机电样板）')
  })

  it('勾选演示数据：确认条列出样板企业，安装 payload 带上 loadDemoData=true', async () => {
    vi.mocked(runInstall).mockResolvedValue({
      ok: true,
      driver: 'mysql',
      dsn: 'root:******@tcp(mysql:3306)/weichuan',
      configFile: './data/runtime.env',
      restarted: false,
      message: '',
    })
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-123')
    // 勾选演示数据
    await w.find('.si-demo .stub-chk').trigger('click')
    await nextTick()
    await button(w, '开始安装').trigger('click')
    expect(w.find('.si-confirm').exists()).toBe(true)
    expect(w.text()).toContain('装载演示企业数据（朗汇机电样板）')
    await button(w, '确认安装').trigger('click')
    await vi.waitFor(() => expect(runInstall).toHaveBeenCalledTimes(1))
    const payload = vi.mocked(runInstall).mock.calls[0][0]
    expect(payload.loadDemoData).toBe(true)
  })

  it('不勾演示数据：payload 明确带 loadDemoData=false（零数据基线，不静默漏掉字段）', async () => {
    vi.mocked(runInstall).mockResolvedValue({
      ok: true,
      driver: 'mysql',
      dsn: 'root:******@tcp(mysql:3306)/weichuan',
      configFile: './data/runtime.env',
      restarted: false,
      message: '',
    })
    const w = mountInstaller()
    const admin = block(w, '管理员账号')
    await field(admin, '密码').setValue('installer-pass-123')
    await field(admin, '确认密码').setValue('installer-pass-123')
    await button(w, '开始安装').trigger('click')
    await button(w, '确认安装').trigger('click')
    await vi.waitFor(() => expect(runInstall).toHaveBeenCalledTimes(1))
    const payload = vi.mocked(runInstall).mock.calls[0][0]
    expect(payload.loadDemoData).toBe(false)
  })

  // MySQL TLS：RDS 强制加密时必须能在向导里选，而不是被逼去手写 DSN。
  it('MySQL SSL 四档可选：require 预览 tls=skip-verify，verify-* 才出现根证书输入', async () => {
    const w = mountInstaller()
    await nextTick()
    const db = block(w, '选择数据库')
    const sel = w.find('select.stub-select')
    expect(sel.exists()).toBe(true)
    expect((sel.element as HTMLSelectElement).value).toBe('disable')
    expect(w.text()).not.toContain('tls=')
    expect(db.findAll('label').some((l) => l.text().trim().startsWith('根证书路径'))).toBe(false)

    await sel.setValue('require')
    await nextTick()
    expect(w.text()).toContain('tls=skip-verify')

    await sel.setValue('verify-ca')
    await nextTick()
    expect(w.text()).toContain('tls=weichuan_install_verify_ca')
    expect(db.findAll('label').some((l) => l.text().trim().startsWith('根证书路径'))).toBe(true)
  })

  it('verify-full：预览的自定义 TLS 名与 payload 都落到服务端约定值', async () => {
    vi.mocked(testConnection).mockResolvedValue({
      driver: 'mysql', dsn: '', willCreate: false, note: '',
    })
    const w = mountInstaller()
    await nextTick()
    await w.find('select.stub-select').setValue('verify-full')
    await nextTick()

    const db = block(w, '选择数据库')
    const certLabel = db.findAll('label').find((l) => l.text().trim().startsWith('根证书路径'))
    expect(certLabel).toBeTruthy()
    await certLabel!.find('input').setValue('/etc/ssl/rds-ca.pem')
    await button(w, '测试连接').trigger('click')
    await vi.waitFor(() => expect(testConnection).toHaveBeenCalledTimes(1))

    const payload = vi.mocked(testConnection).mock.calls[0][0]
    expect(payload.mysqlSslMode).toBe('verify-full')
    expect(payload.mysqlSslRootCert).toBe('/etc/ssl/rds-ca.pem')
    expect(w.text()).toContain('tls=weichuan_install_verify_full')
  })

  it('verify-* 缺根证书时本地拦截，不发连接请求', async () => {
    const w = mountInstaller()
    await nextTick()
    await w.find('select.stub-select').setValue('verify-ca')
    await button(w, '测试连接').trigger('click')
    expect(w.text()).toContain('必须填写根证书路径')
    expect(testConnection).not.toHaveBeenCalled()
  })

  it('非 verify 档不下发根证书字段（服务端会把不一致当非法输入拒绝）', async () => {
    vi.mocked(testConnection).mockResolvedValue({
      driver: 'mysql', dsn: '', willCreate: false, note: '',
    })
    const w = mountInstaller()
    await nextTick()
    await w.find('select.stub-select').setValue('require')
    await button(w, '测试连接').trigger('click')
    await vi.waitFor(() => expect(testConnection).toHaveBeenCalledTimes(1))
    const payload = vi.mocked(testConnection).mock.calls[0][0]
    expect(payload.mysqlSslMode).toBe('require')
    expect(payload).not.toHaveProperty('mysqlSslRootCert')
  })

  // ---- 数据库卡片由后端 engines 驱动（产品化：后端加库前端自动跟上）----

  it('卡片数量与种类由 status.engines 决定：三引擎出三张卡，单引擎只出一张', async () => {
    const three = mountInstaller(status({ engines: ['mysql', 'sqlite', 'postgres'] }))
    await nextTick()
    const cards = three.findAll('.si-engine')
    expect(cards).toHaveLength(3)
    const labels = cards.map((c) => c.text())
    expect(labels.some((t) => t.includes('MySQL'))).toBe(true)
    expect(labels.some((t) => t.includes('SQLite'))).toBe(true)
    expect(labels.some((t) => t.includes('PostgreSQL'))).toBe(true)

    // 量尺反向也对：只有一种时不能还冒出三张（防止写死卡片列表）
    const one = mountInstaller(status({ engines: ['sqlite'], mysqlHint: null }))
    await nextTick()
    expect(one.findAll('.si-engine')).toHaveLength(1)
    expect(one.findAll('.si-engine')[0].text()).toContain('SQLite')
  })

  it('未知引擎不崩：照常渲染成一张可点的卡，不选它也能正常安装', async () => {
    const w = mountInstaller(status({ engines: ['mysql', 'cockroachdb'], mysqlHint: null }))
    await nextTick()
    const cards = w.findAll('.si-engine')
    expect(cards).toHaveLength(2)
    expect(cards[1].text()).toContain('cockroachdb')
    // 默认引擎仍是已知的第一个，未知引擎不接管默认值
    const db = block(w, '选择数据库')
    expect(db.findAll('label').some((l) => l.text().trim().startsWith('主机'))).toBe(true)
  })

  it('engines 缺省（老后端没返回）时仍给出 MySQL/SQLite 两张卡，不白屏', async () => {
    const w = mountInstaller(status({ engines: undefined, mysqlHint: null }))
    await nextTick()
    const labels = w.findAll('.si-engine').map((c) => c.text())
    expect(labels.some((t) => t.includes('MySQL'))).toBe(true)
    expect(labels.some((t) => t.includes('SQLite'))).toBe(true)
  })

  // ---- PostgreSQL 全链路：卡片 → 表单 → DSN 预览 → payload → 校验 ----

  it('选中 PostgreSQL：出现 PG 表单，DSN 预览是 postgres:// 且默认 sslmode=disable', async () => {
    const w = mountInstaller(status({ engines: ['mysql', 'sqlite', 'postgres'], mysqlHint: null }))
    await nextTick()
    const pgCard = w.findAll('.si-engine').find((c) => c.text().includes('PostgreSQL'))!
    await pgCard.trigger('click')
    await nextTick()

    const db = block(w, '选择数据库')
    expect(db.findAll('label').some((l) => l.text().trim().startsWith('主机'))).toBe(true)
    const portField = field(db, '端口')
    expect(portField?.element.getAttribute('value')).toBe('5432')
    expect(w.text()).toContain('postgres://')
    expect(w.text()).toContain('sslmode=disable')
  })

  it('PostgreSQL 测试连接：payload.engine=postgres，带 pgSslMode，端口默认 5432', async () => {
    vi.mocked(testConnection).mockResolvedValue({
      driver: 'postgres', dsn: '', willCreate: false, note: '',
    })
    const w = mountInstaller(status({ engines: ['mysql', 'sqlite', 'postgres'], mysqlHint: null }))
    await nextTick()
    await w.findAll('.si-engine').find((c) => c.text().includes('PostgreSQL'))!.trigger('click')
    await nextTick()
    const db = block(w, '选择数据库')
    await field(db, '主机')!.setValue('pg.example.com')
    await field(db, '用户名')!.setValue('app')
    await field(db, '库名')!.setValue('wecard')
    await button(w, '测试连接').trigger('click')
    await vi.waitFor(() => expect(testConnection).toHaveBeenCalledTimes(1))

    const payload = vi.mocked(testConnection).mock.calls[0][0]
    expect(payload.engine).toBe('postgres')
    expect(payload.dbHost).toBe('pg.example.com')
    expect(payload.dbPort).toBe('5432')
    expect(payload.dbName).toBe('wecard')
    expect(payload.pgSslMode).toBe('disable')
    expect(payload).not.toHaveProperty('pgSslRootCert')
    expect(payload).not.toHaveProperty('mysqlSslMode')
  })

  it('PostgreSQL verify-full 缺根证书时本地拦截，下发时带 pgSslRootCert', async () => {
    vi.mocked(testConnection).mockResolvedValue({
      driver: 'postgres', dsn: '', willCreate: false, note: '',
    })
    const w = mountInstaller(status({ engines: ['mysql', 'sqlite', 'postgres'], mysqlHint: null }))
    await nextTick()
    await w.findAll('.si-engine').find((c) => c.text().includes('PostgreSQL'))!.trigger('click')
    await nextTick()
    // PG 也有四档 SSL：选中 verify-full 后才出现根证书框，缺它本地就拦。
    // 必须精确选 PG 的 select——MySQL 那块用 v-show 隐藏但仍在 DOM，find 第一个会设错对象。
    const pgSel = w.find('select[data-ssl-engine="postgres"]')
    expect(pgSel.exists()).toBe(true)
    await pgSel.setValue('verify-full')
    await nextTick()
    await button(w, '测试连接').trigger('click')
    expect(w.text()).toContain('必须填写根证书路径')
    expect(testConnection).not.toHaveBeenCalled()

    const db = block(w, '选择数据库')
    const certLabel = db.findAll('label').find((l) => l.text().trim().startsWith('根证书路径'))!
    await certLabel.find('input').setValue('/etc/ssl/pg-ca.pem')
    await button(w, '测试连接').trigger('click')
    await vi.waitFor(() => expect(testConnection).toHaveBeenCalledTimes(1))
    const payload = vi.mocked(testConnection).mock.calls[0][0]
    expect(payload.pgSslMode).toBe('verify-full')
    expect(payload.pgSslRootCert).toBe('/etc/ssl/pg-ca.pem')
    expect(w.text()).toContain('sslmode=verify-full')
  })
})
