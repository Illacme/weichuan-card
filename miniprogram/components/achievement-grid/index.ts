import { onThumbError } from '../../utils/thumb'

Component({
  options: { addGlobalClass: true },
  properties: {
    categories: Array,
    staffId: Number, // 从首页透传，子页分享/返回名片用（跳转页文档 §5）
    // 是否在封面图**下方**再显示一行名称。缺省 false：设计稿把名称画进了封面图，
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
        '/pages/project/list/list?categoryId=' +
        e.currentTarget.dataset.id +
        (this.data.staffId ? '&staffId=' + this.data.staffId : '')
      wx.navigateTo({ url })
    },
  },
})
