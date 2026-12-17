package industrypack

// 默认封面优化守门：3 处语义修正 + 每包统一配色族；外观升版后再钉一次最终清单。
// 这里把最终清单逐项钉住，防止改包时只改一半：某个分类漏换、某包混入另一种
// 配色变体，都会在新开通企业的默认封面上直接暴露。

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/assets"
)

func TestShippedPackDefaultIconsOptimized(t *testing.T) {
	type packWant struct {
		version string // 老包 1.4.0（封面 1.2.0 + 外观 1.3.0 + 浓度 1.4.0）；新包 1.2.0（封面首发 + 外观 1.1.0 + 浓度 1.2.0）
		suffix  string // 空串表示 clean 基础 id；其余是 -warm / -gold / -soft
		byCat   map[string]string
	}
	want := map[string]packWant{
		"auto-service": {
			version: "1.4.0",
			suffix:  "-gold",
			byCat: map[string]string{
				"整车销售": "icon-car-gold",
				"维修保养": "icon-wrench-gold",
				"美容改装": "icon-spray-can-gold",
				"道路救援": "icon-life-buoy-gold",
				"客户案例": "icon-thumbs-up-gold",
			},
		},
		"education-training": {
			version: "1.4.0",
			suffix:  "-soft",
			byCat: map[string]string{
				"课程体系": "icon-graduation-cap-soft",
				"师资团队": "icon-book-user-soft",
				"学员风采": "icon-award-soft",
				"招生动态": "icon-megaphone-soft",
			},
		},
		"engineering-electrical": {
			version: "1.4.0",
			suffix:  "",
			byCat: map[string]string{
				"居住住宅":  "icon-building-2",
				"政务办公":  "icon-landmark",
				"医院、学校": "icon-hospital",
				"商业、酒店": "icon-shopping-bag",
				"公共交通":  "icon-bus",
				"生产制造":  "icon-factory",
				"仓储物流":  "icon-warehouse",
				"私人住宅":  "icon-house",
			},
		},
		"life-service": {
			version: "1.4.0",
			suffix:  "-warm",
			byCat: map[string]string{
				"家庭保洁": "icon-spray-can-warm",
				"维修安装": "icon-wrench-warm",
				"清洗养护": "icon-droplet-warm",
				"搬家收纳": "icon-truck-warm",
			},
		},
		"manufacturing-dealer": {
			version: "1.4.0",
			suffix:  "",
			byCat: map[string]string{
				"经销商":  "icon-handshake",
				"工程项目": "icon-hard-hat",
				"售后网点": "icon-headset",
				"设备维保": "icon-wrench",
			},
		},
		"medical-health": {
			version: "1.4.0",
			suffix:  "-soft",
			byCat: map[string]string{
				"诊疗科室": "icon-hospital-soft",
				"专家团队": "icon-users-soft",
				"特色诊疗": "icon-microscope-soft",
				"康复案例": "icon-heart-handshake-soft",
				"设备环境": "icon-activity-soft",
			},
		},
		"real-estate-agency": {
			version: "1.4.0",
			suffix:  "-gold",
			byCat: map[string]string{
				"二手房源": "icon-house-gold",
				"新房楼盘": "icon-building-2-gold",
				"租赁房源": "icon-lock-gold",
				"成交案例": "icon-scroll-text-gold",
			},
		},
		"retail-store": {
			version: "1.4.0",
			suffix:  "-soft",
			byCat: map[string]string{
				"门店":   "icon-store-soft",
				"新品":   "icon-sparkles-soft",
				"活动":   "icon-party-popper-soft",
				"会员服务": "icon-gift-soft",
			},
		},
		// 第三批扩展包默认封面首发即成套，后因行业外观升 1.1.0、浓度升 1.2.0。
		"logistics-express": {
			version: "1.2.0",
			suffix:  "-gold",
			byCat: map[string]string{
				"仓储配送":  "icon-warehouse-gold",
				"干线运输":  "icon-truck-gold",
				"冷链冷藏":  "icon-snowflake-gold",
				"集装箱货运": "icon-container-gold",
				"装卸搬运":  "icon-forklift-gold",
			},
		},
		"it-tech": {
			version: "1.2.0",
			suffix:  "-soft",
			byCat: map[string]string{
				"软件研发":  "icon-binary-soft",
				"芯片半导体": "icon-cpu-soft",
				"数据服务":  "icon-database-soft",
				"机房运维":  "icon-server-soft",
				"智能网络":  "icon-wifi-soft",
			},
		},
		"energy-environment": {
			version: "1.2.0",
			suffix:  "-warm",
			byCat: map[string]string{
				"电力工程":  "icon-zap-warm",
				"光伏太阳能": "icon-sun-warm",
				"风力发电":  "icon-wind-warm",
				"水务水利":  "icon-droplet-warm",
				"环保节能":  "icon-leaf-warm",
			},
		},
		"security-fire": {
			version: "1.2.0",
			suffix:  "-soft",
			byCat: map[string]string{
				"视频监控": "icon-cctv-soft",
				"消防设备": "icon-fire-extinguisher-soft",
				"应急警报": "icon-siren-soft",
				"门禁锁护": "icon-lock-soft",
				"安防保障": "icon-shield-check-soft",
			},
		},
	}

	packs, err := All()
	require.NoError(t, err)
	require.Len(t, packs, len(want), "内置包数量变化需同步更新本测试")

	for _, p := range packs {
		w, ok := want[p.Code]
		if !ok {
			t.Errorf("包 %q 不在默认封面优化清单里", p.Code)
			continue
		}
		require.Equal(t, w.version, p.Version, "包 %q 版本与清单不符", p.Code)
		require.Len(t, p.Categories, len(w.byCat), "包 %q 分类数量变了", p.Code)

		for _, c := range p.Categories {
			expected, ok := w.byCat[c.Name]
			if !ok {
				t.Errorf("包 %q 分类 %q 不在优化清单里", p.Code, c.Name)
				continue
			}
			require.Equal(t, expected, c.IconAssetID, "包 %q 分类 %q 的默认封面不对", p.Code, c.Name)
			require.Equal(t, w.suffix, iconVariantSuffix(c.IconAssetID),
				"包 %q 分类 %q 混入了别的配色变体", p.Code, c.Name)

			item, findErr := assets.Find(c.IconAssetID)
			require.NoError(t, findErr, "包 %q 分类 %q 的素材 %q 不存在", p.Code, c.Name, c.IconAssetID)
			require.Equal(t, "icon", item.Category, "包 %q 分类 %q 只能引用 icon 素材", p.Code, c.Name)
		}
	}
}

// iconVariantSuffix 只认素材库现有的三种带后缀配色；clean 基础 id 返回空串。
func iconVariantSuffix(id string) string {
	for _, suffix := range []string{"-warm", "-gold", "-soft"} {
		if strings.HasSuffix(id, suffix) {
			return suffix
		}
	}
	return ""
}
