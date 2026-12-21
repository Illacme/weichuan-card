// Command tenant-clone 一次性把某租户（默认朗汇 id=1）从源库完整克隆到目标库，
// 目标企业用新 id（101），并跨 PII_ENC_KEY 重加密所有个人可识别字段。
//
// 为什么不用 mysqldump 直接搬：两站 PII_ENC_KEY 不同，密文和盲索引在目标站
// 解不开也搜不到（员工登录报「账号不存在」，且无任何报错）。必须解密成明文后
// 用目标密钥重新加密 + 重算盲索引。工具复用 internal/pii 原语，口径与运行时一致。
//
// 设计要点：
//   - 整行按列名复制（不依赖两库列顺序），主键原值保留，故 category_id/staff_id
//     等行内引用天然对得上；只有 company.id 与各行 company_id 从 src 映射到 dst。
//   - 先占位 1..(dst-1) 的企业（默认 100 家），再克隆目标租户为 dst（101）。
//   - 所有字符串里的租户私有路径 "t/<src>/" 替换为 "t/<dst>/"（共享目录 p/、/uploads/ 不动）。
//   - 默认 dry-run，只读并打印将做的事；--apply 才在目标库用单事务写入。
//
// 用法：
//   tenant-clone --src-env <源 runtime.env> --dst-env <目标 runtime.env> \
//     --src-cid 1 --dst-cid 101 --placeholders 100 [--apply]
package main

import (
	"database/sql"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	_ "github.com/go-sql-driver/mysql"
	"weichuan/internal/pii"
)

// 需要逐行复制的表（顺序无关，无物理外键）。占位企业只写 company，不写这些。
var tables = []string{
	"company", "company_infos", "company_profiles", "company_wx_app",
	"achievement_categories", "project_cases", "biz_services", "employees",
	"home_layouts", "poster_prefs", "open_applies", "card_modify_applies",
	"storage_usage", "admins", "tenant_license",
}

// PII 密文列 → 对应明文盲索引列。重加密时：解密密文列得明文，再用目标密钥
// 重新 Encrypt 密文列、BlindIndex 盲索引列。snapshot 类无盲索引，单列处理。
var piiPairs = map[string][][2]string{
	"employees": {
		{"name", "name_bidx"}, {"phone", "phone_bidx"}, {"phone2", "phone2_bidx"},
		{"email", "email_bidx"}, {"nickname", "nickname_bidx"},
	},
	"open_applies": {
		{"name", "name_bidx"}, {"phone", "phone_bidx"}, {"phone2", "phone2_bidx"},
		{"email", "email_bidx"}, {"nickname", "nickname_bidx"},
	},
}

// 只有密文、无盲索引的列（JSON 快照整体加密）。
var piiCipherOnly = map[string][]string{
	"card_modify_applies": {"snapshot"},
}

type envFile map[string]string

func parseEnv(path string) (envFile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	m := envFile{}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if i := strings.IndexByte(line, '='); i > 0 {
			m[strings.TrimSpace(line[:i])] = strings.TrimSpace(line[i+1:])
		}
	}
	return m, nil
}

func columns(db *sql.DB, table string) ([]string, error) {
	rows, err := db.Query("SHOW COLUMNS FROM `" + table + "`")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }() // 只读查询，关闭错误无需处理
	var cols []string
	for rows.Next() {
		var field, ctype, null, key, extra string
		var def sql.NullString
		if err := rows.Scan(&field, &ctype, &null, &key, &def, &extra); err != nil {
			return nil, err
		}
		cols = append(cols, field)
	}
	return cols, rows.Err()
}

type rowData map[string]any

func readRows(db *sql.DB, table string, cols []string, where string, args ...any) ([]rowData, error) {
	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i] = "`" + c + "`"
	}
	q := "SELECT " + strings.Join(quoted, ",") + " FROM `" + table + "` " + where
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }() // 只读查询，关闭错误无需处理
	ptrs := make([]any, len(cols))
	buf := make([]sql.RawBytes, len(cols))
	for i := range buf {
		ptrs[i] = &buf[i]
	}
	var out []rowData
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		r := rowData{}
		for i, c := range cols {
			if buf[i] == nil {
				r[c] = nil
			} else {
				r[c] = string(buf[i]) // 全按字符串读，写回时按列类型交给 MySQL
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// asStr 把行值转成字符串（NULL→空串）。
func asStr(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

// normalizeDate 把 RFC3339（如 2026-10-28T06:05:57Z）转成 MySQL DATETIME 接受的
// "2026-10-28 06:05:57"。gorm 时间列在源库读出来是 RFC3339 字符串，直接写 MySQL
// DATETIME 会报 Error 1292。非时间字符串一字不动。
func normalizeDate(s string) string {
	if len(s) >= 20 && s[4] == '-' && s[7] == '-' && (s[10] == 'T' || s[10] == ' ') {
		t, err := time.Parse(time.RFC3339, s)
		if err == nil {
			return t.Format("2006-01-02 15:04:05")
		}
		// "2006-01-02 15:04:05.123 +0800 CST" 等非 RFC3339 时间形态
		if t2, err2 := time.Parse("2006-01-02 15:04:05.999999999 -0700 MST", s); err2 == nil {
			return t2.Format("2006-01-02 15:04:05")
		}
	}
	return s
}

func main() {
	srcEnv := flag.String("src-env", "", "源站 runtime.env 路径")
	dstEnv := flag.String("dst-env", "", "目标站 runtime.env 路径")
	srcCID := flag.Int64("src-cid", 1, "源企业 id")
	dstCID := flag.Int64("dst-cid", 101, "目标企业 id")
	placeholders := flag.Int("placeholders", 100, "占位企业数（1..placeholders），0 表示不建")
	apply := flag.Bool("apply", false, "真正写入目标库（默认 dry-run 只读）")
	flag.Parse()

	if *srcEnv == "" || *dstEnv == "" {
		fmt.Fprintln(os.Stderr, "必须提供 --src-env 与 --dst-env")
		os.Exit(2)
	}
	se, err := parseEnv(*srcEnv)
	if err != nil {
		fatalf("读源 env: %v", err)
	}
	de, err := parseEnv(*dstEnv)
	if err != nil {
		fatalf("读目标 env: %v", err)
	}
	srcKey, dstKey := se["PII_ENC_KEY"], de["PII_ENC_KEY"]
	if err := pii.SetKey(srcKey); err != nil {
		fatalf("源 PII 密钥无效: %v", err)
	}
	if err := pii.SetKey(dstKey); err != nil {
		fatalf("目标 PII 密钥无效: %v", err)
	}
	dstKeyID := pii.CurrentKeyID()
	if err := pii.SetKey(srcKey); err != nil {
		fatalf("回切源 PII 密钥失败: %v", err)
	}
	srcKeyID := pii.CurrentKeyID()
	if srcKey == dstKey {
		fatalf("两站 PII_ENC_KEY 相同，本工具为跨密钥重设计，拒绝运行")
	}

	srcDB, err := sql.Open("mysql", se["DB_DSN"])
	if err != nil {
		fatalf("连源库: %v", err)
	}
	defer func() { _ = srcDB.Close() }() // 进程退出即释放
	dstDB, err := sql.Open("mysql", de["DB_DSN"])
	if err != nil {
		fatalf("连目标库: %v", err)
	}
	defer func() { _ = dstDB.Close() }() // 进程退出即释放
	if err := srcDB.Ping(); err != nil {
		fatalf("源库 ping: %v", err)
	}
	if err := dstDB.Ping(); err != nil {
		fatalf("目标库 ping: %v", err)
	}

	mode := "DRY-RUN"
	if *apply {
		mode = "APPLY"
	}
	fmt.Printf("模式=%s 企业映射 %d→%d 占位=%d\n", mode, *srcCID, *dstCID, *placeholders)
	fmt.Printf("源密钥指纹=%s 目标密钥指纹=%s\n", srcKeyID, dstKeyID)

	// 预检：目标库不能有目标企业，否则拒绝（避免重复初始化）
	var cnt int64
	if err := dstDB.QueryRow("SELECT COUNT(*) FROM company WHERE id=?", *dstCID).Scan(&cnt); err != nil {
		fatalf("预检目标企业: %v", err)
	}
	if cnt != 0 {
		fatalf("目标企业 id=%d 已存在，拒绝克隆（请先清空或换 id）", *dstCID)
	}
	var total int64
	if err := dstDB.QueryRow("SELECT COUNT(*) FROM company").Scan(&total); err != nil {
		fatalf("预检目标库 company: %v", err)
	}
	if total != 0 {
		fatalf("目标库 company 非空（%d 行），本工具要求空库初始化", total)
	}

	type snapshot struct {
		table string
		cols  []string
		rows  []rowData
	}
	var snaps []snapshot

	// 读取源数据（源密钥下，PII 密文保持原样；解密在转换阶段做）
	for _, t := range tables {
		cols, err := columns(srcDB, t)
		if err != nil {
			fatalf("读源表列 %s: %v", t, err)
		}
		where := "WHERE company_id=?"
		args := []any{*srcCID}
		if t == "company" {
			where, args = "WHERE id=?", []any{*srcCID}
		}
		if t == "admins" {
			where, args = "WHERE company_id=?", []any{*srcCID} // 只搬企业管理员，不碰平台超管
		}
		rows, err := readRows(srcDB, t, cols, where, args...)
		if err != nil {
			fatalf("读源表数据 %s: %v", t, err)
		}
		fmt.Printf("读取 %-22s %d 行\n", t, len(rows))
		snaps = append(snaps, snapshot{t, cols, rows})
	}

	// 转换：切到源密钥解密 + 自检盲索引，再切目标密钥重加密
	if err := pii.SetKey(srcKey); err != nil {
		fatalf("切源密钥: %v", err)
	}
	plainCache := map[string]map[int]map[string]string{} // table→rowIdx→列→明文
	piiChecks := 0
	for _, s := range snaps {
		pairs, ok := piiPairs[s.table]
		cipherOnly := piiCipherOnly[s.table]
		if !ok && len(cipherOnly) == 0 {
			continue
		}
		cache := map[int]map[string]string{}
		for i, r := range s.rows {
			cache[i] = map[string]string{}
			for _, p := range pairs {
				enc := asStr(r[p[0]])
				if enc == "" {
					continue
				}
				plain, err := pii.Decrypt(enc)
				if err != nil {
					fatalf("解密 %s 行%d 列%s 失败（源密钥不对？）: %v", s.table, i, p[0], err)
				}
				cache[i][p[0]] = plain
				// 用源密钥重算盲索引，必须与库里的值一致，证明明文与密钥都正确
				want := pii.BlindIndex(plain)
				got := asStr(r[p[1]])
				if got != "" && want != got {
					fatalf("源盲索引自检失败 %s 行%d 列%s", s.table, i, p[1])
				}
				piiChecks++
			}
			for _, c := range cipherOnly {
				enc := asStr(r[c])
				if enc == "" {
					continue
				}
				plain, err := pii.Decrypt(enc)
				if err != nil {
					fatalf("解密 %s 行%d 列%s 失败: %v", s.table, i, c, err)
				}
				cache[i][c] = plain
				piiChecks++
			}
		}
		plainCache[s.table] = cache
	}
	fmt.Printf("PII 解密自检通过 %d 项（源盲索引逐条反算一致）\n", piiChecks)

	// 切目标密钥，重加密 + 重算盲索引 + 路径/company_id 替换
	if err := pii.SetKey(dstKey); err != nil {
		fatalf("切目标密钥: %v", err)
	}
	for si := range snaps {
		s := &snaps[si]
		srcPrefix := fmt.Sprintf("t/%d/", *srcCID)
		dstPrefix := fmt.Sprintf("t/%d/", *dstCID)
		for _, r := range s.rows {
			// 路径替换（对所有字符串列）
			for k, v := range r {
				if sv, ok := v.(string); ok && strings.Contains(sv, srcPrefix) {
					r[k] = strings.ReplaceAll(sv, srcPrefix, dstPrefix)
				}
			}
			// company_id 映射
			if _, ok := r["company_id"]; ok {
				r["company_id"] = strconv.FormatInt(*dstCID, 10)
			}
			// company 主键映射
			if s.table == "company" {
				r["id"] = strconv.FormatInt(*dstCID, 10)
			}
		}
	}
	// 按行索引重加密（明文缓存以行号为键）
	for si := range snaps {
		s := &snaps[si]
		cache := plainCache[s.table]
		pairs := piiPairs[s.table]
		cipherOnly := piiCipherOnly[s.table]
		for i, r := range s.rows {
			for _, p := range pairs {
				plain, ok := cache[i][p[0]]
				if !ok || plain == "" {
					continue
				}
				enc, err := pii.Encrypt(plain)
				if err != nil {
					fatalf("加密 %s 行%d 列%s: %v", s.table, i, p[0], err)
				}
				r[p[0]] = enc
				r[p[1]] = pii.BlindIndex(plain)
			}
			for _, c := range cipherOnly {
				plain, ok := cache[i][c]
				if !ok || plain == "" {
					continue
				}
				enc, err := pii.Encrypt(plain)
				if err != nil {
					fatalf("加密 %s 行%d 列%s: %v", s.table, i, c, err)
				}
				r[c] = enc
			}
		}
	}

	fmt.Printf("转换完成：%d 张表，目标企业 id=%d（占位 1..%d）\n", len(snaps), *dstCID, *placeholders)
	if !*apply {
		fmt.Println("DRY-RUN 结束，未写库。加 --apply 真正执行。")
		return
	}

	// 写库：单事务，先占位企业，再按表写快照
	tx, err := dstDB.Begin()
	if err != nil {
		fatalf("开事务: %v", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()

	now := time.Now().Format("2006-01-02 15:04:05")
	for id := 1; id <= *placeholders; id++ {
		if int64(id) == *dstCID {
			continue // 目标企业由快照写入，避免重复
		}
		name := fmt.Sprintf("演示企业 %03d", id)
		if _, err := tx.Exec(
			"INSERT INTO company (id,name,short_name,login_code,status,created_at) VALUES (?,?,?,?,?,?)",
			id, name, name, "", "enabled", now); err != nil {
			fatalf("写占位企业 %d: %v", id, err)
		}
	}
	fmt.Printf("已写占位企业 %d 家\n", *placeholders)

	// 目标库各表列集合（可能与源库不同，按目标列名交集写）
	for _, s := range snaps {
		dcols, err := columns(dstDB, s.table)
		if err != nil {
			fatalf("读目标表列 %s: %v", s.table, err)
		}
		dset := map[string]bool{}
		for _, c := range dcols {
			dset[c] = true
		}
		// 交集：源快照列 ∩ 目标表列
		var use []string
		for _, c := range s.cols {
			if dset[c] {
				use = append(use, c)
			} else {
				fmt.Printf("  跳过目标缺失列 %s.%s\n", s.table, c)
			}
		}
		if len(use) == 0 {
			fatalf("表 %s 源目标无公共列", s.table)
		}
		quoted := make([]string, len(use))
		marks := make([]string, len(use))
		for i, c := range use {
			quoted[i], marks[i] = "`"+c+"`", "?"
		}
		stmt := fmt.Sprintf("INSERT INTO `%s` (%s) VALUES (%s)", s.table, strings.Join(quoted, ","), strings.Join(marks, ","))
		for i, r := range s.rows {
			vals := make([]any, len(use))
			for j, c := range use {
				v := r[c]
				if v == nil {
					vals[j] = nil
					continue
				}
				// 时间列统一转成 MySQL DATETIME 形态；其余按字符串交给 MySQL 转换
				vals[j] = normalizeDate(asStr(v))
			}
			if _, err := tx.Exec(stmt, vals...); err != nil {
				fatalf("写 %s 行%d: %v", s.table, i, err)
			}
		}
		fmt.Printf("写入 %-22s %d 行\n", s.table, len(s.rows))
	}

	if err := tx.Commit(); err != nil {
		fatalf("提交事务: %v", err)
	}
	committed = true
	fmt.Println("事务提交完成")

	// 写后核对：目标库各表 company_id=dstCID 行数应等于源快照行数
	fmt.Println("== 写后核对 ==")
	bad := 0
	for _, s := range snaps {
		where, args := "company_id=?", []any{*dstCID}
		if s.table == "company" {
			where, args = "id=?", []any{*dstCID}
		}
		var n int64
		if err := dstDB.QueryRow("SELECT COUNT(*) FROM `"+s.table+"` "+where, args...).Scan(&n); err != nil {
			fmt.Printf("  %s 核对失败: %v\n", s.table, err)
			bad++
			continue
		}
		want := int64(len(s.rows))
		if n != want {
			fmt.Printf("  ✗ %s 源=%d 目标=%d\n", s.table, want, n)
			bad++
		} else {
			fmt.Printf("  ✓ %s %d 行一致\n", s.table, n)
		}
	}
	if bad > 0 {
		fmt.Printf("核对有 %d 项不一致，请人工复查（事务已提交，必要时从备份恢复）\n", bad)
		os.Exit(1)
	}
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "FATAL: "+format+"\n", args...)
	os.Exit(1)
}
