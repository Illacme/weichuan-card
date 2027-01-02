package migrate

// 纯净基线守门：顶层 0001_init.sql 必须是「纯净终态 schema」——
// 只有 CREATE TABLE，不含任何 ALTER / 数据 UPDATE / DROP / INSERT。
//
// 背景：商用把当前版本固化为产品初始版，全新安装走纯净 DDL，升级安装走
// history/ 的 102 个增量。基线与 history 的结构等价由真实 MySQL 对账测试
// （clean_schema_parity_test.go，CI backend-mysql job）保证——那是最强验证。
// 当前 history 121 个增量、基线 42 张表。
// 本测试是零依赖的静态防线，挡住「有人把历史拼接版、或夹带数据搬迁的 SQL
// 重新写回基线」这类回退：拼接版能在空库跑通，但会让交付物重新背上历史包袱。

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBaselineIsCleanSchema(t *testing.T) {
	dir, err := migrationsDir()
	require.NoError(t, err)

	baseline, err := os.ReadFile(filepath.Join(dir, "0001_init.sql"))
	require.NoError(t, err, "顶层基线文件 0001_init.sql 必须存在")
	// 剥掉行注释再判：注释里出现 "setting.update" 之类字样说明不了脚本行为。
	var codeLines []string
	for _, ln := range strings.Split(string(baseline), "\n") {
		s := strings.TrimSpace(ln)
		if s != "" && !strings.HasPrefix(s, "--") {
			codeLines = append(codeLines, s)
		}
	}
	code := strings.ToUpper(strings.Join(codeLines, "\n"))

	// 出现下列任一关键字就说明历史 DDL/DML 被混进了全新安装脚本。
	for _, banned := range []string{
		"ALTER TABLE", "DROP TABLE", "RENAME TABLE",
		"INSERT INTO", "UPDATE ", "DELETE FROM", "REPLACE INTO",
		"CREATE INDEX", "CREATE UNIQUE INDEX",
	} {
		require.NotContains(t, code, banned,
			"纯净基线里不该出现 %q：全新安装只要最终态建表，历史演进归 history/", banned)
	}

	// 正向：必须是若干 CREATE TABLE IF NOT EXISTS，且数量与 history 推演一致。
	createRe := regexp.MustCompile(`(?i)CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+[a-z_][a-z0-9_]*`)
	tables := createRe.FindAllString(string(baseline), -1)
	require.Len(t, tables, 42, "纯净基线应恰好 42 张表（history 建 42 张，0055 删 1 张；0083 增 3 张自定义字段表、0085 增行业包启停覆盖表、0088 增企业注册申请表、0096 增员工名片样式覆盖表、0097 增企业海报模板表、0100 增企业微信群机器人配置表、0101 增线索跟进记录表、0103 增企业微信自建应用配置表、0105 增通知通道投递状态表、0110 增每周经营周报快照表、0122 增企业资质荣誉表）")

	// 归档目录必须仍在：它既是升级路径的真值源，也是老库逃生门。
	entries, err := os.ReadDir(filepath.Join(dir, "history"))
	require.NoError(t, err, "history 归档目录必须存在（升级路径与老库逃生门依赖它）")
	n := 0
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".sql" {
			n++
		}
	}
	require.Equal(t, 125, n, "history 应保留全部 125 个历史增量（0086 源码目录 + 0087 接入方式 + 0088 企业注册申请表 + 0089 微信 openid 所属 AppID + 0090 弹码入口开关 + 0091 埋点企业维度 + 0092 弹码标识与弹层背景 + 0093 精选案例手势滑动开关 + 0094 门户员工名片墙开关 + 0095 名片卡背景 + 0096 分享封面与员工自助 + 0097 企业海报模板与跟随开关 + 0098 管理员线索已读水位 + 0099 提醒未送达标记 + 0100 企业微信群机器人配置 + 0101 线索跟进记录时间线 + 0102 线索到点跟进提醒去重标记 + 0103 企业微信自建应用定向提醒 + 0104 钉钉企业内部应用定向提醒 + 0105 通知通道投递状态 + 0106 按人通道偏好 + 0107 飞书自建应用定向提醒 + 0108 名片首页海报卡片开关 + 0109 企业海报模板朋友圈文案 + 0110 每周经营周报快照与去重 + 0111 周报海报使用统计 + 0112 周报发起分享次数 + 0113 独立版企业门面副标题 + 0114 裸启动入口语义收口为企业门户页 + 0115 新企业门户员工名片墙默认关闭 + 0116 企业级转发标题模板 + 0117 平台门户企业卡片展示字段 + 0121 企业门户页资质荣誉分类配置 + 0122 资质荣誉独立表并下线 0121 分类配置 + 0124 门户页访客留资承接方配置 + 0125 企业门户页专属门面配置 + 0126 门户页中间板块顺序 + 0127 精选案例与业务服务拆分 + 0128 门户页联系方式拆分与板块标题 + 0130 业绩分类导航与精选案例分类胶囊）")
}
