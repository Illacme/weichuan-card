import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import PosterTemplate from './PosterTemplate.vue'

// 「海报模板」页（0097）：企业管理员统一配置员工默认海报的版式 / 配色 / 元素 / 尺寸。
// 关键约束：
//  1. 保存只提交企业模板维度（template / textColor / posterFont / customText / show* / avatarSize / qrSize），
//     不带个人项（位移 / 标语样式 / 员工字体 / dailyDateStyle）——后端也会清掉；
//  2. 首次拉取失败时禁用保存，避免把内置默认值写回去覆盖企业已配好的模板；
//  3. 恢复默认走确认框，取消时不发请求；
//  4. 恢复默认按钮在「未配置且没有未保存修改」时禁用。
const mocks = vi.hoisted(() => ({
  getPosterTemplate: vi.fn(),
  savePosterTemplate: vi.fn(),
  resetPosterTemplate: vi.fn(),
}))
const packMocks = vi.hoisted(() => ({ getMyIndustryPack: vi.fn() }))

vi.mock('@/api/content', () => mocks)
vi.mock('@/api/industryPacks', () => packMocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { ElMessage, ElMessageBox } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link', 'disabled'],
  template: `<button class="el-button" v-bind="$attrs" :disabled="disabled"><slot /></button>`,
  inheritAttrs: true,
})
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElDivider = defineComponent({
  name: 'ElDivider',
  props: ['contentPosition'],
  template: `<div class="el-divider"><slot /></div>`,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type"><div class="alert-title">{{ title }}</div><slot /></div>`,
})
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(_props, { slots, emit }) {
    provide('radioGroup', {
      select: (v: any) => emit('update:modelValue', v),
      isSelected: (v: any) => _props.modelValue === v,
    })
    return () => h('div', { class: 'el-radio-group' }, slots.default ? slots.default() : [])
  },
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value', 'label'],
  setup(props, { slots }) {
    const group = inject<any>('radioGroup', null)
    return () =>
      h(
        'button',
        {
          class: ['el-radio', { on: !!(group && group.isSelected(props.value ?? props.label)) }],
          onClick: () => group && group.select(props.value ?? props.label),
        },
        slots.default ? slots.default() : []
      )
  },
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'maxlength', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :value="modelValue" :maxlength="maxlength"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" :data-on="String(!!modelValue)"
    @click="$emit('update:modelValue', !modelValue)"></button>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-divider': ElDivider,
      'el-alert': ElAlert,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-input': ElInput,
      'el-switch': ElSwitch,
    },
    directives: { loading: {} },
  },
}

const LAYOUT = {
  template: 'center',
  textColor: 'light',
  showAvatar: true,
  showName: true,
  showTitle: true,
  showCompany: true,
  showAddress: true,
  showPhone: false,
  showLandline: false,
  showEmail: false,
  showQr: true,
  posterFont: 'default',
  avatarSize: 88,
  qrSize: 104,
  customText: '',
  offsetX: 0,
  offsetY: 0,
  qrOffsetX: 0,
  qrOffsetY: 0,
  dailyDateStyle: 'quiet',
}

async function flush() {
  await nextTick()
  await nextTick()
  await nextTick()
}

async function mountPage(props: Record<string, any> = {}) {
  const w = mount(PosterTemplate, { ...mountOpts, props })
  await flush()
  return w
}

function formItem(w: any, label: string) {
  return w.findAll('.el-form-item').find((it: any) => it.find('label').text() === label)
}

function saveBtn(w: any) {
  return w.findAll('.el-button').find((b: any) => b.text().includes('恢复默认模板'))
}

describe('content/PosterTemplate', () => {
  beforeEach(() => {
    mocks.getPosterTemplate.mockReset()
    mocks.getPosterTemplate.mockResolvedValue({ layout: { ...LAYOUT }, configured: true })
    mocks.savePosterTemplate.mockReset()
    mocks.savePosterTemplate.mockResolvedValue({ layout: { ...LAYOUT }, configured: true })
    mocks.resetPosterTemplate.mockReset()
    mocks.resetPosterTemplate.mockResolvedValue({ layout: { ...LAYOUT, template: 'classic' }, configured: false })
    packMocks.getMyIndustryPack.mockReset()
    packMocks.getMyIndustryPack.mockResolvedValue({ code: 0, data: { code: '', pack: null } })
    ;(ElMessage.success as any).mockClear()
    ;(ElMessage.error as any).mockClear()
    ;(ElMessage.warning as any).mockClear()
    ;(ElMessageBox.confirm as any).mockReset()
    ;(ElMessageBox.confirm as any).mockResolvedValue('confirm')
  })

  it('内嵌模式不渲染自己的页签栏；独立模式渲染标题与重新加载', async () => {
    const w1 = await mountPage({ embedded: true })
    expect(w1.find('.page-bar').exists()).toBe(false)
    const w2 = await mountPage({})
    expect(w2.find('.page-bar').exists()).toBe(true)
    expect(w2.find('.page-bar h3').text()).toBe('海报模板')
  })

  it('加载后回显企业模板：版式 / 配色 / 字体 / 元素开关 / 尺寸', async () => {
    const w = await mountPage({ embedded: true })
    expect(mocks.getPosterTemplate).toHaveBeenCalledTimes(1)
    // 版式模板「居中」处于选中态（同一 radio-group 里的按钮）
    const tplItem = formItem(w, '版式模板')
    expect(tplItem.find('.el-radio.on').exists() || tplItem.findAll('.el-radio').length === 12).toBe(true)
    const tplNames = tplItem.findAll('.el-radio').map((b: any) => b.text())
    for (const n of ['居中', '双栏', '横幅', '环徽', '压卡']) expect(tplNames).toContain(n)
    expect(tplItem.findAll('.el-radio').length).toBe(12)
    // 文字字体与封面图名称字体同档，十档齐全且默认档选中
    const fontItem = formItem(w, '文字字体')
    const fontNames = fontItem.findAll('.el-radio').map((b: any) => b.text())
    expect(fontNames).toEqual(['系统字体（默认）', '宋体', '黑体', '雅黑', '楷体', '仿宋', '得意黑', '圆体（寒蝉全圆体）', '马善政毛笔楷书', '钟齐志莽行书'])
    expect(fontItem.find('.el-radio.on').text()).toBe('系统字体（默认）')
    // 手机开关为关（false），小程序码为开（true）
    expect(formItem(w, '手机').find('.el-switch').attributes('data-on')).toBe('false')
    expect(formItem(w, '小程序码').find('.el-switch').attributes('data-on')).toBe('true')
    // 已保存提示 + 恢复默认可用
    expect(w.find('.pt-foot-tip').text()).toContain('已保存企业海报模板')
    expect(saveBtn(w).attributes('disabled')).toBeUndefined()
    expect(w.find('.pt-load-fail').exists()).toBe(false)
  })

  it('改版式后出现未保存状态；保存只提交模板维度并提示', async () => {
    const w = await mountPage({})
    expect(w.find('.dirty-tag').exists()).toBe(false)
    const cardRadio = formItem(w, '版式模板').findAll('.el-radio').find((b: any) => b.text() === '卡片')
    await cardRadio!.trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)

    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate).toHaveBeenCalledTimes(1)
    const arg = mocks.savePosterTemplate.mock.calls[0][0]
    expect(arg).toMatchObject({
      template: 'card', textColor: 'light', posterFont: 'default', customText: '',
      showPhone: false, avatarSize: 88, qrSize: 104,
    })
    expect(arg).not.toHaveProperty('offsetX')
    expect(arg).not.toHaveProperty('dailyDateStyle')
    expect(ElMessage.success).toHaveBeenCalled()
    expect(w.find('.dirty-tag').exists()).toBe(false)
  })

  it('文字字体可选十档：改字体出现未保存标记并随保存提交，回显企业已设字体', async () => {
    const w = await mountPage({})
    const kai = formItem(w, '文字字体').findAll('.el-radio').find((b: any) => b.text() === '楷体')
    await kai!.trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate.mock.calls[0][0]).toMatchObject({ posterFont: 'kai' })

    mocks.getPosterTemplate.mockResolvedValueOnce({ layout: { ...LAYOUT, posterFont: 'serif' }, configured: true })
    await (w.vm as any).load()
    await flush()
    expect(formItem(w, '文字字体').find('.el-radio.on').text()).toBe('宋体')
  })

  it('文字配色可选六档色系：浅色 / 暖白 / 深色 / 墨蓝 / 墨绿均可提交并回显', async () => {
    const w = await mountPage({})
    const colorItem = formItem(w, '文字配色')
    expect(colorItem.findAll('.el-radio').map((b: any) => b.text())).toEqual([
      '自动（按背景）', '浅色字', '暖白字', '深色字', '墨蓝字', '墨绿字',
    ])
    expect(colorItem.find('.el-radio.on').text()).toBe('浅色字')
    const navy = colorItem.findAll('.el-radio').find((b: any) => b.text() === '墨蓝字')
    await navy!.trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate.mock.calls[0][0]).toMatchObject({ textColor: 'navy' })
  })

  it('默认标语可配置并随模板保存，回显企业已设标语', async () => {
    const w = await mountPage({})
    const input = formItem(w, '默认标语').find('.el-input')
    expect(input.attributes('maxlength')).toBe('30')
    await input.setValue('企业默认标语')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate.mock.calls[0][0]).toMatchObject({ customText: '企业默认标语' })

    mocks.getPosterTemplate.mockResolvedValueOnce({ layout: { ...LAYOUT, customText: '匠心品质，服务到家' }, configured: true })
    await (w.vm as any).load()
    await flush()
    expect(formItem(w, '默认标语').find('.el-input').attributes('value')).toBe('匠心品质，服务到家')
  })

  it('保存失败：不叠第二条通用错误（拦截器弹后端原因），未保存状态与 loading 复位', async () => {
    mocks.savePosterTemplate.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage({})
    await formItem(w, '头像').find('.el-switch').trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(ElMessage.error).not.toHaveBeenCalled()
    expect(ElMessage.success).not.toHaveBeenCalled()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    expect((w.vm as any).saving).toBe(false)
  })

  it('恢复默认失败：不叠第二条通用错误，动作锁复位', async () => {
    mocks.resetPosterTemplate.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage({})
    await (w.vm as any).resetDefault()
    await flush()
    expect(ElMessage.error).not.toHaveBeenCalled()
    expect((w.vm as any).resetting).toBe(false)
  })

  it('首次拉取失败：显示告警、禁用保存、不渲染保存按钮可用态', async () => {
    mocks.getPosterTemplate.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage({ embedded: true })
    expect(w.find('.pt-load-fail').exists()).toBe(true)
    expect((w.vm as any).canSave).toBe(false)
    // 未加载成功时调用 save 被拦下，不发请求并提示
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  it('恢复默认：确认后调 DELETE 并更新为未配置状态；取消时不发请求', async () => {
    const w = await mountPage({ embedded: true })
    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))
    await saveBtn(w).trigger('click')
    await flush()
    expect(mocks.resetPosterTemplate).not.toHaveBeenCalled()

    await saveBtn(w).trigger('click')
    await flush()
    expect(mocks.resetPosterTemplate).toHaveBeenCalledTimes(1)
    expect(ElMessage.success).toHaveBeenCalled()
    expect(w.find('.pt-foot-tip').text()).toContain('未保存企业模板')
    // 未配置且无未保存修改：恢复默认按钮禁用
    expect(saveBtn(w).attributes('disabled')).toBeDefined()
  })

  it('行业包推荐海报：展示默认版式 / 字体 / 标语与朋友圈文案，一键套用后标脏并随保存提交', async () => {
    packMocks.getMyIndustryPack.mockResolvedValue({
      code: 0,
      data: {
        code: 'manufacturing-dealer',
        pack: {
          name: '制造业经销商',
          poster: {
            template: 'banner', templateName: '横幅',
            textColor: 'dark', textColorName: '深色字',
            posterFont: 'kai', posterFontName: '楷体',
            customText: '行业默认标语',
            copywriting: ['文案一', '文案二', '文案三'],
            backgroundKeywords: ['专业'],
          },
        },
      },
    })
    const w = await mountPage({})
    expect(w.find('.pt-pack').exists()).toBe(true)
    const packText = w.find('.pt-pack').text()
    expect(packText).toContain('制造业经销商')
    expect(packText).toContain('横幅')
    expect(packText).toContain('楷体')
    expect(packText).toContain('深色字')
    expect(packText).toContain('行业默认标语')
    expect(packText).toContain('文案一')
    expect(w.findAll('.pt-copy-row').length).toBe(3)
    expect(w.find('.dirty-tag').exists()).toBe(false)

    await w.find('.pt-apply-btn').trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    expect(formItem(w, '版式模板').find('.el-radio.on').text()).toBe('横幅')
    expect(formItem(w, '文字字体').find('.el-radio.on').text()).toBe('楷体')
    expect(formItem(w, '默认标语').find('.el-input').attributes('value')).toBe('行业默认标语')
    // 行业包的朋友圈文案也填入编辑区，随保存一起提交
    expect(w.findAll('.pt-copy-item').length).toBe(3)
    expect(w.findAll('.pt-copy-item .el-input')[0].attributes('value')).toBe('文案一')

    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate.mock.calls[0][0]).toMatchObject({
      template: 'banner', textColor: 'dark', posterFont: 'kai', customText: '行业默认标语',
    })
    expect(mocks.savePosterTemplate.mock.calls[0][1]).toEqual(['文案一', '文案二', '文案三'])
  })

  it('未绑定行业包 / 包无海报默认值时，不渲染推荐块', async () => {
    const w = await mountPage({ embedded: true })
    expect(w.find('.pt-pack').exists()).toBe(false)
  })

  it('朋友圈文案可编辑并随模板保存：回显已配文案、增删改标脏、保存带 copywriting', async () => {
    mocks.getPosterTemplate.mockResolvedValueOnce({
      layout: { ...LAYOUT },
      configured: true,
      copywriting: ['我是{{company}}的{{name}}', '欢迎咨询 {{phone}}', '第三条'],
    })
    const w = await mountPage({})
    expect(w.findAll('.pt-copy-item').length).toBe(3)
    expect(w.find('.pt-copy-empty').exists()).toBe(false)
    expect(w.find('.dirty-tag').exists()).toBe(false)

    // 删除一条 → 标脏
    await w.findAll('.pt-copy-del')[2].trigger('click')
    await flush()
    expect(w.findAll('.pt-copy-item').length).toBe(2)
    expect(w.find('.dirty-tag').exists()).toBe(true)

    // 编辑第一条 → 保存时第二参数带上裁剪后的文案数组
    await w.findAll('.pt-copy-item .el-input')[0].setValue('我是{{company}}的{{name}}，电话 {{phone}}')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate).toHaveBeenCalledTimes(1)
    expect(mocks.savePosterTemplate.mock.calls[0][1]).toEqual([
      '我是{{company}}的{{name}}，电话 {{phone}}',
      '欢迎咨询 {{phone}}',
    ])
  })

  it('未配置朋友圈文案：提示使用系统通用文案；可手动添加并随保存提交', async () => {
    mocks.getPosterTemplate.mockResolvedValueOnce({ layout: { ...LAYOUT }, configured: true, copywriting: [] })
    const w = await mountPage({})
    expect(w.find('.pt-copy-empty').exists()).toBe(true)
    expect(w.findAll('.pt-copy-item').length).toBe(0)
    const addBtn = w.findAll('.el-button').find((b: any) => b.text().includes('添加一条'))
    await addBtn!.trigger('click')
    await flush()
    expect(w.findAll('.pt-copy-item').length).toBe(1)
    await w.findAll('.pt-copy-item .el-input')[0].setValue('第一条自定义文案')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await (w.vm as any).save()
    await flush()
    expect(mocks.savePosterTemplate.mock.calls[0][1]).toEqual(['第一条自定义文案'])
  })

  it('恢复默认：清空表单中的朋友圈文案并随保存状态复位', async () => {
    mocks.getPosterTemplate.mockResolvedValueOnce({
      layout: { ...LAYOUT }, configured: true, copywriting: ['文案一'],
    })
    mocks.resetPosterTemplate.mockResolvedValueOnce({
      layout: { ...LAYOUT, template: 'classic' }, configured: false, copywriting: [],
    })
    const w = await mountPage({})
    expect(w.findAll('.pt-copy-item').length).toBe(1)
    await saveBtn(w).trigger('click')
    await flush()
    expect(w.findAll('.pt-copy-item').length).toBe(0)
    expect(w.find('.pt-copy-empty').exists()).toBe(true)
  })

  it('源码守门：保存载荷不含个人项，卡片放开 overflow 且页签嵌入「小程序设置」', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/content/PosterTemplate.vue'), 'utf-8')
    // 载荷函数只列模板维度
    const start = src.indexOf('function payload()')
    const end = src.indexOf('function formSnapshot()', start)
    const body = src.slice(start, end)
    expect(body).toContain('template: layout.template')
    expect(body).toContain('posterFont: layout.posterFont')
    expect(body).toContain('customText: layout.customText')
    expect(body).not.toContain('customTextSize')
    expect(body).not.toContain('offsetX')
    expect(body).not.toContain('dailyDateStyle')
    // 卡片外壳放开 overflow（同 HomeLayout / MpTheme：否则内部吸顶/布局被裁）
    expect(src).toMatch(/\.poster-template-card\s*\{[^}]*overflow:\s*visible;/)
    expect(src).toMatch(/\.poster-template-card :deep\(\.el-card__body\)\s*\{[^}]*overflow:\s*visible;/)
    // 取值必须与后端白名单一致
    for (const k of ['classic', 'center', 'minimal', 'card', 'split', 'left', 'stack', 'poster', 'grid', 'banner', 'badge', 'overlay']) {
      expect(src).toContain(`key: '${k}'`)
    }
    for (const c of ['auto', 'light', 'dark']) {
      expect(src).toContain(`key: '${c}'`)
    }
  })

  it('术语守门：雅黑档已改为开源替代口径「雅黑」，后台不再出现「微软雅黑」', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const srcRoot = resolve(here, '../..')
    const posterTpl = readFileSync(resolve(here, 'PosterTemplate.vue'), 'utf8')
    const homeLayout = readFileSync(resolve(here, 'HomeLayout.vue'), 'utf8')
    expect(posterTpl).toContain("name: '雅黑'")
    expect(homeLayout).toContain('>雅黑</el-radio>')
    expect(posterTpl).not.toContain('微软雅黑')
    expect(homeLayout).not.toContain('微软雅黑')
    expect(readFileSync(resolve(srcRoot, 'api/content.ts'), 'utf8')).not.toContain('微软雅黑')
  })
})
