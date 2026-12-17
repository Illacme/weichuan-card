// packiconbackfill：存量企业行业包分类默认封面回填（一次性 / 可重复执行）。
//
// 为什么需要它：分类默认封面是包发布后补声明的，已开通企业不会自动重跑包应用，
// 同版本升级按设计被拒绝，老企业的业绩分类封面就一直空着。本命令只给
// 「包声明了默认封面、企业同名分类 Icon 为空」的行补图，客户换过的图绝不覆盖。
//
// 用法（与后端同一套 DSN / 存储配置，命令本身不跑迁移）：
//
//	go run ./cmd/packiconbackfill plan --dsn DSN [--company N] [--json]
//	go run ./cmd/packiconbackfill apply --dsn DSN [--company N] [--dry-run] [--yes] [--json]
//
// plan 只读；apply 会重新盘点再写，不消费 plan 文件。apply 默认必须带 --yes，
// 防止在生产库上误触发；--dry-run 只打印盘点结果，不需要 --yes。
// 平台存储配置 / CDN 刷新器按后端同口径装配：默认封面图会复制到 p/library/<id>.<ext>，
// 与后台「素材采用」同键同 URL。配置不可用直接失败，不悄悄退回错误路径。
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"

	"weichuan/internal/config"
	"weichuan/internal/dbopen"
	"weichuan/internal/handler"
	"weichuan/internal/storage"
	"weichuan/internal/storageprofile"

	"gorm.io/gorm"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(1)
	}
	var err error
	switch os.Args[1] {
	case "plan":
		err = runPlan(os.Args[2:])
	case "apply":
		err = runApply(os.Args[2:])
	case "-h", "--help", "help":
		usage()
		return
	default:
		err = fmt.Errorf("未知子命令 %q（可用：plan / apply）", os.Args[1])
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "❌ %v\n", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `packiconbackfill —— 存量企业行业包分类默认封面回填

  plan  --dsn DSN [--company N] [--json]
  apply --dsn DSN [--company N] [--dry-run] [--yes] [--json]

plan（只读）:
  --dsn             数据库 DSN（MySQL / PostgreSQL / SQLite）
  --company         只盘点这一家（试点用）；默认全量
  --json            以 JSON 输出完整盘点结果

apply（会改数据）:
  --dsn             必填，无默认值（避免误连生产）
  --company         只处理这一家；默认全量
  --dry-run         只盘点、不写库，不需要 --yes
  --yes             确认执行写入；不带则拒绝执行
  --json            以 JSON 输出执行结果

只补当前包有、租户同名分类 Icon 为空的图；客户已设图、自建分类、旧包独有分类一律不动。
未绑定行业包或包已不在当前版本的企业会被跳过并说明原因。
`)
}

type planFlags struct {
	dsn     string
	company int64
	jsonOut bool
	dryRun  bool
	yes     bool
}

func parseFlags(name string, args []string, apply bool) (planFlags, error) {
	var f planFlags
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&f.dsn, "dsn", "", "数据库 DSN（必填）")
	fs.Int64Var(&f.company, "company", 0, "只处理这一家企业（0=全量）")
	fs.BoolVar(&f.jsonOut, "json", false, "以 JSON 输出")
	if apply {
		fs.BoolVar(&f.dryRun, "dry-run", false, "只盘点，不写库")
		fs.BoolVar(&f.yes, "yes", false, "确认写入")
	}
	if err := fs.Parse(args); err != nil {
		return f, err
	}
	if fs.NArg() > 0 {
		return f, fmt.Errorf("多余参数：%s", strings.Join(fs.Args(), " "))
	}
	if strings.TrimSpace(f.dsn) == "" {
		return f, fmt.Errorf("必须显式传 --dsn")
	}
	if apply && !f.dryRun && !f.yes {
		return f, fmt.Errorf("apply 会写库：请显式加 --yes 确认，或先用 --dry-run 看盘点结果")
	}
	return f, nil
}

func runPlan(args []string) error {
	f, err := parseFlags("plan", args, false)
	if err != nil {
		return err
	}
	db, _, err := dbopen.Open(f.dsn)
	if err != nil {
		return fmt.Errorf("打开数据库失败：%w", err)
	}
	report, err := handler.PlanPackIconBackfill(db, f.company)
	if err != nil {
		return err
	}
	if f.jsonOut {
		return json.NewEncoder(os.Stdout).Encode(report)
	}
	printReport(report)
	return nil
}

func runApply(args []string) error {
	f, err := parseFlags("apply", args, true)
	if err != nil {
		return err
	}
	db, _, err := dbopen.Open(f.dsn)
	if err != nil {
		return fmt.Errorf("打开数据库失败：%w", err)
	}
	if f.dryRun {
		report, err := handler.PlanPackIconBackfill(db, f.company)
		if err != nil {
			return err
		}
		if f.jsonOut {
			return json.NewEncoder(os.Stdout).Encode(report)
		}
		fmt.Println("[DRY-RUN] 只盘点，不写库")
		printReport(report)
		return nil
	}
	res, refresher, err := openPlatformStorage(db)
	if err != nil {
		return err
	}
	result, err := handler.ApplyPackIconBackfill(db, f.company, res, refresher)
	if err != nil {
		return err
	}
	if f.jsonOut {
		return json.NewEncoder(os.Stdout).Encode(result)
	}
	ids := make([]int64, 0, len(result.Filled))
	for id := range result.Filled {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	fmt.Printf("已补齐 %d 家企业：\n", result.Applied)
	for _, id := range ids {
		fmt.Printf("  #%d: %s\n", id, strings.Join(result.Filled[id], ", "))
	}
	return nil
}

// openPlatformStorage 与 cmd/server 的主存储装配同口径。这里不做「配置错了降级本地」：
// 回填写出的 URL 会长期留在分类行里，悄悄写到一个错误路径比直接失败更难收场。
func openPlatformStorage(db *gorm.DB) (storage.Resolver, storage.CDNRefresher, error) {
	cfg := config.Load()
	primary, err := storageprofile.EnsureBuiltinPlatformPrimary(db, cfg)
	if err != nil {
		return nil, nil, fmt.Errorf("主存储配置不可用：%w", err)
	}
	storageprofile.ApplyPlatformConfig(&cfg, primary)
	delivery, err := storageprofile.EnsureBuiltinPlatformDelivery(db, cfg)
	if err != nil {
		return nil, nil, fmt.Errorf("平台 CDN 分发配置不可用：%w", err)
	}
	storageprofile.ApplyPlatformDeliveryConfig(&cfg, delivery)
	up, err := storageprofile.BuildPlatformUploader(primary, cfg)
	if err != nil {
		return nil, nil, fmt.Errorf("主存储上传器构造失败：%w", err)
	}
	profiles := storageprofile.NewWithLocal(db, cfg.UploadDir)
	profiles.SetPlatform(up, primary.Driver)

	var refresher storage.CDNRefresher
	rf, rfErr := storageprofile.BuildPlatformRefresher(delivery)
	switch {
	case rfErr != nil:
		log.Printf("[WARN] CDN 刷新未启用：%v", rfErr)
	case rf != nil:
		refresher = rf
	}
	return profiles, storageprofile.NewDynamicCDN(refresher, profiles), nil
}

func printReport(r handler.PackIconBackfillReport) {
	fmt.Printf("已扫描 %d 家：待补 %d / 已齐 %d / 跳过 %d\n", r.Scanned, r.ToFill, r.UpToDate, r.Skipped)
	for _, it := range r.Items {
		switch {
		case it.Skipped != "":
			fmt.Printf("  #%d %s | 跳过：%s\n", it.CompanyID, it.CompanyName, it.Skipped)
		case len(it.EmptyCategories) > 0:
			fmt.Printf("  #%d %s | %s（已用 %s → 当前 %s）| 待补：%s\n",
				it.CompanyID, it.CompanyName, it.PackCode, it.AppliedVersion, it.CurrentVersion,
				strings.Join(it.EmptyCategories, ", "))
		}
	}
}
