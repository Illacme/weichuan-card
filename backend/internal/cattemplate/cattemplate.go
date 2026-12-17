// Package cattemplate 业绩分类模板：新建企业时自动复制一份的「分类骨架」。
//
// 为什么需要它：零数据版装完之后，平台超管建第二家企业时那家企业**一个分类都没有**，
// 企业管理员登录后第一页（经典业绩）是空的，得先自己建分类才能录案例——小程序那边
// 业绩页连 Tab 都渲染不出来。所以开通企业时必须给一份可用的骨架。
//
// 为什么单独成包而不是写死在 handler：演示数据包（internal/demoseed）用的是同一批
// 分类名，两处各写一份迟早漂移——某天演示数据叫「医院、学校」、新企业模板叫「医疗」，
// 而客户看到的两套东西本该是同一套。模板是叶子包（零依赖），两个使用方都引它。
//
// 模板只提供「名称 + 排序」，刻意不含图标与锁定标记，理由见 handler/companies.go
// 里 seedCategoryTemplate 的注释。
package cattemplate

// Category 模板里的一条分类：名称、排序与可选默认封面素材。
//
// IconAssetID 引用内嵌素材库的 icon 素材（assets.Item.ID），复用现成的 clean 档
// 通用图标，开通时由 seedCategoryTemplate 复制成企业自己的图。与行业包
// Category.IconAssetID 同语义（见 industrypack.Category），只是通用模板用的是
// 跨行业中性图形，行业包用各自行业的专属图形。
type Category struct {
	Name        string
	Sort        int
	IconAssetID string
}

// defaults 经典业绩八分类：跨行业通用骨架（2026-12-17 调整）。
//
// 老名单是工程建筑场景（居住住宅/政务办公/医院学校…），只有工程客户对号入座，
// 其余行业开通后第一眼就觉得「这不是我的分类」。新名单按业务动作命名，任何行业
// 客户改名即可对号入座（工程公司把「代表案例」改成「工程业绩」即可）。
// 数量保持 8：default 风格 4 列网格恰好两行排满，改数量会留半行空位。
//
// 本模板只服务「不选行业包」的新企业；行业包（如工程机电）自带各自行业的
// 分类骨架与封面素材，与本名单不再要求一致——两者用途不同，详见
// industrypack/pack_alignment_test.go 的说明。
var defaults = []Category{
	{Name: "代表案例", Sort: 1, IconAssetID: "icon-award"},
	{Name: "核心业务", Sort: 2, IconAssetID: "icon-briefcase"},
	{Name: "服务客户", Sort: 3, IconAssetID: "icon-heart-handshake"},
	{Name: "团队实力", Sort: 4, IconAssetID: "icon-users"},
	{Name: "资质荣誉", Sort: 5, IconAssetID: "icon-badge-check"},
	{Name: "合作品牌", Sort: 6, IconAssetID: "icon-handshake"},
	{Name: "服务网络", Sort: 7, IconAssetID: "icon-globe"},
	{Name: "客户评价", Sort: 8, IconAssetID: "icon-star"},
}

// Default 返回模板分类的副本。
//
// 返回副本而不是直接暴露 defaults：调用方会把它塞进 model 结构体、也可能就地改排序，
// 共享切片一旦被改，下一次开通企业拿到的就是上一次改过的版本——这种 bug 只在
// 「连续开通两家企业」时才现形。
func Default() []Category {
	out := make([]Category, len(defaults))
	copy(out, defaults)
	return out
}
