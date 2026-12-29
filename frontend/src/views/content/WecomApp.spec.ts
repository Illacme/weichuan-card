import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import WecomApp from './WecomApp.vue'

// 「定向提醒」页（0103 企微 → 0104 钉钉）：企业自建应用按 userid 定向触达。
// 钉住的关键约束：
//  1. 未配置时首次保存必须填全 CorpID/AppKey、AgentID/AgentId、Secret/AppSecret，格式错客户端先拦；
//  2. 已配置后凭据留空只提交 enabled，绝不把 secretMasked 当原文回填；
//  3. 成员映射只提交相对服务端发生变化的那几项，不整表覆盖，且按 provider 切列；
//  4. 测试发送带指定 userid，失败行内展示后端原因；解除绑定保留成员映射；
//  5. 首次拉取失败禁用保存，避免用空配置覆盖已有设置；
//  6. 切换钉钉厂商时字段文案、映射列与 provider 请求参数联动，未保存新凭据禁止测试。
const mocks = vi.hoisted(() => ({
  getWecomApp: vi.fn(),
  saveWecomApp: vi.fn(),
  deleteWecomApp: vi.fn(),
  testWecomApp: vi.fn(),
}))

vi.mock('@/api/wecomApp', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link', 'disabled', 'plain'],
  template: `<button class="el-button" :disabled="disabled" @click="$emit('click')"><slot /></button>`,
  emits: ['click'],
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'effect', 'size'],
  template: `<span class="el-tag" :data-type="type"><slot /></span>`,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type"><div class="alert-title">{{ title }}</div><slot /></div>`,
})
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'clearable', 'autocomplete'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :value="modelValue" :placeholder="placeholder" @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" :data-on="String(modelValue)" :disabled="disabled" @click="$emit('update:modelValue', !modelValue)"></button>`,
})

const EMPTY = {
  configured: false, enabled: false, provider: 'wecom', corpId: '', agentId: '', secretMasked: '',
  lastOkAt: null, lastError: '', lastErrorAt: null, companyId: 1, admins: [], employees: [],
}
const CONFIGURED = {
  ...EMPTY,
  configured: true, enabled: true, corpId: 'wwcorp123456', agentId: '1000002',
  secretMasked: 'app-****3456',
  admins: [{ id: 7, name: '王经理', wecomUserid: 'boss.wang', dingtalkUserid: 'ding.boss', feishuUserid: 'fs.boss', directedNotify: true }],
  employees: [
    { id: 11, name: '张三', wecomUserid: 'sales.zhang', dingtalkUserid: 'ding.zhang', feishuUserid: 'fs.zhang', directedNotify: true },
    { id: 12, name: '李四', wecomUserid: '', dingtalkUserid: '', feishuUserid: '', directedNotify: false },
  ],
}

function mountPage() {
  return mount(WecomApp, {
    global: {
      stubs: { ElCard, ElButton, ElTag, ElAlert, ElForm, ElFormItem, ElInput, ElSwitch },
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWecomApp.mockResolvedValue({ ...EMPTY })
  mocks.saveWecomApp.mockImplementation(async (p: any) => ({ ...CONFIGURED, ...p }))
  mocks.deleteWecomApp.mockResolvedValue({ ...EMPTY, admins: CONFIGURED.admins, employees: CONFIGURED.employees })
  mocks.testWecomApp.mockResolvedValue({ ...CONFIGURED })
})

describe('WecomApp 企微定向提醒', () => {
  it('未配置时首次保存必须填全凭据并校验格式', async () => {
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.text()).toContain('定向提醒')
    expect(w.text()).toContain('未配置')

    await w.vm.save()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('CorpID、AgentID 与 Secret')

    w.vm.corpInput = 'bad corp!'
    w.vm.agentInput = '1000002'
    w.vm.secretInput = 'app-secret-value-123456'
    await w.vm.save()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('CorpID 格式不正确')

    w.vm.corpInput = 'wwcorp123456'
    w.vm.agentInput = 'abc'
    await w.vm.save()
    expect(w.vm.formError).toContain('AgentID 必须是数字')

    w.vm.agentInput = '1000002'
    w.vm.secretInput = 'short'
    await w.vm.save()
    expect(w.vm.formError).toContain('Secret 长度')

    w.vm.secretInput = 'app-secret-value-123456'
    await w.vm.save()
    expect(mocks.saveWecomApp).toHaveBeenCalledWith({
      provider: 'wecom', enabled: true, corpId: 'wwcorp123456', agentId: '1000002', secret: 'app-secret-value-123456',
    })
    expect(w.vm.formError).toBe('')
  })

  it('已配置后凭据留空只提交 enabled，不把掩码回填成 secret', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.vm.secretInput).toBe('')
    expect(w.vm.corpInput).toBe('')
    expect(w.vm.agentInput).toBe('')

    w.vm.enabledInput = false
    await w.vm.save()
    expect(mocks.saveWecomApp).toHaveBeenCalledWith({ provider: 'wecom', enabled: false })
    expect(w.vm.cfg.secretMasked).toBe('app-****3456')
    expect(w.vm.secretInput).toBe('')
    expect(w.find('input[placeholder*="app-****3456"]').exists()).toBe(true)
  })

  it('成员映射只提交变更项，非法 userid 先被拦下', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))

    await w.vm.saveMappings()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(ElMessage.info).toHaveBeenCalled()

    w.vm.staffMap['12'] = 'bad userid'
    await w.vm.saveMappings()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('userid 只能包含')

    w.vm.staffMap['12'] = 'hr.li'
    w.vm.adminMap['7'] = ''
    await w.vm.saveMappings()
    expect(mocks.saveWecomApp).toHaveBeenCalledWith({
      provider: 'wecom',
      staffUserids: { '12': 'hr.li' },
      adminUserids: { '7': '' },
    })
  })

  it('测试发送带指定 userid；失败展示后端原因', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))

    w.vm.testUserid = 'tester.wecom'
    await w.vm.test()
    expect(mocks.testWecomApp).toHaveBeenCalledWith('tester.wecom')
    expect(ElMessage.success).toHaveBeenCalledWith('测试消息已发送，请查看企微应用消息')

    mocks.testWecomApp.mockRejectedValueOnce(new Error('通讯录可见范围'))
    await w.vm.test()
    expect(w.vm.formError).toContain('通讯录可见范围')
  })

  it('解除绑定保留映射；首次拉取失败禁用保存', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.remove()
    expect(mocks.deleteWecomApp).toHaveBeenCalled()
    expect(w.vm.cfg.configured).toBe(false)
    expect(w.vm.cfg.employees.map((e: any) => e.wecomUserid)).toEqual(['sales.zhang', ''])

    mocks.getWecomApp.mockRejectedValueOnce(new Error('网络异常'))
    await w.vm.load()
    await nextTick()
    expect(w.vm.loadOk).toBe(false)
    expect(w.text()).toContain('未加载成功')
    await w.vm.save()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
  })

  it('切换钉钉：文案与映射列联动，未保存新凭据禁止测试', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.vm.providerInput).toBe('wecom')
    expect(w.vm.staffMap['11']).toBe('sales.zhang')

    w.vm.switchProvider('dingtalk')
    await nextTick()
    expect(w.text()).toContain('AppKey')
    expect(w.text()).toContain('AppSecret')
    expect(w.vm.staffMap['11']).toBe('ding.zhang')
    expect(w.vm.adminMap['7']).toBe('ding.boss')
    expect(w.vm.switchHint).toContain('切换为钉钉企业内部应用')

    await w.vm.test()
    expect(mocks.testWecomApp).not.toHaveBeenCalled()
    await w.vm.save()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('AppKey、AgentId 与 AppSecret')

    w.vm.corpInput = 'dingappkey12345678'
    w.vm.agentInput = '3000003'
    w.vm.secretInput = 'ding-app-secret-789012'
    await w.vm.save()
    expect(mocks.saveWecomApp).toHaveBeenCalledWith({
      provider: 'dingtalk', enabled: true,
      corpId: 'dingappkey12345678', agentId: '3000003', secret: 'ding-app-secret-789012',
    })

    w.vm.staffMap['12'] = 'ding.li'
    await w.vm.saveMappings()
    expect(mocks.saveWecomApp).toHaveBeenLastCalledWith({
      provider: 'dingtalk', staffUserids: { '12': 'ding.li' }, adminUserids: {},
    })
  })

  it('切换飞书：只有 App ID / App Secret 两件套，隐藏 AgentId，映射走 feishuUserid', async () => {
    mocks.getWecomApp.mockResolvedValue({ ...CONFIGURED })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))

    w.vm.switchProvider('feishu')
    await nextTick()
    expect(w.text()).toContain('App ID')
    expect(w.text()).toContain('App Secret')
    expect(w.text()).not.toContain('AgentID')
    expect(w.vm.staffMap['11']).toBe('fs.zhang')
    expect(w.vm.adminMap['7']).toBe('fs.boss')
    expect(w.vm.switchHint).toContain('切换为飞书自建应用')
    expect(w.vm.switchHint).toContain('App ID 与 App Secret')

    await w.vm.test()
    expect(mocks.testWecomApp).not.toHaveBeenCalled()
    await w.vm.save()
    expect(mocks.saveWecomApp).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('App ID 与 App Secret')

    w.vm.corpInput = 'cli_a1b2c3d4e5f6g7h8'
    w.vm.secretInput = 'feishu-app-secret-123456'
    await w.vm.save()
    expect(mocks.saveWecomApp).toHaveBeenCalledWith({
      provider: 'feishu', enabled: true,
      corpId: 'cli_a1b2c3d4e5f6g7h8', secret: 'feishu-app-secret-123456',
    })

    w.vm.staffMap['12'] = 'fs.li'
    await w.vm.saveMappings()
    expect(mocks.saveWecomApp).toHaveBeenLastCalledWith({
      provider: 'feishu', staffUserids: { '12': 'fs.li' }, adminUserids: {},
    })
  })

  it('飞书已配置时显示 App ID 且不拼接 AgentId；测试成功文案指向飞书', async () => {
    mocks.getWecomApp.mockResolvedValue({
      ...CONFIGURED,
      provider: 'feishu', corpId: 'cli_a1b2c3d4e5f6g7h8', agentId: '',
      secretMasked: 'feis****3456',
    })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.text()).toContain('cli_a1b2c3d4e5f6g7h8')
    expect(w.text()).not.toContain('cli_a1b2c3d4e5f6g7h8 /')

    w.vm.testUserid = 'fs.tester'
    mocks.testWecomApp.mockResolvedValueOnce({
      ...CONFIGURED,
      provider: 'feishu', corpId: 'cli_a1b2c3d4e5f6g7h8', agentId: '',
      secretMasked: 'feis****3456',
    })
    await w.vm.test()
    expect(mocks.testWecomApp).toHaveBeenCalledWith('fs.tester')
    expect(ElMessage.success).toHaveBeenCalledWith('测试消息已发送，请查看飞书消息')
  })
})
