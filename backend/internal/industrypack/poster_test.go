package industrypack

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 12 个内置包都必须带海报默认值与 3~5 条朋友圈文案模板：
// 行业包海报化（P0-1）的承诺是「开通后企业海报模板自动得到行业默认值」，
// 漏配一个包就会有一类客户开箱海报仍是通用经典版式。
func TestAllPacksCarryPosterDefaults(t *testing.T) {
	list, err := All()
	require.NoError(t, err)
	for _, p := range list {
		require.NotNil(t, p.Poster, "%s 缺少 poster 默认值", p.Code)
		require.NotEmpty(t, p.Poster.Template, "%s 缺少推荐版式", p.Code)
		require.NotEmpty(t, p.Poster.CustomText, "%s 缺少默认标语", p.Code)
		require.GreaterOrEqual(t, len(p.Poster.Copywriting), MinPosterCopyCount, "%s 朋友圈文案不足 3 条", p.Code)
		require.LessOrEqual(t, len(p.Poster.Copywriting), MaxPosterCopyCount, "%s 朋友圈文案超过 5 条", p.Code)
	}
}

func validPosterPack() *Pack {
	return &Pack{
		Code: "poster-test", Name: "海报测试", Version: "1.0.0", Status: StatusStable,
		Appearance: Appearance{StyleID: "default"},
		Categories: []Category{{Name: "分类一", Sort: 1}},
		Poster: &Poster{
			Template:    "banner",
			TextColor:   "auto",
			PosterFont:  "sans",
			CustomText:  "专业服务 · 值得信赖",
			Copywriting: []string{"文案一", "文案二", "文案三"},
		},
	}
}

func TestValidatePoster(t *testing.T) {
	require.NoError(t, validate(validPosterPack()))

	cases := []struct {
		name   string
		mutate func(*Poster)
		want   string
	}{
		{"未知版式", func(p *Poster) { p.Template = "hologram" }, "poster.template"},
		{"非法配色", func(p *Poster) { p.TextColor = "rainbow" }, "poster.textColor"},
		{"未知字体", func(p *Poster) { p.PosterFont = "comic-sans" }, "poster.posterFont"},
		{"标语超长", func(p *Poster) {
			p.CustomText = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十"
		}, "poster.customText"},
		{"标语首尾空白", func(p *Poster) { p.CustomText = " 标语 " }, "首尾有空白"},
		{"文案不足 3 条", func(p *Poster) { p.Copywriting = []string{"一", "二"} }, "必须是 3~5 条"},
		{"文案超过 5 条", func(p *Poster) {
			p.Copywriting = []string{"一", "二", "三", "四", "五", "六"}
		}, "必须是 3~5 条"},
		{"文案为空串", func(p *Poster) { p.Copywriting = []string{"一", " ", "三"} }, "为空"},
		{"文案重复", func(p *Poster) { p.Copywriting = []string{"一", "二", "一"} }, "重复"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := validPosterPack()
			cp := *p.Poster
			cp.Copywriting = append([]string(nil), p.Poster.Copywriting...)
			p.Poster = &cp
			tc.mutate(p.Poster)
			err := validate(p)
			require.Error(t, err)
			require.Contains(t, err.Error(), tc.want)
		})
	}

	// 未声明 poster 的老包仍然合法（老历史快照 / 旧包卡）
	p := validPosterPack()
	p.Poster = nil
	require.NoError(t, validate(p))
}

func TestPosterSnapshotRoundTripAndLegacyCompat(t *testing.T) {
	p := validPosterPack()
	s := BuildSnapshot(p)
	require.NotNil(t, s.Poster)
	require.Equal(t, "banner", s.Poster.Template)
	require.Equal(t, "sans", s.Poster.PosterFont)
	require.Equal(t, "auto", s.Poster.TextColor)
	require.Equal(t, "专业服务 · 值得信赖", s.Poster.CustomText)

	raw, err := EncodeSnapshot(s)
	require.NoError(t, err)
	got, err := DecodeSnapshot(raw)
	require.NoError(t, err)
	require.Equal(t, s, *got)

	// 老快照没有 poster 键：不能报错，Poster 为 nil。
	legacy, err := DecodeSnapshot(`{"version":"1.0.0","layout":{"styleId":"default"},"categories":[]}`)
	require.NoError(t, err)
	require.Nil(t, legacy.Poster)
}
