// 访客留资闭环（pages/lead/lead + action-bar 入口）。
// 守的是「错了不报错、只丢线索 / 只泄露给用户看」的那类静默故障：
//   - 同意没勾就提交 = 未经明示同意写 PII；
//   - 撤回凭据没落本地 = 用户再也删不掉自己留下的信息；
//   - 来源没沿用 visit = 后台线索来源全归 unknown，裂变/扫码贡献看不出来。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, flush } from './helpers/harness'

const HERE = dirname(fileURLToPath(import.meta.url))

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  visitor: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  source: 'scan',
  saveCard: vi.fn(async (..._args: any[]) => {}),
}))

vi.mock('../utils/request', () => ({ request: mocks.request }))
vi.mock('../utils/track', () => ({
  anonymousVisitorId: () => mocks.visitor,
  SESSION_ID: mocks.sessionId,
  currentSource: () => mocks.source,
}))
vi.mock('../utils/contact', () => ({ saveCard: mocks.saveCard }))

let wxStub: any
let storage: Map<string, any>

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  mocks.request.mockReset()
  mocks.request.mockResolvedValue({})
  mocks.saveCard.mockReset()
  mocks.visitor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  mocks.sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  mocks.source = 'scan'
})
afterEach(() => { vi.unstubAllGlobals() })

async function loadPage(staffId: any = 42) {
  await import('../pages/lead/lead')
  const p = makeInstance(capturedPage())
  p.onLoad({ staffId })
  return p
}

function fill(p: any) {
  p.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '张伟' } })
  p.onInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '13800138000' } })
  p.onInput({ currentTarget: { dataset: { field: 'need' } }, detail: { value: '想了解报价' } })
}

function lastToast(): string {
  const calls = wxStub.showToast.mock.calls
  return calls.length ? calls[calls.length - 1][0].title : ''
}

async function submitOk() {
  const p = await loadPage()
  fill(p)
  p.toggleAgree()
  mocks.request.mockResolvedValueOnce({ code: 0, data: { leadId: 9, revokeToken: 'tok-123' } })
  await p.onSubmit()
  await flush()
  return p
}

describe('lead 页提交校验', () => {
  it('未勾选同意：提示且不发起请求（consent 必须来自单独明示勾选）', async () => {
    const p = await loadPage()
    fill(p)
    mocks.request.mockClear()

    await p.onSubmit()

    expect(lastToast()).toBe('请先同意将信息用于联系')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('手机号格式错误：提示且不发起请求（后端只收 1[3-9] 开头 11 位）', async () => {
    const p = await loadPage()
    p.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '张伟' } })
    p.onInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '12345678901' } })
    p.onInput({ currentTarget: { dataset: { field: 'need' } }, detail: { value: '想了解报价' } })
    p.toggleAgree()
    mocks.request.mockClear()

    await p.onSubmit()

    expect(lastToast()).toBe('手机号格式不正确')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('姓名 / 来访单位 / 需求超长：按后端上限端上拦住，不发请求', async () => {
    const cases: [string, string, string][] = [
      ['name', '张'.repeat(41), '姓名最多 40 字'],
      ['company', '企'.repeat(81), '来访单位最多 80 字'],
      ['need', '需'.repeat(501), '想了解的内容最多 500 字'],
    ]
    for (const [field, over, msg] of cases) {
      const p = await loadPage()
      fill(p)
      p.setData({ [field]: over })
      p.toggleAgree()
      mocks.request.mockClear()
      await p.onSubmit()
      expect(lastToast()).toBe(msg)
      expect(mocks.request).not.toHaveBeenCalled()
    }
  })

  it('wxml 输入框 maxlength 与后端 leadMaxName / leadMaxCompany / leadMaxNeed 一致', () => {
    const wxml = readFileSync(join(HERE, '../pages/lead/lead.wxml'), 'utf8')
    expect(wxml).toContain('maxlength="40"')
    expect(wxml).toContain('maxlength="80"')
    expect(wxml).toContain('maxlength="500"')
  })

  it('提交携带 visitor / sessionId / staffId / consent 与白名单来源', async () => {
    const p = await loadPage(42)
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadId: 1, revokeToken: 'tok-1' } })

    await p.onSubmit()
    await flush()

    const [method, path, body] = mocks.request.mock.calls[0]
    expect(method).toBe('POST')
    expect(path).toBe('/api/lead')
    expect(body).toMatchObject({
      staffId: 42,
      name: '张伟',
      phone: '13800138000',
      need: '想了解报价',
      company: '',
      source: 'scan',
      visitor: mocks.visitor,
      sessionId: mocks.sessionId,
      consent: true,
    })
    expect(['scan', 'share_card', 'search', 'poster', 'company', 'unknown', 'other']).toContain(body.source)
  })

  it('从企业入口进入门户页留资时保留 company 来源，不被降为 unknown', async () => {
    mocks.source = 'company'
    const p = await loadPage()
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadId: 1, revokeToken: 'tok-1' } })

    await p.onSubmit()
    await flush()

    expect(mocks.request.mock.calls[0][2].source).toBe('company')
  })

  it('来源不在白名单时归 unknown，不让后端归一逻辑悄悄改写', async () => {
    mocks.source = 'not-a-source'
    const p = await loadPage()
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadId: 1, revokeToken: 'tok-1' } })

    await p.onSubmit()
    await flush()

    expect(mocks.request.mock.calls[0][2].source).toBe('unknown')
  })

  it('staffId 非法：提示并返回，不发请求', async () => {
    const p = await loadPage('abc')
    fill(p)
    p.toggleAgree()

    await p.onSubmit()

    expect(lastToast()).toContain('名片信息有误')
    expect(mocks.request).not.toHaveBeenCalled()
  })
})

describe('lead 页撤回凭据与撤回', () => {
  it('提交成功保存 token 到本机并进入成功态，重新进页面仍可撤回', async () => {
    const p = await submitOk()

    expect(storage.get('wc_lead_revoke_token')).toBe('tok-123')
    expect(storage.get('wc_lead_revoke_staff')).toBe('staff:42')
    expect(p.data.done).toBe(true)
    expect(p.data.token).toBe('tok-123')
    expect(p.data.restored).toBe(false)
    // 成功态给撤回入口（源码守门：纯逻辑桩渲染不到 WXML）
    const wxml = readFileSync(join(HERE, '../pages/lead/lead.wxml'), 'utf8')
    expect(wxml).toContain('撤回留资并删除信息')

    vi.resetModules()
    installPageCapture()
    await import('../pages/lead/lead')
    const again = makeInstance(capturedPage())
    again.onLoad({ staffId: 42 })
    // 只把 token 读回内存不算数：不切成功态，撤回按钮就不在页面上，
    // 隐私政策承诺的「本机保留的撤回入口」等于没兑现。
    expect(again.data.done).toBe(true)
    expect(again.data.restored).toBe(true)
    expect(again.data.token).toBe('tok-123')
  })

  it('换一位名片主人：旧凭据不把表单顶成成功态', async () => {
    storage.set('wc_lead_revoke_token', 'tok-123')
    storage.set('wc_lead_revoke_staff', 42)
    const p = await loadPage(99)
    // 访客要给另一位员工留资，看到「你已留过联系方式」会以为留错了人。
    expect(p.data.done).toBe(false)
    expect(p.data.token).toBe('')
    expect(p.data.restored).toBe(false)
  })

  it('撤回二次确认取消：不发 DELETE，token 保留', async () => {
    const p = await submitOk()
    mocks.request.mockClear()
    wxStub.showModal.mockImplementationOnce((opt: any) => opt.success({ confirm: false }))

    await p.onRevoke()
    await flush()

    expect(mocks.request).not.toHaveBeenCalled()
    expect(storage.get('wc_lead_revoke_token')).toBe('tok-123')
    expect(p.data.done).toBe(true)
  })

  it('撤回二次确认同意：DELETE 带 token，成功清 Storage 并切回未提交态', async () => {
    const p = await submitOk()
    mocks.request.mockClear()
    mocks.request.mockResolvedValueOnce({ code: 0 })
    wxStub.showModal.mockImplementationOnce((opt: any) => opt.success({ confirm: true }))

    await p.onRevoke()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('DELETE', '/api/lead', { token: 'tok-123' })
    expect(storage.has('wc_lead_revoke_token')).toBe(false)
    expect(storage.has('wc_lead_revoke_staff')).toBe(false)
    expect(p.data.done).toBe(false)
    expect(p.data.token).toBe('')
  })

  it('撤回失败：提示且不删本机 token，可重试', async () => {
    const p = await submitOk()
    mocks.request.mockClear()
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '撤回链接无效或已使用' })
    wxStub.showModal.mockImplementationOnce((opt: any) => opt.success({ confirm: true }))

    await p.onRevoke()
    await flush()

    expect(lastToast()).toBe('撤回链接无效或已使用')
    expect(storage.get('wc_lead_revoke_token')).toBe('tok-123')
    expect(p.data.revoking).toBe(false)
  })

  it('撤回凭据写盘失败：留资仍算成功，但必须明说「本机没存下撤回入口」', async () => {
    // 存储写失败（隐私模式 / 容量满）时最容易犯的错是把成功提交说成失败，
    // 诱使访客重复提交；第二个错是装作凭据已保存，隐私承诺悄悄落空。
    wxStub.setStorageSync = vi.fn(() => { throw new Error('setStorageSync:fail') })
    const p = await loadPage()
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { revokeToken: 'tok-123' } })

    await p.onSubmit()
    await flush()

    expect(p.data.done).toBe(true)
    expect(p.data.token).toBe('tok-123')
    expect(p.data.submitting).toBe(false)
    // 不能把已提交的成功说成失败：那会诱使访客再提交一次
    expect(wxStub.showToast).not.toHaveBeenCalled()
    expect(wxStub.showModal).toHaveBeenCalled()
    const opt = wxStub.showModal.mock.calls[0][0]
    expect(opt.title).toBe('留资已提交')
    expect(opt.content).toContain('本机未能保存撤回入口')
    expect(opt.content).toContain('关闭小程序后该入口可能消失')

    // 本次会话内 token 还在内存：撤回按钮必须真的能用，不能只是嘴上说
    mocks.request.mockClear()
    mocks.request.mockResolvedValueOnce({ code: 0 })
    wxStub.showModal.mockImplementationOnce((o: any) => o.success({ confirm: true }))
    await p.onRevoke()
    await flush()
    expect(mocks.request).toHaveBeenCalledWith('DELETE', '/api/lead', { token: 'tok-123' })
  })

  it('两把写入只成功一把：清掉半写入，不让下一位名片主人误进成功态', async () => {
    // readRevoke 把空承接方当「任意对象」。只写进 token 不写承接方，
    // 下一位访客扫另一位员工的码，会被顶成「你已留过联系方式」。
    wxStub.setStorageSync = vi.fn((k: string) => {
      if (k === 'wc_lead_revoke_staff') throw new Error('setStorageSync:fail')
      storage.set(k, 'tok-123')
    })
    const p = await loadPage()
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { revokeToken: 'tok-123' } })

    await p.onSubmit()
    await flush()

    expect(storage.has('wc_lead_revoke_token')).toBe(false)
    expect(storage.has('wc_lead_revoke_staff')).toBe(false)
    expect(p.data.done).toBe(true)
    expect(wxStub.showModal).toHaveBeenCalled()
  })

  it('源码守门：saveRevoke 写盘失败必须上报，禁止空 catch', () => {
    const ts = readFileSync(join(HERE, '../pages/lead/lead.ts'), 'utf8')
    const m = /(function saveRevoke\([\s\S]*?\n\})/.exec(ts)
    expect(m, 'lead.ts 里找不到 saveRevoke').toBeTruthy()
    // 写盘结果必须回给调用方
    expect(m![1]).toContain(': boolean')
    expect(m![1]).toContain('return false')
    // setStorageSync 不许空 catch 吞掉
    expect(m![1]).not.toMatch(/catch\s*\{\s*\}/)
    expect(m![1]).toContain('clearRevoke()', '半写入必须清掉')
    expect(ts).toContain('const saved = saveRevoke(')
    expect(ts).toContain('if (!saved)')
    expect(ts).toContain('wx.showModal({')
    expect(ts).toContain('本机未能保存撤回入口')
  })
})

describe('入口与合规文案', () => {
  // 底栏是固定两键（拨号 / 存通讯录）：高度、按钮 flex:1 均分与页面底部避让
  // 都按两键设计，塞第三个按钮会把两键挤成三份、也破坏设计稿的节奏。
  // 这条守的是「以后又有人往底栏加东西」。
  it('底栏只有「拨号 / 存通讯录」两键，没有第三个元素', async () => {
    const wxml = readFileSync(join(HERE, '../components/action-bar/index.wxml'), 'utf8')
    expect((wxml.match(/class="ab-btn/g) || []).length).toBe(2)
    expect(wxml).not.toContain('onLead')

    let opts: any
    vi.stubGlobal('Component', (o: any) => { opts = o })
    await import('../components/action-bar/index')
    expect(Object.keys(opts.methods)).not.toContain('onLead')
  })

  it('留资入口在名片页内容流末尾（不是固定底栏），点击进 lead 页并带 staffId', () => {
    const wxml = readFileSync(join(HERE, '../pages/index/index.wxml'), 'utf8')
    expect(wxml).toContain('class="section mp-lead-entry"')
    expect(wxml).toContain('bindtap="goLead"')
    // 位置：在首页板块循环（含业务服务）之后、action-bar 之前
    expect(wxml.indexOf('mp-lead-entry')).toBeGreaterThan(wxml.indexOf("item === 'service'"))
    expect(wxml.indexOf('mp-lead-entry')).toBeLessThan(wxml.indexOf('<action-bar'))

    // 行为：goLead 跳到留资页并带 staffId（决定线索归属哪家企业的哪位员工）
    const ts = readFileSync(join(HERE, '../pages/index/index.ts'), 'utf8')
    const m = /goLead\(\)\s*\{([\s\S]*?)\n  \}/.exec(ts)
    expect(m, 'index.ts 里找不到 goLead 方法').toBeTruthy()
    expect(m![1]).toContain('/pages/lead/lead?')
    expect(m![1]).toContain("'staffId='")
    // 姓名 / 职位一起带过去：留资页要说明「联系方式将发送给谁」，
    // 否则「我会尽快联系您」的「我」在页面上没有指代。
    expect(m![1]).toContain('owner=')
    expect(m![1]).toContain('title=')
  })

  it('隐私政策新增撤回后删除的说明', () => {
    const wxml = readFileSync(join(HERE, '../pages/privacy/privacy.wxml'), 'utf8')
    expect(wxml).toContain('主动留下的联系方式')
    expect(wxml).toContain('用于企业跟进你留下的咨询')
    expect(wxml).toContain('留资后可在本机保留的撤回入口立即删除留资信息')
    expect(wxml).toContain('撤回后删除')
  })

  it('app.json 在名片首页之后注册了 lead 页', () => {
    const app = JSON.parse(readFileSync(join(HERE, '../app.json'), 'utf8'))
    expect(app.pages).toContain('pages/lead/lead')
    expect(app.pages.indexOf('pages/lead/lead')).toBe(app.pages.indexOf('pages/index/index') + 1)
  })
})

describe('留资页名片主人提示', () => {
  it('带 owner / title 时解码后落到 data，缺省时留空', async () => {
    await import('../pages/lead/lead')
    const p = makeInstance(capturedPage())
    p.onLoad({
      staffId: 42,
      owner: encodeURIComponent('张三'),
      title: encodeURIComponent('工程师'),
    })
    expect(p.data.ownerName).toBe('张三')
    expect(p.data.ownerTitle).toBe('工程师')

    // 旧链接 / 直接进入：不猜、不额外请求，整行不渲染
    vi.resetModules()
    installPageCapture()
    await import('../pages/lead/lead')
    const p2 = makeInstance(capturedPage())
    p2.onLoad({ staffId: 42 })
    expect(p2.data.ownerName).toBe('')
    expect(p2.data.ownerTitle).toBe('')
  })

  // 空值时如果照渲染，页面会出现一句孤零零的「联系方式将发送给」——
  // 比不显示更让人困惑。
  it('WXML 整行挂在 ownerName 上，且文案说明信息发给谁', () => {
    const wxml = readFileSync(join(HERE, '../pages/lead/lead.wxml'), 'utf8')
    expect(wxml).toMatch(/class="lead-owner" wx:if="\{\{ownerName\}\}"/)
    expect(wxml).toContain('联系方式将发送给')
  })
})

// 0124：企业门户页可配置「发给管理员 / 指定员工」。发给管理员时线索 staffId=0、
// 只进管理员待办；端上必须凭 companyId 提交，且撤回凭据按承接方隔离。
describe('门户页发给管理员的留资', () => {
  async function loadAdmin(options: any = { target: 'admin', companyId: 101 }) {
    await import('../pages/lead/lead')
    const p = makeInstance(capturedPage())
    p.onLoad(options)
    return p
  }

  it('凭 target=admin + companyId 进入，提示发给企业管理员，不带 staffId', async () => {
    const p = await loadAdmin()
    expect(p.data.target).toBe('admin')
    expect(p.data.companyId).toBe(101)
    expect(p.data.staffId).toBe(0)
    expect(p.data.ownerKey).toBe('admin:101')
    expect(p.data.ownerName).toBe('企业管理员')
    fill(p)
    p.toggleAgree()
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadId: 10, revokeToken: 'tok-admin' } })
    await p.onSubmit()
    await flush()
    expect(mocks.request.mock.calls[0][2]).toMatchObject({
      target: 'admin', companyId: 101, consent: true,
    })
    expect(mocks.request.mock.calls[0][2].staffId).toBeUndefined()
    expect(storage.get('wc_lead_revoke_staff')).toBe('admin:101')
  })

  it('admin 缺少 companyId 或混入 staffId：提示并返回，不发请求', async () => {
    for (const opts of [{ target: 'admin' }, { target: 'admin', companyId: 101, staffId: 7 }]) {
      vi.resetModules()
      installPageCapture()
      const p = await loadAdmin(opts)
      fill(p)
      p.toggleAgree()
      expect(lastToast()).toContain('名片信息有误')
      await p.onSubmit()
      expect(mocks.request).not.toHaveBeenCalled()
    }
  })

  it('撤回凭据按承接方隔离：同企业恢复成功态，换企业 / 换员工填新表', async () => {
    storage.set('wc_lead_revoke_token', 'tok-admin')
    storage.set('wc_lead_revoke_staff', 'admin:101')
    const same = await loadAdmin()
    expect(same.data.done).toBe(true)
    expect(same.data.restored).toBe(true)

    vi.resetModules()
    installPageCapture()
    const otherCompany = await loadAdmin({ target: 'admin', companyId: 202 })
    expect(otherCompany.data.done).toBe(false)
    expect(otherCompany.data.token).toBe('')

    vi.resetModules()
    installPageCapture()
    const staff = await loadPage(42)
    expect(staff.data.done).toBe(false)
  })

  it('老版本纯数字撤回凭据按 staff:<n> 归一，不丢本机撤回入口', async () => {
    storage.set('wc_lead_revoke_token', 'tok-old')
    storage.set('wc_lead_revoke_staff', 42)
    const p = await loadPage(42)
    expect(p.data.done).toBe(true)
    expect(p.data.restored).toBe(true)
    expect(p.data.ownerKey).toBe('staff:42')
  })

  it('表单与成功态都显形承接方，且不写死「这位名片主人」', async () => {
    const wxml = readFileSync(join(HERE, '../pages/lead/lead.wxml'), 'utf8')
    expect(wxml).toContain('联系方式将发送给')
    expect(wxml).toContain("信息已提交给' + (ownerName || '企业')")
    expect(wxml).not.toContain('信息已提交给这位名片主人')

    const p = await loadAdmin()
    expect(p.data.ownerName).toBe('企业管理员')
    expect(p.data.done).toBe(false)

    vi.resetModules()
    installPageCapture()
    await import('../pages/lead/lead')
    const staff = makeInstance(capturedPage())
    staff.onLoad({ staffId: 42, owner: encodeURIComponent('葛春磊'), title: encodeURIComponent('总经理') })
    expect(staff.data.ownerName).toBe('葛春磊')
    expect(staff.data.ownerTitle).toBe('总经理')
  })
})

// 0072：后台「小程序设置 → 名片页面样式」新增的两项——留资入口是否显示、
// 对访客的时限承诺天数。守的是「配置存了但端上没生效」与「文案比不承诺更劝退」：
//   - 入口开关缺省是「显示」，用 === true 判断会在旧后端下把获客通道整个藏掉；
//   - 承诺天数是 0~30 的对外话术，越界 / 脏值不能原样写到访客脸上。
describe('留资入口开关与时限承诺（0072）', () => {
  it('名片页留资入口挂在 showLeadEntry 上，且缺省为显示', () => {
    const wxml = readFileSync(join(HERE, '../pages/index/index.wxml'), 'utf8')
    expect(wxml).toMatch(/wx:if="\{\{showLeadEntry\}\}"[^>]*class="section mp-lead-entry"/)

    const ts = readFileSync(join(HERE, '../pages/index/index.ts'), 'utf8')
    // 缺省 true 的开关必须用 !== false 判断：=== true 会让「旧后端没这个字段」
    // 和「后台关掉了」变成同一件事。
    expect(ts).toContain('showLeadEntry: true')
    expect(ts).toContain('layout.showLeadEntry !== false')
    expect(ts).not.toMatch(/showLeadEntry\s*=\s*layout\.showLeadEntry\s*===\s*true/)
  })

  it('承诺天数 0 = 只说尽快；N = 说 N 天内', async () => {
    await import('../pages/lead/lead')
    const p = makeInstance(capturedPage())
    p.onLoad({ staffId: 42 })
    expect(p.data.promiseText).toBe('我会尽快联系您')

    vi.resetModules()
    installPageCapture()
    await import('../pages/lead/lead')
    const p2 = makeInstance(capturedPage())
    p2.onLoad({ staffId: 42, promise: '5' })
    expect(p2.data.promiseText).toBe('我会在 5 天内联系您')
  })

  // 这个数字直接变成「我会在 999 天内联系您」，比不承诺更劝退，而且看起来是官方口径。
  it('越界 / 脏的承诺天数一律钳到 0~30，不原样上屏', async () => {
    const cases: Array<[any, string]> = [
      ['999', '我会在 30 天内联系您'],
      ['-3', '我会尽快联系您'],
      ['abc', '我会尽快联系您'],
      ['', '我会尽快联系您'],
      [undefined, '我会尽快联系您'],
      ['3.7', '我会在 3 天内联系您'],
    ]
    for (const [promise, expected] of cases) {
      vi.resetModules()
      installPageCapture()
      await import('../pages/lead/lead')
      const p = makeInstance(capturedPage())
      p.onLoad({ staffId: 42, promise })
      expect(p.data.promiseText, `promise=${String(promise)}`).toBe(expected)
    }
  })

  it('留资页表单副标题与成功态标题共用 promiseText，不再写死「尽快」', () => {
    const wxml = readFileSync(join(HERE, '../pages/lead/lead.wxml'), 'utf8')
    expect(wxml).toContain('留下需求，{{promiseText}}。')
    expect(wxml).toContain("'已提交，' + promiseText")
    // 恢复态不重复承诺：那是上一次提交的回执，不是这次的新承诺
    expect(wxml).toContain('{{restored ? \'你已留过联系方式\'')
  })

  // 真机截图「提交联系方式」文字下沉：button 默认 padding + line-height 会把字顶偏，
  // 靠 line-height 撑高不可靠，必须 flex 双向居中。
  it('提交按钮文字用 flex 垂直居中，不靠 line-height 撑高', () => {
    const wxss = readFileSync(join(HERE, '../pages/lead/lead.wxss'), 'utf8')
    const block = /\.lead-submit\s*\{([^}]*)\}/.exec(wxss)
    expect(block, 'lead.wxss 里找不到 .lead-submit').toBeTruthy()
    expect(block![1]).toContain('display: flex')
    expect(block![1]).toContain('align-items: center')
    expect(block![1]).toContain('justify-content: center')
    expect(block![1]).not.toMatch(/line-height:\s*88rpx/)
  })

  it('名片页把承诺天数透传给留资页（留资页拿不到 home-layout）', () => {
    const ts = readFileSync(join(HERE, '../pages/index/index.ts'), 'utf8')
    const m = /goLead\(\)\s*\{([\s\S]*?)\n  \}/.exec(ts)
    expect(m, 'index.ts 里找不到 goLead 方法').toBeTruthy()
    expect(m![1]).toContain("'promise='")
    // 0 不传：留资页缺省就是「尽快」，不必多一个冗余参数
    expect(m![1]).toMatch(/if \(days > 0\)/)
  })
})
