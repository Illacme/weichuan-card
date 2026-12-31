import { onThumbError } from '../../utils/thumb'

Component({
  options: { addGlobalClass: true },
  properties: {
    services: Array,
    staffId: Number, // 从首页透传，子页分享/返回名片用（跳转页文档 §5）
    // 是否在封面图**下方**再显示一行标题。缺省 false：竖版卡把标题烧在了图内，
    // 再渲染就重复；客户换成不带字的素图后在后台打开（0050）。
    showName: { type: Boolean, value: false },
    // 封面图名称的对齐 / 字体档（0073），三处名称共用一套。缺省 default =
    // 不加任何规则、跟随当前整体风格，存量租户升级后逐像素不变。
    coverNameAlign: { type: String, value: 'default' },
    coverNameFont: { type: String, value: 'default' },
    // 楷体 / 仿宋动态子集加载成功后由首页下发 'font-family:WcPosterKai_xxxx;' 覆盖系统栈
    coverNameFontStyle: { type: String, value: '' },
    coverNameWeight: { type: String, value: 'default' },
    coverNameStyle: { type: String, value: 'default' },
    coverNameSize: { type: String, value: 'medium' },
  },
  methods: {
    onImgErr: onThumbError,
    onTap(e: any) {
      const url =
        '/pages/service/detail/detail?id=' +
        e.currentTarget.dataset.id +
        (this.data.staffId ? '&staffId=' + this.data.staffId : '')
      wx.navigateTo({ url })
    },
  },
})
