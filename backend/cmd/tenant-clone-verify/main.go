// Command tenant-clone-verify 只读校验克隆结果：用目标站密钥解密目标库 PII 密文，
// 验证明文可读、盲索引按目标密钥反算一致（=登录/检索一定能命中），并与源库明文逐字段比对。
package main

import (
	"database/sql"
	"flag"
	"fmt"
	"os"
	"strings"

	_ "github.com/go-sql-driver/mysql"
	"weichuan/internal/pii"
)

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

type emp struct {
	staffID int64
	enc     map[string]string
	bidx    map[string]string
}

var piiCols = [][2]string{
	{"name", "name_bidx"}, {"phone", "phone_bidx"}, {"phone2", "phone2_bidx"},
	{"email", "email_bidx"}, {"nickname", "nickname_bidx"},
}

func loadEmps(db *sql.DB, companyID int64) ([]emp, error) {
	cols := []string{"staff_id"}
	for _, p := range piiCols {
		cols = append(cols, p[0], p[1])
	}
	q := "SELECT " + strings.Join(cols, ",") + " FROM employees WHERE company_id=?"
	rows, err := db.Query(q, companyID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }() // 只读查询，关闭错误无需处理
	var out []emp
	for rows.Next() {
		var e emp
		e.enc = map[string]string{}
		e.bidx = map[string]string{}
		ptrs := []any{&e.staffID}
		vals := make([]sql.NullString, len(piiCols)*2)
		for i := range vals {
			ptrs = append(ptrs, &vals[i])
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		for i, p := range piiCols {
			e.enc[p[0]] = vals[i*2].String
			e.bidx[p[1]] = vals[i*2+1].String
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// plainOf 用指定密钥解密（不改包级状态），密文空返回空串。
func plainOf(key, enc string) (string, error) {
	if enc == "" {
		return "", nil
	}
	return pii.DecryptWithKey(key, enc)
}

func main() {
	srcEnv := flag.String("src-env", "", "源 runtime.env")
	dstEnv := flag.String("dst-env", "", "目标 runtime.env")
	srcCID := flag.Int64("src-cid", 1, "源企业 id")
	dstCID := flag.Int64("dst-cid", 101, "目标企业 id")
	flag.Parse()
	if *srcEnv == "" || *dstEnv == "" {
		fmt.Fprintln(os.Stderr, "必须 --src-env / --dst-env")
		os.Exit(2)
	}
	se, err := parseEnv(*srcEnv)
	if err != nil {
		fatalf("源 env: %v", err)
	}
	de, err := parseEnv(*dstEnv)
	if err != nil {
		fatalf("目标 env: %v", err)
	}
	srcDB, err := sql.Open("mysql", se["DB_DSN"])
	if err != nil {
		fatalf("源库: %v", err)
	}
	defer func() { _ = srcDB.Close() }() // 进程退出即释放
	dstDB, err := sql.Open("mysql", de["DB_DSN"])
	if err != nil {
		fatalf("目标库: %v", err)
	}
	defer func() { _ = dstDB.Close() }() // 进程退出即释放

	srcEmps, err := loadEmps(srcDB, *srcCID)
	if err != nil {
		fatalf("读源员工: %v", err)
	}
	dstEmps, err := loadEmps(dstDB, *dstCID)
	if err != nil {
		fatalf("读目标员工: %v", err)
	}
	if len(srcEmps) != len(dstEmps) {
		fatalf("员工数不一致 源=%d 目标=%d", len(srcEmps), len(dstEmps))
	}

	// 目标密钥下反算盲索引需要包级当前密钥
	if err := pii.SetKey(de["PII_ENC_KEY"]); err != nil {
		fatalf("目标密钥: %v", err)
	}
	bad := 0
	checked := 0
	for i := range srcEmps {
		s, d := srcEmps[i], dstEmps[i]
		for _, p := range piiCols {
			// 源明文（源密钥）
			sp, err := plainOf(se["PII_ENC_KEY"], s.enc[p[0]])
			if err != nil {
				fmt.Printf("  ✗ 源解密失败 staff=%d 列=%s: %v\n", s.staffID, p[0], err)
				bad++
				continue
			}
			// 目标明文（目标密钥）
			dp, err := plainOf(de["PII_ENC_KEY"], d.enc[p[0]])
			if err != nil {
				fmt.Printf("  ✗ 目标解密失败 staff=%d 列=%s: %v\n", d.staffID, p[0], err)
				bad++
				continue
			}
			if sp != dp {
				fmt.Printf("  ✗ 明文不一致 staff=%d 列=%s 源=%q 目标=%q\n", s.staffID, p[0], sp, dp)
				bad++
				continue
			}
			// 目标盲索引必须能用目标密钥反算一致（登录检索的关键）
			want := pii.BlindIndex(dp)
			if dp != "" && want != d.bidx[p[1]] {
				fmt.Printf("  ✗ 目标盲索引不符 staff=%d 列=%s\n", d.staffID, p[1])
				bad++
				continue
			}
			checked++
		}
	}
	fmt.Printf("校验字段=%d 明文一致+盲索引可查=%d 失败=%d\n", checked, checked-bad, bad)
	if bad > 0 {
		os.Exit(1)
	}
	// 关键证明：密文确实跨密钥换了（否则上面的解密会失败）
	if srcEmps[0].enc["phone"] == dstEmps[0].enc["phone"] {
		fmt.Println("✗ 首个员工 phone 密文未变，疑似未重加密")
		os.Exit(1)
	}
	fmt.Println("✓ 跨密钥重加密正确：明文一致、目标盲索引可查、密文已更换")
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "FATAL: "+format+"\n", args...)
	os.Exit(1)
}
