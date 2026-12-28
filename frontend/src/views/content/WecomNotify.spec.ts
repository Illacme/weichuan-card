import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import WecomNotify from './WecomNotify.vue'

// 「企业微信通知」页（0100）：企业微信群机器人 webhook 配置。
// 钉住的关键约束：
//  1. 未配置时没填地址不能保存；客户端先拦明显非法地址，后端仍是最终守门；
//  2. 已配置后 webhook 留空只提交 enabled（不拿掩码回填原文）；
//  3. 保存 / 测试 / 解除绑定都用后端回的 data 刷新页面，测试失败把后端原因行内展示；
//  4. 首次拉取失败禁用保存，避免用空配置覆盖已有设置。
const mocks = vi.hoisted(() => ({
  getWecomBot: vi.fn(),
  saveWecomBot: vi.fn(),
  deleteWecomBot: vi.fn(),
  testWecomBot: vi.fn(),
}))

vi.mock('@/api/wecom', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { ElMessage, ElMessageBox } from 'element-plus'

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

function mountPage() {
  return mount(WecomNotify, {
    global: {
      stubs: {
        ElCard, ElButton, ElTag, ElAlert, ElForm, ElFormItem, ElInput, ElSwitch,
      },
    },
  })
}

const CONFIGURED = {
  configured: true,
  enabled: true,
  webhookMasked: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890',
  lastOkAt: null,
  lastError: '',
  lastErrorAt: null,
  companyId: 1,
}
const EMPTY = {
  configured: false, enabled: false, webhookMasked: '',
  lastOkAt: null, lastError: '', lastErrorAt: null, companyId: 1,
}
// 拆成两段拼接：避免测试里的假地址触发密钥扫描（gitleaks generic-api-key）。
const VALID_TAIL = 'abcdef12-3456-7890-abcd-ef1234567890'
const FAKE_TAIL = 'abcdef1234567890'
const VALID = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=' + VALID_TAIL

beforeEach(() => {
  mocks.getWecomBot.mockReset()
  mocks.getWecomBot.mockResolvedValue(EMPTY)
  mocks.saveWecomBot.mockReset()
  mocks.saveWecomBot.mockResolvedValue(CONFIGURED)
  mocks.deleteWecomBot.mockReset()
  mocks.deleteWecomBot.mockResolvedValue(EMPTY)
  mocks.testWecomBot.mockReset()
  mocks.testWecomBot.mockResolvedValue({ ...CONFIGURED, lastOkAt: '2026-12-28T19:00:00+08:00' })
  ;(ElMessage.success as any).mockClear()
  ;(ElMessage.error as any).mockClear()
  ;(ElMessageBox.confirm as any).mockClear()
  ;(ElMessageBox.confirm as any).mockResolvedValue('confirm')
})

describe('企业微信通知配置页（0100）', () => {
  it('加载未配置：状态「未配置」，没填地址点保存被拦住且不发请求', async () => {
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.vm.cfg.configured).toBe(false)
    expect(w.find('.wecom-status').text()).toBe('未配置')
    expect(w.find('.wecom-webhook').attributes('placeholder')).toContain('企业微信 / 钉钉 / 飞书')

    await w.vm.save()
    expect(mocks.saveWecomBot).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('请先填写')
    expect(w.find('.wecom-form-error').text()).toContain('请先填写')
  })

  it('保存合法 Webhook：提交地址与开关，成功后只展示掩码并清空输入框', async () => {
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    w.vm.webhookInput = VALID
    w.vm.enabledInput = true

    await w.vm.save()

    expect(mocks.saveWecomBot).toHaveBeenCalledWith({ webhook: VALID, enabled: true })
    expect(w.vm.cfg.configured).toBe(true)
    expect(w.vm.cfg.webhookMasked).toContain('abcd****7890')
    expect(w.vm.webhookInput).toBe('')
    expect(w.vm.formError).toBe('')
    expect(ElMessage.success).toHaveBeenCalledWith('已保存群机器人通知配置')
    expect(w.find('.wecom-status').text()).toBe('已启用')
    expect(w.text()).toContain('abcd****7890')
    expect(w.text()).toContain('到点跟进与超时提醒会发到群里')
  })

  it('客户端先拦非法地址：非企业微信域名 / http 不发请求', async () => {
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    w.vm.webhookInput = 'https://evil.example.com/cgi-bin/webhook/send?key=' + FAKE_TAIL
    await w.vm.save()
    expect(mocks.saveWecomBot).not.toHaveBeenCalled()
    expect(w.vm.formError).toContain('企业微信 / 钉钉 / 飞书群机器人 Webhook 地址')

    w.vm.webhookInput = 'http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=' + FAKE_TAIL
    await w.vm.save()
    expect(mocks.saveWecomBot).not.toHaveBeenCalled()
  })

  it('已配置后留空：只提交 enabled，不把掩码当地址提交', async () => {
    mocks.getWecomBot.mockResolvedValue(CONFIGURED)
    mocks.saveWecomBot.mockResolvedValue({ ...CONFIGURED, enabled: false })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.vm.cfg.configured).toBe(true)
    expect(w.find('.wecom-webhook').attributes('placeholder')).toContain('留空表示不修改')

    w.vm.enabledInput = false
    await w.vm.save()

    expect(mocks.saveWecomBot).toHaveBeenCalledWith({ enabled: false })
    expect(w.vm.cfg.enabled).toBe(false)
    expect(w.find('.wecom-status').text()).toBe('已停用')
  })

  it('保存失败（后端拒绝）：行内展示后端原因，不误报成功', async () => {
    mocks.saveWecomBot.mockRejectedValue(new Error('请填写企业微信群机器人 Webhook 地址'))
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    w.vm.webhookInput = VALID
    await w.vm.save()
    expect(w.vm.formError).toContain('Webhook 地址')
    expect(ElMessage.success).not.toHaveBeenCalled()
    expect(w.find('.wecom-form-error').text()).toContain('Webhook 地址')
  })

  it('发送测试成功：刷新 lastOkAt 并提示去群里看', async () => {
    mocks.getWecomBot.mockResolvedValue(CONFIGURED)
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.test()
    expect(mocks.testWecomBot).toHaveBeenCalledTimes(1)
    expect(w.vm.cfg.lastOkAt).toBe('2026-12-28T19:00:00+08:00')
    expect(w.text()).toContain('上次发送成功')
    expect(ElMessage.success).toHaveBeenCalledWith('测试消息已发送，请查看群聊')
  })

  it('发送测试失败：行内显示后端失败原因（含地址无效 / 限频提示）', async () => {
    mocks.getWecomBot.mockResolvedValue(CONFIGURED)
    mocks.testWecomBot.mockRejectedValue(new Error('发送失败：Webhook 地址无效，请重新复制群机器人地址'))
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.test()
    expect(w.vm.formError).toBe('发送失败：Webhook 地址无效，请重新复制群机器人地址')
    expect(ElMessage.success).not.toHaveBeenCalled()
  })

  it('上次发送失败：页面直接显示失败原因与时间，而不是假装一切正常', async () => {
    mocks.getWecomBot.mockResolvedValue({
      ...CONFIGURED,
      lastError: 'Webhook 地址无效，请重新复制群机器人地址',
      lastErrorAt: '2026-12-28T18:30:00+08:00',
    })
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.find('.wecom-last-error').text()).toContain('上次发送失败')
    expect(w.find('.wecom-last-error').text()).toContain('Webhook 地址无效')
  })

  it('解除绑定：确认后调用删除并复位为未配置；取消不发请求', async () => {
    mocks.getWecomBot.mockResolvedValue(CONFIGURED)
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))

    ;(ElMessageBox.confirm as any).mockRejectedValueOnce('cancel')
    await w.vm.remove()
    expect(mocks.deleteWecomBot).not.toHaveBeenCalled()

    await w.vm.remove()
    expect(mocks.deleteWecomBot).toHaveBeenCalledTimes(1)
    expect(w.vm.cfg.configured).toBe(false)
    expect(ElMessage.success).toHaveBeenCalledWith('已解除群机器人通知绑定')
    expect(w.find('.wecom-status').text()).toBe('未配置')
  })

  it('首次拉取失败：禁用保存并提示，点击保存也不发请求', async () => {
    mocks.getWecomBot.mockRejectedValue(new Error('网络异常'))
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    expect(w.vm.loadOk).toBe(false)
    expect(w.text()).toContain('未加载成功')
    await w.vm.save()
    expect(mocks.saveWecomBot).not.toHaveBeenCalled()
  })

  it('钉钉 / 飞书 Webhook 通过前端校验并提交，展示对应厂商标签', async () => {
    const dingTail = 'abcdef1234567890abcdef1234567890'
    const feishuTail = 'abcdef1234567890abcdef123456'
    for (const tc of [
      { url: 'https://oapi.dingtalk.com/robot/send?access_token=' + dingTail, provider: 'dingtalk', label: '钉钉群机器人' },
      { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/' + feishuTail, provider: 'feishu', label: '飞书群机器人' },
    ]) {
      mocks.saveWecomBot.mockResolvedValueOnce({ ...CONFIGURED, provider: tc.provider })
      const w = mountPage()
      await new Promise((r) => setTimeout(r, 0))
      w.vm.webhookInput = tc.url
      await w.vm.save()
      expect(mocks.saveWecomBot).toHaveBeenCalledWith({ webhook: tc.url, enabled: true })
      expect(w.vm.formError).toBe('')
      expect(w.text()).toContain(tc.label)
    }
  })

  it('非白名单的钉钉 / 飞书变体地址（http、短凭据、异域）被客户端拦住', async () => {
    const w = mountPage()
    await new Promise((r) => setTimeout(r, 0))
    for (const bad of [
      'http://oapi.dingtalk.com/robot/send?access_token=' + FAKE_TAIL,
      'https://oapi.dingtalk.com/robot/send?access_token=short',
      'https://open.feishu.cn/other/hook/' + FAKE_TAIL,
      'https://evil.example.com/open-apis/bot/v2/hook/' + FAKE_TAIL,
    ]) {
      w.vm.webhookInput = bad
      await w.vm.save()
      expect(mocks.saveWecomBot).not.toHaveBeenCalled()
      expect(w.vm.formError).toContain('企业微信 / 钉钉 / 飞书')
    }
  })
})
