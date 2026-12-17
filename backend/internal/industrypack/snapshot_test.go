package industrypack

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBuildSnapshotUsesEffectiveDefaults(t *testing.T) {
	p, err := Get("engineering-electrical")
	require.NoError(t, err)
	s := BuildSnapshot(p)
	require.Equal(t, p.Version, s.Version)
	require.Equal(t, p.Appearance.StyleID, s.Layout.StyleID)
	require.Equal(t, p.Appearance.BrandColorID == nil, s.Layout.BrandColorID == nil)
	require.Equal(t, *p.Content.IntroTitle, s.Layout.IntroTitle)
	require.Equal(t, *p.Content.AchievementTitle, s.Layout.AchievementTitle)
	require.Equal(t, *p.Content.ServiceTitle, s.Layout.ServiceTitle)
	require.Equal(t, *p.Content.LeadEntryTitle, s.Layout.LeadEntryTitle)
	require.Equal(t, *p.Workflow.ShowLeadEntry, s.Layout.ShowLeadEntry)
	require.Equal(t, *p.Workflow.LeadPromiseDays, s.Layout.LeadPromiseDays)
	require.Len(t, s.Categories, len(p.Categories))
	for i, c := range p.Categories {
		require.Equal(t, SnapshotCategory{Name: c.Name, Sort: c.Sort}, s.Categories[i])
	}

	// nil 字段按建企业缺省（标题空串、留资入口开、承诺 0、色系 nil）
	empty := BuildSnapshot(&Pack{Code: "x", Version: "1.0.0"})
	require.Equal(t, "", empty.Layout.IntroTitle)
	require.Nil(t, empty.Layout.BrandColorID)
	require.True(t, empty.Layout.ShowLeadEntry)
	require.Zero(t, empty.Layout.LeadPromiseDays)
	require.NotNil(t, empty.Categories, "空分类也要序列化成 [] 而不是 null")
}

func TestSnapshotRoundTripAndStrictDecode(t *testing.T) {
	p, err := Get("engineering-electrical")
	require.NoError(t, err)
	s := BuildSnapshot(p)
	raw, err := EncodeSnapshot(s)
	require.NoError(t, err)

	got, err := DecodeSnapshot(raw)
	require.NoError(t, err)
	require.Equal(t, s, *got)

	_, err = DecodeSnapshot(`{"version":"1.0.0","unknown":1}`)
	require.Error(t, err, "未知键必须拒绝，快照漂移不能被静默吞掉")

	_, err = DecodeSnapshot(`{"layout":{}}`)
	require.Error(t, err, "缺版本号必须拒绝")

	_, err = DecodeSnapshot(`not json`)
	require.Error(t, err)
}
