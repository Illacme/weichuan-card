import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject } from 'vue'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import CompanyProfile from './CompanyProfile.vue'

// 公司简介页：视频来源五档 + 动态表单 + 存储能力探测。
// 这页的价值全在「按来源切换的字段」和「保存前的三道拦截」——
// 漏一条拦截就会存下一条永远播不出视频的配置，而界面上看不出任何异常。
const mocks = vi.hoisted(() => ({
  getCompanyProfile: vi.fn(async (): Promise<any> => ({
    id: 1,
    introText: '朗汇机电成立于 2003 年',
    videoSource: 'none',
    videoChannelId: '',
    videoFeedId: '',
    videoFeedToken: '',
    videoVid: '',
    videoUrl: '',
    videoFallbackUrl: false,
    videoBackupUrl: '',
    cover: '/uploads/cover.png',
  })),
  saveCompanyProfile: vi.fn(async (_payload: any) => ({ code: 0 })),
  probeVideoUrl: vi.fn(async (_url: string): Promise<any> => ({
    reachable: true,
    status: 200,
    contentType: 'video/mp4',
    contentLength: 1024,
    message: 'HTTP 200，地址可访问',
  })),
  getUploadCapability: vi.fn(async (): Promise<any> => ({
    driver: 'oss',
    presign: true,
    videoUpload: true,
    videoMaxMb: 200,
    reason: '',
  })),
  // 腾讯视频档默认不可用（部署未开 MP_TENCENT_VIDEO）：默认就该是「选不了 + 有原因」
  getVideoCapability: vi.fn(async (): Promise<any> => ({
    tencentVideo: false,
    tencentReason: '腾讯视频档未启用：请在「系统设置 → 功能开关」开启「腾讯视频档」',
  })),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElForm = defineComponent({
  name: 'ElForm',
  setup(_p, { slots }) {
    return () => h('form', { class: 'el-form' }, slots.default ? slots.default() : [])
  },
})
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  // 真实 Element Plus 里 label slot 会覆盖 label prop；桩也照这个规则来。
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'el-form-item' }, [
        h('label', {}, slots.label ? slots.label() : props.label),
        slots.default ? slots.default() : [],
      ])
  },
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'type', 'rows', 'disabled'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    :disabled="disabled"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<select class="el-select" :value="modelValue"
    @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
})
// disabled 不是声明的 prop，会落到 $attrs 上——正是「存储不支持时禁用上传档」的断言依据
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option :value="value" v-bind="$attrs">{{ label }}</option>`,
  inheritAttrs: true,
})
const ElCheckbox = defineComponent({
  name: 'ElCheckbox',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<label class="el-checkbox"><input type="checkbox" :checked="modelValue"
    @change="$emit('update:modelValue', $event.target.checked)" /><slot /></label>`,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'closable', 'showIcon'],
  template: `<div class="el-alert"><slot name="title" /></div>`,
})
// el-switch：腾讯视频档的「自动播放」开关。
// 插件 autoplay **默认 true**，所以这里既要做「默认关」的断言，也要做「打开后真提交」的断言。
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<div class="el-switch"><input type="checkbox" :checked="modelValue"
    @change="$emit('update:modelValue', $event.target.checked)" /></div>`,
})
// value / maxMB 都透到 DOM 上：本页最要命的两个 bug 都发生在「上传组件收到了什么」——
// ① 直链档的地址被当成「已上传的文件」回显出来；② 容量提示与真正的校验上限不同源。
// 只在页面上找得到组件是不够的，必须能读到它拿到的 props。
const UploadField = defineComponent({
  name: 'UploadField',
  props: ['modelValue', 'multiple', 'accept', 'listType', 'hideLibrary', 'maxMB', 'tip', 'libraryType'],
  emits: ['update:modelValue'],
  template: `<button class="upload-field" :data-tip="tip" :data-value="modelValue || ''"
    :data-max-mb="maxMB"
    @click="$emit('update:modelValue', '/uploads/new-cover.png')" />`,
})

// el-radio-group / el-radio：两处单选都用它——「自托管 MP4」档内部的
// 「上传 / 直链」，以及视频号档的「内嵌 / 跳转」。
// 子组件要能真的把选择写回父级，所以用 provide/inject 搭一条最小链路，
// 而不是只渲染两个不可点的 label（那样「选不了」的 bug 根本测不出来）。
// data-checked 暴露「哪个被选中」：播放方式必须断言默认落在 embed，
// 只断言两个选项都在，是测不出「默认值没归一、两个都没选中」的。
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(props, { slots, emit }) {
    provide('radioGroup', {
      pick: (v: string) => emit('update:modelValue', v),
      current: () => props.modelValue,
    })
    return () => h('div', { class: 'el-radio-group' }, slots.default ? slots.default() : [])
  },
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value'],
  inheritAttrs: false,
  setup(props, { slots, attrs }) {
    const g: any = inject('radioGroup')
    return () =>
      h(
        'label',
        {
          class: ['el-radio', attrs.disabled ? 'is-disabled' : ''],
          'data-value': props.value,
          'data-disabled': attrs.disabled ? '1' : '0',
          'data-checked': g && g.current && g.current() === props.value ? '1' : '0',
          onClick: () => {
            if (!attrs.disabled && g) g.pick(props.value)
          },
        },
        slots.default ? slots.default() : []
      )
  },
})

// FieldHelp 的说明放在 el-tooltip 的 content 插槽里。测试桩把插槽渲染进 DOM，
// 这样「默认不占版面」的分段说明依旧可被断言；真实界面里它在 hover / 点击后才出现。
const ElTooltip = defineComponent({
  name: 'ElTooltip',
  props: ['effect', 'visible', 'trigger', 'placement', 'popperClass'],
  emits: ['update:visible'],
  template: `<span class="el-tooltip"><slot name="content" /><slot /></span>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-tooltip': ElTooltip,
      'el-button': ElButton,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-input': ElInput,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-checkbox': ElCheckbox,
      'el-alert': ElAlert,
      'el-switch': ElSwitch,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      UploadField,
    },
    directives: { loading: {} },
  },
}

async function flush() {
  await nextTick()
  await nextTick()
  await nextTick()
}

async function mountPage(profile?: any, cap?: any, vcap?: any) {
  if (profile) mocks.getCompanyProfile.mockResolvedValueOnce(profile)
  if (cap) mocks.getUploadCapability.mockResolvedValueOnce(cap)
  if (vcap) mocks.getVideoCapability.mockResolvedValueOnce(vcap)
  const w = mount(CompanyProfile, mountOpts)
  await flush()
  return w
}

function byPlaceholder(w: any, placeholder: string) {
  const el = w.findAll('.el-input').find((i: any) => i.attributes('placeholder') === placeholder)
  if (!el) throw new Error(`找不到 placeholder=${placeholder} 的输入框`)
  return el
}

// 读组件收到的 modelValue，而不是 DOM 的 value：本页最容易出的错就是「两个地址
// 绑到了同一个槽」，DOM 上看着都有值，只有 props 能暴露它们其实指向同一个字段。
function inputModel(w: any, placeholder: string) {
  const c = w.findAllComponents(ElInput).find((i: any) => i.props('placeholder') === placeholder)
  if (!c) throw new Error(`找不到输入框 ${placeholder}`)
  return String(c.props('modelValue') || '')
}

function saveButton(w: any) {
  const btn = w.findAll('.el-button').find((b: any) => b.text() === '保存')
  if (!btn) throw new Error('找不到保存按钮')
  return btn
}

async function pickSource(w: any, value: string) {
  await w.find('.el-select').setValue(value)
  await flush()
}

// 「自托管 MP4」档内部的二选一（upload / url）
async function pickMp4Mode(w: any, value: string) {
  await w.find(`.el-radio[data-value="${value}"]`).trigger('click')
  await flush()
}

// 本页有两个 UploadField（视频 / 封面），用提示文案区分：视频那个带 mp4
function videoUpload(w: any) {
  const c = w
    .findAllComponents(UploadField)
    .find((x: any) => String(x.props('tip') || '').includes('mp4'))
  if (!c) throw new Error('找不到视频上传组件')
  return c
}

// 造一份「公司简介」接口返回：只关心视频这几个字段，其余给能过校验的最小值
function profile(videoSource: string, videoUrl: string) {
  return {
    id: 1,
    introText: '简介',
    videoSource,
    videoChannelId: '',
    videoFeedId: '',
    videoFeedToken: '',
    videoVid: '',
    videoUrl,
    videoFallbackUrl: false,
    videoBackupUrl: '',
    videoAutoplay: false,
    cover: '',
  }
}

describe('content/CompanyProfile', () => {
  beforeEach(() => {
    mocks.getCompanyProfile.mockClear()
    mocks.saveCompanyProfile.mockClear()
    mocks.probeVideoUrl.mockClear()
    mocks.getUploadCapability.mockClear()
    ;(ElMessage.success as any).mockClear()
    ;(ElMessage.warning as any).mockClear()
  })

  const VCAP_ON = { tencentVideo: true, tencentReason: '' }
  const VID_PLACEHOLDER = '如 n0041aa087e（腾讯视频播放页地址末段）'

  it('挂载即拉取简介与存储能力', async () => {
    const w = await mountPage()

    expect(mocks.getCompanyProfile).toHaveBeenCalledTimes(1)
    expect(mocks.getUploadCapability).toHaveBeenCalledTimes(1)
    expect(mocks.getVideoCapability).toHaveBeenCalledTimes(1)
    expect(byPlaceholder(w, '首页简介区文字').element.value).toBe('朗汇机电成立于 2003 年')
  })

  // 该列是后加的，历史行可能是空串：空串必须归一到 none，否则下拉显示空白
  it('videoSource 为空串时归一到「不展示视频」', async () => {
    const w = await mountPage({ ...(await mocks.getCompanyProfile()), videoSource: '' })

    expect((w.find('.el-select').element as HTMLSelectElement).value).toBe('none')
  })

  // 简介展示档位（大/中/小/关闭）已迁到「小程序设置 → 名片页面样式」页签，
  // 经 home-layout 端点读写；本页保存不再提交 introFontScale（后端指针部分更新，
  // 不传即不写），以免用缺省值冲掉样式页里客户选好的档位。相关断言在 HomeLayout.spec。

  it('视频号档：展开 channelId / feedId / feed-token 三项', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')

    expect(byPlaceholder(w, 'sph 开头，视频号助手首页可查看').exists()).toBe(true)
    expect(byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').exists()).toBe(true)
    expect(byPlaceholder(w, '跨主体才填：MP 平台开权限后移动端复制').exists()).toBe(true)
  })

  // ---- 视频号播放方式：内嵌播放 vs 跳转打开 ----
  //
  // 这两种是官方并列能力，差别不在「效果好坏」，而在「访客是否离开小程序」：
  // embed 用 <channel-video> 原位播放，redirect 用 wx.openChannelsActivity 跳视频号视频页。
  // 所以必须由客户显式选择，不能按 feedId / feed-token 自动切换。
  //
  // redirect 的硬前提：官方接口只认 finderUserName（视频号 ID）+ feedId，
  // feed-token 在那个接口里没有位置——缺字段时必须「选不了 + 说清缺什么」，
  // 否则客户会在真机上得到一次「点了没反应」。
  describe('视频号播放方式', () => {
    const CH_PH = 'sph 开头，视频号助手首页可查看'
    const FEED_PH = '视频号助手 → 动态管理 → 复制 feedId'
    const TOKEN_PH = '跨主体才填：MP 平台开权限后移动端复制'

    const channelsProfile = (extra: any = {}) => ({ ...profile('channels', ''), ...extra })
    const radio = (w: any, value: string) => w.find(`.el-radio[data-value="${value}"]`)
    // byPlaceholder 找不到就抛错，断言「不存在」必须自己扫一遍
    const hasInput = (w: any, ph: string) =>
      w.findAll('.el-input').some((i: any) => i.attributes('placeholder') === ph)

    // 历史行没有这一列（空串）：必须归一到 embed，否则单选组显示成「两个都没选中」，
    // 客户一保存就把库里的值改成了他没选过的那个
    it('历史行空串归一到内嵌播放，feed-token 照常可填', async () => {
      const w = await mountPage(channelsProfile({ videoFeedId: 'feed-1', videoChannelPlayMode: '' }))
      await flush()

      expect(radio(w, 'embed').attributes('data-checked')).toBe('1')
      expect(radio(w, 'redirect').attributes('data-checked')).toBe('0')
      expect(hasInput(w, TOKEN_PH)).toBe(true)
    })

    // 只有 feed-token 时跳转根本没参数可传：必须置灰并说明缺什么
    it('只有 feed-token：跳转项禁用，并说明缺 feedId', async () => {
      const w = await mountPage(channelsProfile({ videoFeedToken: 'token/abc' }))
      await flush()

      expect(radio(w, 'redirect').attributes('data-disabled')).toBe('1')
      expect(w.text()).toContain('补齐后「跳转打开」才可选')
      expect(w.text()).toContain('feedId')
    })

    // 补齐两项后必须真的能选：只做「缺字段时禁用」，禁用条件写错成恒真也测不出来。
    // 选中后 feed-token **置灰但不隐藏**：藏起来会让客户以为刚填的 token 被清空了，
    // 而它其实还在表单里、切回内嵌就又生效——「配置了什么」必须始终看得见。
    it('补齐视频号 ID 与 feedId 后可选跳转；选中后 feed-token 置灰但值仍可见', async () => {
      const w = await mountPage(
        channelsProfile({
          videoChannelId: 'sphABC',
          videoFeedId: 'feed-1',
          videoFeedToken: 'token/keepme',
        })
      )
      await flush()

      expect(radio(w, 'redirect').attributes('data-disabled')).toBe('0')

      await radio(w, 'redirect').trigger('click')
      await flush()

      expect(radio(w, 'redirect').attributes('data-checked')).toBe('1')
      // 仍在页面上（没被 v-if 藏掉），但已禁用，且原值保留
      expect(hasInput(w, TOKEN_PH)).toBe(true)
      const tokenInput = byPlaceholder(w, TOKEN_PH)
      expect(tokenInput.attributes('disabled')).toBeDefined()
      expect((tokenInput.element as HTMLInputElement).value).toBe('token/keepme')
    })

    // 顺序即依赖：ID（哪个号）→ feedId（哪一条）→ feed-token（同主体的替代）→ 播放方式（怎么播）。
    // 播放方式必须排在最后——选「跳转」硬性要求前两项，摆在前面就成了「先让你选、选完再说缺东西」。
    // 这条守门盯的是模板里的书写顺序，改回去必红。
    it('四个配置项按依赖顺序排列，播放方式在最后', () => {
      const sfc = readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), 'CompanyProfile.vue'),
        'utf8'
      )
      const anchors = [
        'label="视频号 ID"',
        'label="视频 feedId"',
        'label="feed-token"',
        'label="播放方式"',
      ]
      const idx = anchors.map((a) => {
        const i = sfc.indexOf(a)
        expect(i, `锚点 ${a} 不在模板里，顺序断言会空转`).toBeGreaterThan(-1)
        return i
      })
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
    })

    it('跳转模式随保存提交，且 feedId 与视频号 ID 一并带上', async () => {
      const w = await mountPage(
        channelsProfile({ videoChannelId: 'sphABC', videoFeedId: 'feed-1', videoChannelPlayMode: 'redirect' })
      )
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(ElMessage.warning).not.toHaveBeenCalled()
      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          videoSource: 'channels',
          videoChannelPlayMode: 'redirect',
          videoChannelId: 'sphABC',
          videoFeedId: 'feed-1',
        })
      )
    })

    // 单选项置灰拦不住「先选跳转、再清空 feedId」：保存前必须再拦一道，
    // 否则库里会留下一个点开就报错的配置（redirect 但缺 finderUserName/feedId）
    it('已选跳转但清空了 feedId：拦下且不提交', async () => {
      const w = await mountPage(
        channelsProfile({ videoChannelId: 'sphABC', videoFeedId: 'feed-1', videoChannelPlayMode: 'redirect' })
      )
      await flush()

      await byPlaceholder(w, FEED_PH).setValue('')
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(ElMessage.warning).toHaveBeenCalledWith('跳转播放需要同时填写feedId')
      expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
    })

    // 视频号 ID 是 redirect 的 finderUserName，单独缺它同样不能用跳转
    it('已选跳转但清空了视频号 ID：拦下且提示缺视频号 ID', async () => {
      const w = await mountPage(
        channelsProfile({ videoChannelId: 'sphABC', videoFeedId: 'feed-1', videoChannelPlayMode: 'redirect' })
      )
      await flush()

      await byPlaceholder(w, CH_PH).setValue('')
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(ElMessage.warning).toHaveBeenCalledWith('跳转播放需要同时填写视频号 ID')
      expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
    })

    // 兜底 MP4 在跳转档永远不会被触发（访客已离开小程序，视频由视频号页加载）。
    // 摆着这个开关 = 一个「配了也不生效」的入口，客户会以为已经兜住了。
    it('跳转档不显示兜底开关，并说明为什么没有', async () => {
      const w = await mountPage(
        channelsProfile({ videoChannelId: 'sphABC', videoFeedId: 'feed-1', videoChannelPlayMode: 'redirect' })
      )
      await flush()

      expect(w.find('.el-checkbox').exists()).toBe(false)
      expect(w.text()).toContain('不再提供兜底 MP4')
    })

    // 同一批数据改成内嵌后，兜底开关要回来：这是「按播放方式裁剪」，不是把兜底整体删掉
    it('改回内嵌播放后兜底开关恢复', async () => {
      const w = await mountPage(
        channelsProfile({ videoChannelId: 'sphABC', videoFeedId: 'feed-1', videoChannelPlayMode: 'redirect' })
      )
      await flush()
      expect(w.find('.el-checkbox').exists()).toBe(false)

      await radio(w, 'embed').trigger('click')
      await flush()

      expect(w.find('.el-checkbox').exists()).toBe(true)
    })
  })

  // upload 与 url 在小程序端是**同一个分支**（都渲染原生 <video src>），
  // 所以界面上合成一档「自托管 MP4」，内部再选「上传 / 直链」。
  // 这条钉的是默认落点：存储能力可用时默认走上传（客户最省事），
  // 并且把容量上限摆在明面上。
  it('自托管 MP4 档：默认落到上传，显示上传组件与容量提示', async () => {
    const w = await mountPage()
    await pickSource(w, 'mp4')

    const upload = w.findAll('.upload-field').find((u: any) => u.attributes('data-tip')?.includes('mp4'))
    expect(upload).toBeTruthy()
    expect(upload!.attributes('data-tip')).toContain('200MB')
  })

  // 存储不支持视频时「上传」必须点不动并给出原因，而不是让用户选完才发现传不了。
  // 同时**默认落到直链**：不能上传还默认选上传，等于一进页面就摆一个灰掉的选项。
  it('存储不支持视频：上传项禁用、给出原因，并默认落到直链', async () => {
    const w = await mountPage(undefined, {
      driver: 'local',
      presign: false,
      videoUpload: false,
      videoMaxMb: 0,
      reason: '本地存储不支持视频直传，请改用对象存储',
    })

    await pickSource(w, 'mp4')

    expect(w.find('.el-radio[data-value="upload"]').attributes('data-disabled')).toBe('1')
    expect(w.text()).toContain('本地存储不支持视频直传，请改用对象存储')
    expect(byPlaceholder(w, 'mp4 地址（http:// 或 https://）').exists()).toBe(true)
  })

  it('自托管 MP4 档 · 直链：显示 MP4 地址输入框', async () => {
    const w = await mountPage()
    await pickSource(w, 'mp4')
    await pickMp4Mode(w, 'url')

    expect(byPlaceholder(w, 'mp4 地址（http:// 或 https://）').exists()).toBe(true)
  })

  // 四种视频档都可能播不出来：视频号（feed-token 失效）、腾讯视频（vid 未过审）、
  // 自托管 MP4（CDN 证书失效 / 对象被删 / 域名欠费）。所以四档都给兜底配置，
  // 只有 none（本来就不展示视频）没有。两档文案要分开：地址槽不是同一个。
  it('四种视频档都有兜底开关，只有不展示视频档没有', async () => {
    const w = await mountPage()
    expect(w.find('.el-checkbox').exists()).toBe(false)

    await pickSource(w, 'channels')
    expect(w.find('.el-checkbox').exists()).toBe(true)
    expect(w.text()).toContain('主源播放失败时改用 MP4')

    await pickSource(w, 'tencent')
    expect(w.find('.el-checkbox').exists()).toBe(true)

    await pickSource(w, 'mp4')
    expect(w.find('.el-checkbox').exists()).toBe(true)
    expect(w.text()).toContain('主 MP4 加载失败时切换到备用地址')

    await pickMp4Mode(w, 'url')
    expect(w.find('.el-checkbox').exists()).toBe(true)
  })

  // ---- 保存前的三道拦截 ----

  it('视频号档两个标识都没填：拦下且不提交', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.warning).toHaveBeenCalledWith(
      '视频号档需要填写 feedId（同主体）或 feed-token（跨主体）'
    )
    expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
  })

  it('填了 feedId 即可通过校验', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')
    await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-123')
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledTimes(1)
    expect(mocks.saveCompanyProfile.mock.calls[0][0]).toMatchObject({
      videoSource: 'channels',
      videoFeedId: 'feed-123',
    })
  })

  it('外部直链档没填地址：拦下且不提交', async () => {
    const w = await mountPage()
    await pickSource(w, 'mp4')
    await pickMp4Mode(w, 'url')

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.warning).toHaveBeenCalledWith('请填写 MP4 地址')
    expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
  })

  // 开了兜底却不填地址 = 存了一个永远不生效的开关，必须在保存时拦住
  it('开了兜底却没填地址：拦下且不提交', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')
    await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-1')
    await w.find('.el-checkbox input').setValue(true)
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.warning).toHaveBeenCalledWith('已开启兜底，请填写兜底 MP4 地址')
    expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
  })

  it('兜底开启并填了地址：正常提交', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')
    await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-1')
    await w.find('.el-checkbox input').setValue(true)
    await flush()
    await byPlaceholder(w, '兜底用的 mp4 地址（云存储或任意 CDN 均可）').setValue('https://x/a.mp4')
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
      expect.objectContaining({ videoFallbackUrl: true, videoUrl: 'https://x/a.mp4' })
    )
  })

  // 地址是 http 时不拦保存（后端对同源 http/https 已宽容，否则「什么都没改、点保存就报
  // 地址不合法」会重演），但要在界面上说清「生产环境请用 https」——这类地址存得住、
  // 可能播不了，是典型的「配置看着完整、真到兜底才失败」。
  it('兜底地址是 http：提示生产环境用 https，但保存照放行', async () => {
    const w = await mountPage()
    await pickSource(w, 'channels')
    await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-1')
    await w.find('.el-checkbox input').setValue(true)
    await flush()
    await byPlaceholder(w, '兜底用的 mp4 地址（云存储或任意 CDN 均可）').setValue(
      'http://qiniu.example.com/v.mp4'
    )
    await flush()

    expect(w.text()).toContain('收紧')
    expect(ElMessage.warning).not.toHaveBeenCalled()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
      expect.objectContaining({ videoUrl: 'http://qiniu.example.com/v.mp4' })
    )
  })

  // 主源与兜底是两个地址槽，各自独立的提示：只提示兜底等于没说——客户最常见的
  // 形态恰恰是「主源就是那个只开了 http 的七牛地址」。
  it('主视频地址是 http：同样提示明文风险，且用的是主源的口径', async () => {
    const w = await mountPage()
    await pickSource(w, 'mp4')
    await pickMp4Mode(w, 'url')
    await byPlaceholder(w, 'mp4 地址（http:// 或 https://）').setValue(
      'http://qiniu.ziyuanxingqiu.cn/video-langhui.mp4'
    )
    await flush()

    expect(w.text()).toContain('收紧')
    expect(w.text()).toContain('真的播起来时黑屏')
    // 两处共用 httpPlainHint 但场景词各传各的；写串了就会主源借用兜底那句话
    expect(w.text()).not.toContain('真到兜底时黑屏')
    expect(ElMessage.warning).not.toHaveBeenCalled()
  })

  it('主视频地址是 https：不出现明文提示', async () => {
    const w = await mountPage()
    await pickSource(w, 'mp4')
    await pickMp4Mode(w, 'url')
    await byPlaceholder(w, 'mp4 地址（http:// 或 https://）').setValue(
      'https://cdn.example.com/a.mp4'
    )
    await flush()

    expect(w.text()).not.toContain('收紧')
  })

  // ---- 自托管 MP4 的兜底：备用地址必须是独立槽 ----
  //
  // videoUrl 在 upload / url 两档是主视频源，又在 channels / tencent 两档兼作兜底源。
  // 备用地址若复用它，保存时会被 videoUrlToSave() 覆盖——界面上填了、库里没有，
  // 属于最难查的「配置了却不生效」。下面都按「改过值再保存」和「在组件 props 上
  // 断言」来写：只回显时错取字段恰好等于原值，测试会误绿。
  describe('自托管 MP4 档的兜底（备用地址）', () => {
    const CAP = { driver: 'oss', presign: true, videoUpload: true, videoMaxMb: 200, reason: '' }
    const MAIN = 'https://cdn-a.example.com/main.mp4'
    const BACKUP = 'https://cdn-b.example.com/backup.mp4'
    const BACKUP_PH = '备用 mp4 地址（建议与主源用不同域名 / CDN）'
    const FALLBACK_PH = '兜底用的 mp4 地址（云存储或任意 CDN 均可）'
    const MAIN_PH = 'mp4 地址（http:// 或 https://）'

    const mp4Profile = (extra: any = {}) => ({
      ...profile('url', MAIN),
      videoFallbackUrl: true,
      videoBackupUrl: BACKUP,
      ...extra,
    })

    const hasPlaceholder = (w: any, ph: string) =>
      w.findAll('.el-input').some((i: any) => i.attributes('placeholder') === ph)

    it('主源与备用各回显到自己的输入框，MP4 档不显示视频号档的兜底框', async () => {
      const w = await mountPage(mp4Profile(), CAP)
      await flush()

      expect(inputModel(w, MAIN_PH)).toBe(MAIN)
      expect(inputModel(w, BACKUP_PH)).toBe(BACKUP)
      expect(hasPlaceholder(w, FALLBACK_PH)).toBe(false)
    })

    it('改过备用地址再保存：写进 videoBackupUrl，主源 videoUrl 不受污染', async () => {
      const w = await mountPage(mp4Profile(), CAP)
      await flush()
      await byPlaceholder(w, BACKUP_PH).setValue('https://cdn-b.example.com/new.mp4')
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          videoSource: 'url',
          videoUrl: MAIN,
          videoBackupUrl: 'https://cdn-b.example.com/new.mp4',
          videoFallbackUrl: true,
        })
      )
    })

    // 判别力：实现若错用 form.videoUrl 做空值校验，这里会放行——因为 url 档回显后
    // form.videoUrl 就是非空的主源地址，「没填备用」根本拦不住。
    it('开了兜底却没填备用地址：拦下且不提交', async () => {
      const w = await mountPage(mp4Profile({ videoBackupUrl: '' }), CAP)
      await flush()
      expect(inputModel(w, BACKUP_PH)).toBe('')

      await saveButton(w).trigger('click')
      await flush()

      expect(ElMessage.warning).toHaveBeenCalledWith('已开启兜底，请填写兜底 MP4 地址')
      expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
    })

    it('两个地址互不串槽：改备用不污染视频号兜底，改视频号兜底不覆盖备用', async () => {
      const w = await mountPage(mp4Profile(), CAP)
      await flush()
      await byPlaceholder(w, BACKUP_PH).setValue('https://cdn-b.example.com/new.mp4')
      await flush()

      await pickSource(w, 'channels')
      expect(inputModel(w, FALLBACK_PH)).toBe(MAIN)

      await byPlaceholder(w, FALLBACK_PH).setValue('https://cdn-c.example.com/ch.mp4')
      await flush()
      await pickSource(w, 'mp4')
      await pickMp4Mode(w, 'url')

      expect(inputModel(w, BACKUP_PH)).toBe('https://cdn-b.example.com/new.mp4')
      expect(inputModel(w, MAIN_PH)).toBe(MAIN)
    })

    it('切到视频号档保存也带上备用地址，切回来填过的值不丢', async () => {
      const w = await mountPage(mp4Profile(), CAP)
      await flush()
      await byPlaceholder(w, BACKUP_PH).setValue('https://cdn-b.example.com/keep.mp4')
      await flush()
      await pickSource(w, 'channels')
      await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-1')
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        expect.objectContaining({ videoSource: 'channels', videoBackupUrl: 'https://cdn-b.example.com/keep.mp4' })
      )
    })

    // 2026-11-06 截图：主源与备用都填了 http://qiniu.ziyuanxingqiu.cn/video-langhui.mp4。
    // 小程序端 `backup !== currentSrc` 让切换分支永远不进，主源一失败直接显示
    // 「视频加载失败」，兜底开关形同虚设；后台原来只拦「空」，这种配置能一路存进去。
    describe('备用地址不能与主源相同', () => {
      const SAME_HINT = '备用地址不能与主视频地址相同，请换用另一个域名或 CDN 的地址'

      it('回显时就是同一个地址：拦下且不提交', async () => {
        const w = await mountPage(mp4Profile({ videoBackupUrl: MAIN }), CAP)
        await flush()
        expect(inputModel(w, BACKUP_PH)).toBe(MAIN)
        expect(inputModel(w, MAIN_PH)).toBe(MAIN)

        await saveButton(w).trigger('click')
        await flush()

        expect(ElMessage.warning).toHaveBeenCalledWith(SAME_HINT)
        expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
      })

      it('首尾空格包住同一个地址也拦下（trim 后比较）', async () => {
        const w = await mountPage(mp4Profile({ videoBackupUrl: `  ${MAIN}  ` }), CAP)
        await flush()

        await saveButton(w).trigger('click')
        await flush()

        expect(ElMessage.warning).toHaveBeenCalledWith(SAME_HINT)
        expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
      })

      it('改成不同地址后正常放行：不是一刀切拦死', async () => {
        const w = await mountPage(mp4Profile({ videoBackupUrl: MAIN }), CAP)
        await flush()
        await byPlaceholder(w, BACKUP_PH).setValue(BACKUP)
        await flush()

        await saveButton(w).trigger('click')
        await flush()

        expect(ElMessage.warning).not.toHaveBeenCalled()
        expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
          expect.objectContaining({ videoUrl: MAIN, videoBackupUrl: BACKUP })
        )
      })

      it('没开兜底时不拦：开关关着，相同地址根本不会被用到', async () => {
        const w = await mountPage(mp4Profile({ videoBackupUrl: MAIN, videoFallbackUrl: false }), CAP)
        await flush()

        await saveButton(w).trigger('click')
        await flush()

        expect(ElMessage.warning).not.toHaveBeenCalled()
        expect(mocks.saveCompanyProfile).toHaveBeenCalled()
      })

      it('视频号档不受影响：主源是 feedId，兜底地址走 form.videoUrl', async () => {
        const w = await mountPage(mp4Profile({ videoBackupUrl: MAIN }), CAP)
        await flush()
        await pickSource(w, 'channels')
        await byPlaceholder(w, '视频号助手 → 动态管理 → 复制 feedId').setValue('feed-1')
        await flush()

        await saveButton(w).trigger('click')
        await flush()

        expect(ElMessage.warning).not.toHaveBeenCalled()
        expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
          expect.objectContaining({ videoSource: 'channels', videoBackupUrl: MAIN })
        )
      })
    })

    it('提示说明只切一次、备用地址必须与主源不同；不再重复回显「备用地址：」', async () => {
      const w = await mountPage(mp4Profile(), CAP)
      await flush()

      expect(w.text()).toContain('只切一次')
      expect(w.text()).toContain('不能与主视频地址相同')
      // 用户反馈「为什么兜底下面还显示个备用地址」：form.videoBackupUrl 原样写库、
      // 没有 videoUrlToSave() 那层计算，输入框里就是最终值，再摆一行纯属重复。
      expect(w.find('.backup-url-check').exists()).toBe(false)
      expect(w.text()).not.toContain('备用地址：')
      expect(inputModel(w, BACKUP_PH)).toBe(BACKUP)
    })

    it('备用地址形如 javascript: 时也不再生成第二处可点链接', async () => {
      const w = await mountPage(mp4Profile({ videoBackupUrl: 'javascript:alert(1)' }), CAP)
      await flush()

      expect(w.find('.backup-url-check').exists()).toBe(false)
      // 页面里唯一的 .video-url-check 只服务「最终播放地址」，且展示的是主源
      expect(w.findAll('.video-url-check')).toHaveLength(1)
      expect(w.find('.video-url-check a').attributes('href')).toBe(MAIN)
    })
  })

  // ---- 保存 payload ----

  it('保存提交十二个字段，不带 id 与展示档位', async () => {
    const w = await mountPage()

    await saveButton(w).trigger('click')
    await flush()

    const payload = mocks.saveCompanyProfile.mock.calls[0][0]
    expect(Object.keys(payload).sort()).toEqual([
      'cover',
      'introText',
      'videoAutoplay',
      'videoBackupUrl',
      'videoChannelId',
      'videoChannelPlayMode',
      'videoFallbackUrl',
      'videoFeedId',
      'videoFeedToken',
      'videoSource',
      'videoUrl',
      'videoVid',
    ])
    expect(payload).not.toHaveProperty('id')
    expect(payload).not.toHaveProperty('introFontScale')
    expect(ElMessage.success).toHaveBeenCalledWith('已保存')
  })

  it('选中封面随保存提交', async () => {
    const w = await mountPage()
    const covers = w.findAll('.upload-field')
    await covers[covers.length - 1].trigger('click') // 最后一个是「封面 / 占位图」
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
      expect.objectContaining({ cover: '/uploads/new-cover.png' })
    )
  })

  it('保存失败：不提示成功', async () => {
    mocks.saveCompanyProfile.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.success).not.toHaveBeenCalled()
  })

  // 存储能力探测失败不能把整页拖垮，也不能把 rejection 漏成 Uncaught (in promise)：
  // 页面降级为「不可用」并给出可读原因，其余字段照常可编辑
  // ---- 腾讯视频档（部署级开关）----

  // 未启用时必须「选不了 + 说清为什么」：只置灰不给原因，客户会以为是产品 bug
  it('部署未启用腾讯视频：选项禁用且给出原因', async () => {
    const w = await mountPage()

    const opt = w.findAll('option').find((o: any) => o.text().includes('腾讯视频'))
    expect(opt!.attributes('disabled')).toBeDefined()

    await pickSource(w, 'tencent')
    expect(w.find('.el-alert').text()).toContain('系统设置')
    // 注意不能用 byPlaceholder：它找不到就抛错，断言「不存在」得自己扫一遍
    expect(
      w.findAll('.el-input').some((i: any) => i.attributes('placeholder') === VID_PLACEHOLDER)
    ).toBe(false)
  })

  it('部署已启用：显示 vid 输入框', async () => {
    const w = await mountPage(undefined, undefined, VCAP_ON)
    await pickSource(w, 'tencent')

    expect(byPlaceholder(w, VID_PLACEHOLDER).exists()).toBe(true)
    expect(w.find('.el-alert').exists()).toBe(false)
  })

  it('腾讯视频档没填 vid：拦下且不提交', async () => {
    const w = await mountPage(undefined, undefined, VCAP_ON)
    await pickSource(w, 'tencent')

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.warning).toHaveBeenCalledWith('腾讯视频档需要填写 vid')
    expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
  })

  it('腾讯视频档填了 vid：提交 videoVid', async () => {
    const w = await mountPage(undefined, undefined, VCAP_ON)
    await pickSource(w, 'tencent')
    await byPlaceholder(w, VID_PLACEHOLDER).setValue('n0041aa087e')
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
      expect.objectContaining({ videoSource: 'tencent', videoVid: 'n0041aa087e' })
    )
  })

  // 自动播放：腾讯视频插件的 autoplay **默认 true**（与原生 video 相反），
  // 所以「默认关」与「打开后真的提交 true」两件事都必须钉住——
  // 只钉一件的话，漏掉的那一半表现是「开关在那儿摆着却不生效」，看不出异常。
  it('腾讯视频档：自动播放默认关，打开后随保存提交', async () => {
    const w = await mountPage(undefined, undefined, VCAP_ON)
    await pickSource(w, 'tencent')
    await byPlaceholder(w, VID_PLACEHOLDER).setValue('n0041aa087e')
    await flush()

    const sw = w.find('.el-switch input')
    expect(sw.exists()).toBe(true)
    expect((sw.element as HTMLInputElement).checked).toBe(false)

    await sw.setValue(true)
    await flush()
    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
      expect.objectContaining({ videoSource: 'tencent', videoAutoplay: true })
    )
  })

  it('回填：后端说 videoAutoplay=true 时开关是打开的', async () => {
    const w = await mountPage(
      {
        id: 1,
        introText: '简介',
        videoSource: 'tencent',
        videoChannelId: '',
        videoFeedId: '',
        videoFeedToken: '',
        videoVid: 'n0041aa087e',
        videoUrl: '',
        videoFallbackUrl: false,
        videoAutoplay: true,
        cover: '',
      },
      undefined,
      VCAP_ON
    )
    await flush()

    expect((w.find('.el-switch input').element as HTMLInputElement).checked).toBe(true)
  })

  it('能力探测失败：页面仍可用，且上传档给出可读原因', async () => {
    mocks.getUploadCapability.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()

    await pickSource(w, 'mp4')

    expect(w.text()).toContain('存储能力探测失败')
    expect(byPlaceholder(w, '首页简介区文字').exists()).toBe(true)
    expect(saveButton(w).exists()).toBe(true)
  })

  // ---- 「自托管 MP4」：upload 与 url 在界面合成一档 ----
  //
  // 合成的动机：小程序端 company-video 里两者是**同一个分支**，
  // 都返回 'mp4' 并渲染原生 <video src>，访客看不出任何区别；
  // 差别只在「文件怎么放上去」。并列两个选项只会让客户对着两个效果
  // 一样的选项猜。
  //
  // 但**存库必须仍然写 upload / url**：后端 IsValidVideoSource 不认 'mp4'，
  // 历史数据、开放接口、小程序组件也都按这两个值分支。这一组用例的最主要
  // 目的就是把这条卡死——界面上引入一个叫 'mp4' 的取值太顺手了。
  describe('自托管 MP4 合并', () => {
    it('历史数据 upload：下拉显示「自托管 MP4」，子选择停在「上传」', async () => {
      const w = await mountPage(profile('upload', '/uploads/a.mp4'))
      await flush()

      // 下拉的界面值是合成档
      expect((w.find('.el-select').element as HTMLSelectElement).value).toBe('mp4')
      // 子选择回显成上传（否则老用户一进来看到的是「填直链」，以为配置丢了）
      expect(w.find('.upload-field').exists()).toBe(true)
    })

    it('历史数据 url：下拉显示「自托管 MP4」，子选择停在「直链」', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/a.mp4'))
      await flush()

      expect((w.find('.el-select').element as HTMLSelectElement).value).toBe('mp4')
      expect(byPlaceholder(w, 'mp4 地址（http:// 或 https://）').element.value).toBe(
        'https://cdn.example.com/a.mp4'
      )
    })

    // ↓ 最关键的一条：界面上的 'mp4' 绝不能泄漏到请求体
    it('保存时写的仍是 upload / url，不会把界面值 mp4 提交上去', async () => {
      const w = await mountPage(profile('upload', '/uploads/a.mp4'))
      await flush()

      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        // videoUrl 必须把回显的地址原样带回去：拆槽之后如果从错的那个槽取值，
        // 就会存成空串——视频悄悄没了，而界面上一直显示着它
        expect.objectContaining({ videoSource: 'upload', videoUrl: '/uploads/a.mp4' })
      )
    })

    it('切到直链再保存：提交的是 url', async () => {
      const w = await mountPage(profile('upload', '/uploads/a.mp4'))
      await flush()

      await pickSource(w, 'mp4')
      await pickMp4Mode(w, 'url')
      // 切到直链后直链槽是空的（上传得到的地址不会被搬过来，这正是拆槽的目的），
      // 所以这里必须自己填一个地址——否则会被「请填写 MP4 地址」拦下，
      // 这条用例就变成在测拦截而不是在测取值映射
      await byPlaceholder(w, 'mp4 地址（http:// 或 https://）').setValue('https://cdn.example.com/b.mp4')
      await flush()
      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        expect.objectContaining({ videoSource: 'url', videoUrl: 'https://cdn.example.com/b.mp4' })
      )
    })

    it('切到其它档再切回：不会残留 mp4 这个假取值', async () => {
      // 起始档位是 none，视频地址不落在任何一个上传/直链槽里，
      // 所以切回「自托管 MP4」后得自己传一个文件，否则会被空值拦截挡住
      const w = await mountPage(profile('none', '/uploads/a.mp4'), {
        driver: 'oss',
        presign: true,
        videoUpload: true,
        videoMaxMb: 100,
        reason: '',
      })
      await flush()

      await pickSource(w, 'mp4')
      await pickSource(w, 'none')
      await pickSource(w, 'mp4')
      videoUpload(w).vm.$emit('update:modelValue', '/uploads/c.mp4')
      await flush()
      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile).toHaveBeenCalledWith(
        expect.objectContaining({ videoSource: 'upload', videoUrl: '/uploads/c.mp4' })
      )
    })

    // 选了上传却没传文件：存下去就是一张永远播不出视频的名片，界面还看不出异常
    it('上传档没传文件：拦下且不提交', async () => {
      const w = await mountPage(profile('none', ''))
      await flush()

      await pickSource(w, 'mp4')
      await saveButton(w).trigger('click')
      await flush()

      expect(ElMessage.warning).toHaveBeenCalledWith(
        '请先上传视频文件，或改用「填写 MP4 地址」'
      )
      expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
    })
  })

  // ---- 「上传 / 直链」两个槽必须彼此隔离 ----
  //
  // 用户报的现象：从「填写 MP4 地址」切到「上传到云存储」，上传区里已经躺着一条
  // 带着绿色对勾的 video-langhui.mp4——那个文件根本不在云存储里，
  // 只是手填的直链被上传组件当成了「已选中的文件」
  //（UploadField 的 watch 会把 modelValue 映射成 file-list，文件名取 URL 末段）。
  // 反过来也成立：上传得到的地址会跑进直链输入框。
  //
  // 根因是三个来源共用一个 form.videoUrl。这一组守的就是「别再把它们合回一个字段」。
  describe('上传槽与直链槽互不串味', () => {
    const MP4_CAP = { driver: 'oss', presign: true, videoUpload: true, videoMaxMb: 200, reason: '' }

    it('从直链切到上传：上传组件拿到的是空值，不回显直链文件名', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/video-langhui.mp4'), MP4_CAP)
      await flush()
      // 先确认直链确实回填进了直链输入框（否则下面「上传组件是空的」就不成立）
      expect(byPlaceholder(w, 'mp4 地址（http:// 或 https://）').element.value).toBe(
        'https://cdn.example.com/video-langhui.mp4'
      )

      await pickMp4Mode(w, 'upload')

      // 拿到直链就会显示成「已上传的文件」——这正是用户看到的那一幕
      expect(videoUpload(w).props('modelValue')).toBe('')
    })

    it('从上传切到直链：直链输入框是空的，不搬运上传得到的地址', async () => {
      const w = await mountPage(profile('upload', '/uploads/up.mp4'), MP4_CAP)
      await flush()

      await pickMp4Mode(w, 'url')

      expect(byPlaceholder(w, 'mp4 地址（http:// 或 https://）').element.value).toBe('')
    })

    // 注意这两条必须「改过值再保存」：只回显不修改的话，错取的槽恰好也等于原值，
    // 用例照样绿——反向验证（把 payload 改回 form.videoUrl）时才发现这一点。
    it('上传档改传了新文件：提交新地址，不是回显时的旧地址', async () => {
      const w = await mountPage(profile('upload', '/uploads/old.mp4'), MP4_CAP)
      await flush()

      videoUpload(w).vm.$emit('update:modelValue', '/uploads/new.mp4')
      await flush()
      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile.mock.calls[0][0].videoUrl).toBe('/uploads/new.mp4')
    })

    it('直链档改了地址：提交新地址，不是回显时的旧地址', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/old.mp4'), MP4_CAP)
      await flush()

      await byPlaceholder(w, 'mp4 地址（http:// 或 https://）').setValue('https://cdn.example.com/new.mp4')
      await flush()
      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile.mock.calls[0][0].videoUrl).toBe(
        'https://cdn.example.com/new.mp4'
      )
    })

    // 上面两条钉「取当前档位的槽」，这条钉「另一个槽里的值不许串过来」
    it('两个槽都有值时，上传档不会把直链槽的值提交上去', async () => {
      const w = await mountPage(profile('upload', '/uploads/up.mp4'), MP4_CAP)
      await flush()

      // 先在直链槽里留一个值，再切回上传档
      await pickMp4Mode(w, 'url')
      await byPlaceholder(w, 'mp4 地址（http:// 或 https://）').setValue('https://other.example.com/x.mp4')
      await flush()
      await pickMp4Mode(w, 'upload')
      await saveButton(w).trigger('click')
      await flush()

      expect(mocks.saveCompanyProfile.mock.calls[0][0].videoUrl).toBe('/uploads/up.mp4')
    })

    // 来回切换不能丢值：客户传完视频想去看一眼直链长什么样，回来发现文件没了
    it('来回切换不丢值：切回上传档时之前上传的地址还在', async () => {
      const w = await mountPage(profile('upload', '/uploads/up.mp4'), MP4_CAP)
      await flush()

      await pickMp4Mode(w, 'url')
      await pickMp4Mode(w, 'upload')

      expect(videoUpload(w).props('modelValue')).toBe('/uploads/up.mp4')
    })

    // 用户报的第二个现象的另一半：提示写着「≤100MB」，选完文件却被告知超限。
    // 提示与校验上限必须来自同一个值（cap.videoMaxMb = 后台「单个视频大小上限」），
    // 只把它们写在两处、各取一个来源，就还会漂移
    it('容量提示与校验上限同源，都取后端能力探测值', async () => {
      const w = await mountPage(profile('none', ''), { ...MP4_CAP, videoMaxMb: 777 })
      await flush()

      await pickSource(w, 'mp4')

      const up = videoUpload(w)
      expect(up.props('maxMB')).toBe(777)
      expect(String(up.props('tip'))).toContain('777MB')
    })

    // 「最终播放地址」是排查小程序黑屏的第一现场：地址在浏览器里都打不开，
    // 小程序里一定播不了。展示值必须和 save() 写库的值同源，
    // 否则就会出现「后台看着是 A、库里存的是 B」这种最难查的情况。
    it('最终播放地址随交付方式切换，且可点开验证', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/a.mp4'), MP4_CAP)
      await flush()

      const link = () => w.find('.video-url-check a')
      expect(link().exists()).toBe(true)
      expect(link().attributes('href')).toBe('https://cdn.example.com/a.mp4')

      await pickMp4Mode(w, 'upload')
      videoUpload(w).vm.$emit('update:modelValue', '/uploads/up.mp4')
      await flush()

      expect(link().attributes('href')).toBe('/uploads/up.mp4')
      expect(w.find('.video-url-check').text()).toContain('相对路径')
    })

    it('非自托管档不把兜底地址当主视频源展示', async () => {
      const w = await mountPage(profile('channels', 'https://cdn.example.com/fallback.mp4'), MP4_CAP)
      await flush()

      expect(w.find('.video-url-check').exists()).toBe(false)
    })

    it('地址不是 http(s)/站内路径时只作纯文本，不生成可点链接', async () => {
      const w = await mountPage(profile('url', 'javascript:alert(1)'), MP4_CAP)
      await flush()

      expect(w.find('.video-url-check a').exists()).toBe(false)
      expect(w.find('.video-url-check').text()).toContain('javascript:alert(1)')
    })

    // 七牛 S3 兼容把对象写在 <bucket>/ 目录下，用户最容易踩成「404 但控制台明明有文件」。
    // 这条提示是排查入口，别在改版时当冗余文案删掉。
    it('地址提示里给出「目录前缀 / 访问基址」排查指引', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/a.mp4'), MP4_CAP)
      await flush()

      const hint = w.find('.video-url-check .hint').text()
      expect(hint).toContain('目录前缀')
      expect(hint).toContain('文件访问基址')
      expect(hint).toContain('重新上传')
    })
  })

  // 「测试地址」按钮：最容易出错的不是按钮在不在，而是**测了哪个槽**。
  // 主源取 videoUrlToSave()（按 upload/url 从两个 ref 里挑），兜底取 fallbackUrlValue
  //（按 isMp4 从两个字段里挑），两处写错都不会报错，只会悄悄测了一个旧值/另一个字段。
  // 所以每条取值用例都先把输入框改成新值再点按钮。
  describe('测试地址', () => {
    const CAP = { driver: 'oss', presign: true, videoUpload: true, videoMaxMb: 200, reason: '' }
    const MAIN_INPUT = 'mp4 地址（http:// 或 https://）'
    const BACKUP_INPUT = '备用 mp4 地址（建议与主源用不同域名 / CDN）'
    const FALLBACK_INPUT = '兜底用的 mp4 地址（云存储或任意 CDN 均可）'

    function probeButton(w: any, text: string) {
      const btn = w.findAll('.el-button').find((b: any) => b.text() === text)
      if (!btn) throw new Error(`找不到「${text}」按钮`)
      return btn
    }

    it('主源按钮测的是「最终播放地址」，改过输入框的值后跟着变', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/old.mp4'), CAP)
      await flush()

      await byPlaceholder(w, MAIN_INPUT).setValue('https://cdn.example.com/new.mp4')
      await flush()
      await probeButton(w, '测试地址').trigger('click')
      await flush()

      expect(mocks.probeVideoUrl).toHaveBeenCalledTimes(1)
      expect(mocks.probeVideoUrl).toHaveBeenCalledWith('https://cdn.example.com/new.mp4')
      const r = w.find('.video-url-check .probe-result')
      expect(r.classes()).toContain('is-ok')
      expect(r.text()).toContain('地址可访问')
    })

    it('上传档主源按钮测 uploadUrl，不是已回显的旧直链', async () => {
      const w = await mountPage(profile('upload', '/uploads/old.mp4'), CAP)
      await flush()

      videoUpload(w).vm.$emit('update:modelValue', 'https://cdn.example.com/uploaded.mp4')
      await flush()
      await probeButton(w, '测试地址').trigger('click')
      await flush()

      expect(mocks.probeVideoUrl).toHaveBeenCalledWith('https://cdn.example.com/uploaded.mp4')
    })

    it('自托管 MP4 的兜底按钮测 videoBackupUrl，不串到主源槽', async () => {
      const p = {
        ...profile('url', 'https://cdn.example.com/main.mp4'),
        videoFallbackUrl: true,
        videoBackupUrl: 'https://backup.example.com/old.mp4',
      }
      const w = await mountPage(p, CAP)
      await flush()

      await byPlaceholder(w, BACKUP_INPUT).setValue('https://backup.example.com/new.mp4')
      await flush()
      await probeButton(w, '测试兜底地址').trigger('click')
      await flush()

      expect(mocks.probeVideoUrl).toHaveBeenCalledWith('https://backup.example.com/new.mp4')
    })

    it('视频号档的兜底按钮测 videoUrl 槽（四档共用开关、地址分槽）', async () => {
      const p = {
        ...profile('channels', 'https://cdn.example.com/fallback.mp4'),
        videoFallbackUrl: true,
        videoFeedId: 'feed-1',
      }
      const w = await mountPage(p, CAP)
      await flush()

      await byPlaceholder(w, FALLBACK_INPUT).setValue('https://cdn.example.com/new-fallback.mp4')
      await flush()
      await probeButton(w, '测试兜底地址').trigger('click')
      await flush()

      expect(mocks.probeVideoUrl).toHaveBeenCalledWith('https://cdn.example.com/new-fallback.mp4')
      expect(w.find('.video-url-check').exists()).toBe(false)
    })

    it('探测不通：显示后端给的 HTTP 状态建议，标失败态', async () => {
      mocks.probeVideoUrl.mockResolvedValueOnce({
        reachable: false, status: 404, contentType: '', contentLength: 0,
        message: 'HTTP 404 找不到对象：检查文件访问基址是否带上了对象存储里的目录前缀',
      })
      const w = await mountPage(profile('url', 'https://cdn.example.com/a.mp4'), CAP)
      await flush()

      await probeButton(w, '测试地址').trigger('click')
      await flush()

      const r = w.find('.video-url-check .probe-result')
      expect(r.classes()).toContain('is-bad')
      expect(r.text()).toContain('目录前缀')
    })

    it('后端拦下 SSRF 地址时，拒绝原因落到行内失败态', async () => {
      mocks.probeVideoUrl.mockRejectedValueOnce(new Error('不允许探测本机、内网或保留地址'))
      const w = await mountPage(profile('url', 'http://127.0.0.1/a.mp4'), CAP)
      await flush()

      await probeButton(w, '测试地址').trigger('click')
      await flush()

      const r = w.find('.video-url-check .probe-result')
      expect(r.classes()).toContain('is-bad')
      expect(r.text()).toContain('不允许探测')
    })

    it('站内相对路径禁用探测按钮，只给本地指引', async () => {
      const w = await mountPage(profile('url', '/uploads/a.mp4'), CAP)
      await flush()

      // 真实 el-button 被 disabled 后 click 根本不会派发；桩组件走 $attrs 落到原生
      // button 上，jsdom 同样不触发。这里连「按钮点不动」一起钉住。
      const btn = probeButton(w, '测试地址')
      expect((btn.element as HTMLButtonElement).disabled).toBe(true)
      await btn.trigger('click')
      await flush()

      expect(mocks.probeVideoUrl).not.toHaveBeenCalled()
      expect(w.find('.video-url-check .probe-result').exists()).toBe(false)
      expect(w.find('.video-url-check').text()).toContain('服务端只测 http(s) 绝对地址')
    })

    it('地址一改就清掉上一次的探测结论，避免旧结论冒充新地址的验证', async () => {
      const w = await mountPage(profile('url', 'https://cdn.example.com/a.mp4'), CAP)
      await flush()

      await probeButton(w, '测试地址').trigger('click')
      await flush()
      expect(w.find('.video-url-check .probe-result').exists()).toBe(true)

      await byPlaceholder(w, MAIN_INPUT).setValue('https://cdn.example.com/b.mp4')
      await flush()
      expect(w.find('.video-url-check .probe-result').exists()).toBe(false)
    })

    it('主源与兜底的结论各自独立，测主源不会把兜底结果顶掉', async () => {
      const p = {
        ...profile('url', 'https://cdn.example.com/main.mp4'),
        videoFallbackUrl: true,
        videoBackupUrl: 'https://backup.example.com/b.mp4',
      }
      const w = await mountPage(p, CAP)
      await flush()

      await probeButton(w, '测试兜底地址').trigger('click')
      await flush()
      expect(w.findAll('.probe-result')).toHaveLength(1)

      await probeButton(w, '测试地址').trigger('click')
      await flush()
      expect(w.findAll('.probe-result')).toHaveLength(2)
      expect(mocks.probeVideoUrl).toHaveBeenCalledTimes(2)
    })
  })

  // ---- 配置项说明：默认收起，展开后按同一结构讲清「功能 / 值来源 / 规则限制」 ----
  describe('配置项说明徽标', () => {
    function channelsWithIds(extra: any = {}) {
      return {
        ...profile('channels', ''),
        videoChannelId: 'sphABC',
        videoFeedId: 'feed-1',
        ...extra,
      }
    }

    it('视频号档每个配置项都有徽标，徽标就在配置项名称右侧', async () => {
      const w = await mountPage(channelsWithIds(), undefined, VCAP_ON)
      await flush()

      // 简介 / 视频来源 / 视频号 ID / feedId / feed-token / 播放方式 / 兜底 MP4 / 封面
      expect(w.findAll('.field-help')).toHaveLength(8)
      expect(w.findAll('.el-form-item label .field-help')).toHaveLength(8)
      const firstLabel = w.find('.el-form-item label')
      expect(firstLabel.text().startsWith('简介文字')).toBe(true)

      const pops = w.findAll('.fh-pop')
      expect(pops).toHaveLength(8)
      for (const pop of pops) {
        const keys = pop.findAll('.fh-key').map((k: any) => k.text())
        expect(keys.slice(0, 3)).toEqual(['功能', '值来源', '规则限制'])
        // 四段分别用蓝 / 绿 / 橙 / 红（注意段可缺省），减轻大段文字的阅读压力
        expect(pop.find('.fh-key-usage').exists()).toBe(true)
        expect(pop.find('.fh-key-source').exists()).toBe(true)
        expect(pop.find('.fh-key-rules').exists()).toBe(true)
        if (keys.includes('注意')) expect(pop.find('.fh-key-note').exists()).toBe(true)
      }
    })

    it('feed-token 说明写清「24 小时是复制窗口」与「token 长期有效」', async () => {
      const w = await mountPage()
      await pickSource(w, 'channels')

      const tokenPop = w
        .findAll('.fh-pop')
        .find((p: any) => p.find('.fh-title').text() === 'feed-token')!
      expect(tokenPop.exists()).toBe(true)
      const text = tokenPop.text()
      expect(text).toContain('24 小时说的是')
      expect(text).toContain('复制')
      expect(text).toContain('可以一直用')
      expect(text).toContain('不必反复重取')
      expect(text).toContain('1416106')
    })

    it('feedId 与跳转说明点明优先级和不认 feed-token', async () => {
      const w = await mountPage()
      await pickSource(w, 'channels')
      const all = w.findAll('.fh-pop').map((p: any) => p.text()).join('\n')
      expect(all).toContain('微信只认 feedId')
      expect(all).toContain('不认 feed-token')
      expect(all).toContain('不再提供兜底 MP4')
    })

    it('配置项下面的即时说明用叹号标识，不和帮助问号混淆', async () => {
      const w = await mountPage(channelsWithIds({ videoFeedId: 'feed-1' }))
      await flush()
      const notice = w.find('.inline-notice.hint-warn')
      expect(notice.exists()).toBe(true)
      expect(notice.find('.inline-notice-mark').text()).toBe('!')
      expect(notice.text()).toContain('这一项不会生效')
      // ? 只在 label 上；! 只在下方说明上
      expect(w.find('.inline-notice .field-help').exists()).toBe(false)
    })

    // 源码守门：静态备注必须收进 FieldHelp，别再往页面里贴大段常驻说明。
    // 只数组件实例不够——将来有人可以直接在模板里再写一段 .hint。
    it('静态说明不再常驻版面，动态警告仍然可见', async () => {
      const sfc = readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), 'CompanyProfile.vue'),
        'utf8'
      )
      expect(sfc).not.toContain('hint-good">')
      expect((sfc.match(/<FieldHelp v-bind=/g) || []).length).toBeGreaterThanOrEqual(14)
      expect(sfc).toContain('<InlineNotice')
      expect(sfc).not.toContain('<span class="hint-warn">')

      const w = await mountPage(
        channelsWithIds({ videoFeedToken: 'token/keep', videoChannelPlayMode: 'redirect' })
      )
      await flush()
      expect(w.find('.inline-notice.hint-warn').exists()).toBe(true)
    })
  })

  // 用户截图里就是这套配置：ID / feedId 都空、token 只有 AThgKwzk、默认内嵌。
  // 页面必须当场告诉他「这样不会播」，而不是等真机体验版才发现只有封面。
  describe('视频号接入引导与配置体检', () => {
    const channels = (extra: any = {}) => ({ ...profile('channels', ''), ...extra })

    it('视频号档常驻三条接入路径，内嵌的条件在填字段之前就讲清', async () => {
      const w = await mountPage(channels())
      await flush()

      const guide = w.find('.channels-guide')
      expect(guide.exists()).toBe(true)
      const text = guide.text()
      expect(text).toContain('先选一条路')
      expect(text).toContain('同主体')
      expect(text).toContain('非个人主体')
      expect(text).toContain('无主体限制')
      expect(text).toContain('feedId')
    })

    it('缺凭证的内嵌配置当场红色告警，说明「只会显示封面」', async () => {
      const w = await mountPage(channels())
      await flush()

      const notice = w.findAll('.inline-notice.hint-warn').map((n: any) => n.text()).join('\n')
      expect(notice).toContain('当前内嵌播放不会播视频')
      expect(notice).toContain('只会看到封面图')
    })

    it('短 token 被识别为复制不全，界面告警且保存被拦下', async () => {
      const w = await mountPage(channels({ videoFeedToken: 'AThgKwzk' }))
      await flush()

      const notice = w.findAll('.inline-notice.hint-warn').map((n: any) => n.text()).join('\n')
      expect(notice).toContain('没复制完整')
      expect(notice).toContain('token/')

      await saveButton(w).trigger('click')
      await flush()
      expect(ElMessage.warning).toHaveBeenCalledWith(
        'feed-token 不完整：完整值应以 token/ 开头，请按接入指引重新复制'
      )
      expect(mocks.saveCompanyProfile).not.toHaveBeenCalled()
    })

    it('完整 token 不再误报，能正常保存', async () => {
      const w = await mountPage(channels({ videoFeedToken: 'token/abcdefghijkl' }))
      await flush()

      expect(w.text()).not.toContain('没复制完整')
      await saveButton(w).trigger('click')
      await flush()
      expect(mocks.saveCompanyProfile).toHaveBeenCalled()
    })

    it('跳转档不检查 feed-token 格式（该接口本来就不认它）', async () => {
      const w = await mountPage(
        channels({
          videoChannelId: 'sphABC',
          videoFeedId: 'feed-1',
          videoFeedToken: 'AThgKwzk',
          videoChannelPlayMode: 'redirect',
        })
      )
      await flush()

      expect(w.text()).not.toContain('没复制完整')
      await saveButton(w).trigger('click')
      await flush()
      expect(mocks.saveCompanyProfile).toHaveBeenCalled()
    })
  })

  it('窄屏表单固定宽下拉改为自适应：视频来源不超过容器宽', () => {
    const sfc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'CompanyProfile.vue'),
      'utf8'
    )
    expect(sfc).toContain('style="width: 100%; max-width: 280px"')
    expect(sfc).not.toContain('style="width: 280px"')
  })
})
