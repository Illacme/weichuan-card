package handler

// 平台超管跨企业运营看板（第二百零三轮）：把「哪些客户在用、用得怎么样、谁快到期」
// 收进一张只读总表，服务续费与客户成功。
//
// 与既有接口的分工：
//   - GET /api/admin/companies：企业管理（静态档案：员工数 / 授权 / 存储 / 微信凭据），
//     不含区间内的业务活跃度；
//   - GET /api/admin/license：授权到期清单（最多 10 家）；
//   - 本接口：一次返回全部企业在同一区间内的 独立访客 / 线索 / 成交 / 访客留资率 /
//     成交率，外加员工数、管理员数、存储用量、授权剩余天数与凭据是否配齐，供页面排序排行。
//
// 口径（页面与 OpenAPI 同一份，改任一处必须同步）：
//   - 区间参数 from / to 为 YYYY-MM-DD 闭区间，可缺省（缺省 = 不限）；非法返回 code=1；
//   - 访客：区间内 stat_events.event_type='visit' 按员工归属企业（employees.company_id）
//     分组的 distinct visitor_bid 数，按 stat_date 过滤；同一访客看多名员工只算 1 人；
//   - 线索 / 成交 / 已放弃：区间内提交（leads.created_at）的线索条数，按当前状态
//     won / lost 分别计数；leads 自带 company_id；
//   - 访客留资率 leadRate = leads / visitors；成交率 wonRate = won / leads（分母 0 回 0）；
//   - 授权剩余天数 licenseDaysLeft 按自然日差（已过期为负）；未配置授权或不过期为 null；
//     licenseExpired 为是否已过期；
//   - 员工数 / 管理员数 / 存储用量 / 微信凭据沿用企业管理列表同一批批量统计函数，
//     保证两页数字一致。
//
// 隐私：只输出聚合计数与授权 / 存储摘要，不读取、不解密任何线索 PII。
// 权限：仅平台超管（PlatformAdminMiddleware），企业管理员调用返回 code=403。

import (
	"net/http"
	"sort"
	"time"

	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type platformOverviewCompany struct {
	CompanyID        int64   `json:"companyId"`
	Name             string  `json:"name"`
	ShortName        string  `json:"shortName"`
	Status           string  `json:"status"`
	MPMode           string  `json:"mpMode"`
	Employees        int64   `json:"employees"`
	Admins           int64   `json:"admins"`
	Visitors         int64   `json:"visitors"`
	Leads            int64   `json:"leads"`
	Won              int64   `json:"won"`
	Lost             int64   `json:"lost"`
	LeadRate         float64 `json:"leadRate"`
	WonRate          float64 `json:"wonRate"`
	StorageBytes     int64   `json:"storageBytes"`
	WXConfigured     bool    `json:"wxConfigured"`
	LicenseExists    bool    `json:"licenseExists"`
	LicenseEdition   string  `json:"licenseEdition"`
	LicenseSeats     int     `json:"licenseSeats"`
	LicenseExpiresAt string  `json:"licenseExpiresAt"`
	LicenseDaysLeft  *int    `json:"licenseDaysLeft"`
	LicenseExpired   bool    `json:"licenseExpired"`
}

type platformOverviewSummary struct {
	Companies         int   `json:"companies"`
	Enabled           int   `json:"enabled"`
	Disabled          int   `json:"disabled"`
	ActiveCompanies   int   `json:"activeCompanies"`
	Visitors          int64 `json:"visitors"`
	Leads             int64 `json:"leads"`
	Won               int64 `json:"won"`
	LicenseExpired    int   `json:"licenseExpired"`
	LicenseExpiring30 int   `json:"licenseExpiring30"`
	StorageBytes      int64 `json:"storageBytes"`
}

type platformOverviewCntRow struct {
	CompanyID int64 `gorm:"column:company_id"`
	Cnt       int64 `gorm:"column:cnt"`
}

func platformOverviewCntMap(rows []platformOverviewCntRow) map[int64]int64 {
	out := make(map[int64]int64, len(rows))
	for _, r := range rows {
		out[r.CompanyID] = r.Cnt
	}
	return out
}

// RegisterPlatformOverview 注册平台超管跨企业运营看板（单条只读路由）。
func RegisterPlatformOverview(r *gin.Engine, db *gorm.DB) {
	plat := middleware.PlatformAdminMiddleware(db)
	r.GET("/api/admin/platform/overview", plat, platformOverviewHandler(db))
}

func platformOverviewHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}

		var comps []model.Company
		if err := db.Order("id asc").Find(&comps).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		ids := make([]int64, 0, len(comps))
		for _, comp := range comps {
			ids = append(ids, comp.ID)
		}

		// 静态档案统计：与 GET /api/admin/companies 共用同一批批量函数（避免两页数字打架）。
		empCnt := countByCompany(db, &model.Employee{}, ids)
		adminCnt := countByCompany(db, &model.Admin{}, ids)
		wxOK := configuredWXCompanies(db, ids)
		storeBytes := storageBytesByCompany(db, ids)
		lics := tenantLicensesByCompany(db, ids)

		// 区间访客：stat_events 只存 staff_id，必须先经 employees 归到企业再聚合。
		// 只认 visit 事件（企业视频播放是 staff_id=0 的 video_play，不会混进来）。
		visitorCnt := map[int64]int64{}
		if len(ids) > 0 {
			var rows []platformOverviewCntRow
			vq := db.Table("stat_events").
				Joins("JOIN employees ON employees.staff_id = stat_events.staff_id").
				Where("stat_events.event_type = ?", "visit")
			if from != "" {
				vq = vq.Where("stat_events.stat_date >= ?", from)
			}
			if to != "" {
				vq = vq.Where("stat_events.stat_date <= ?", to)
			}
			if err := vq.Select("employees.company_id AS company_id, COUNT(DISTINCT stat_events.visitor_bid) AS " + sqlQuote(db, "cnt")).
				Group("employees.company_id").Scan(&rows).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
				return
			}
			visitorCnt = platformOverviewCntMap(rows)
		}

		// 区间线索：按提交时间（created_at）收窄，与线索转化看板同一口径。
		leadCnt := map[int64]int64{}
		wonCnt := map[int64]int64{}
		lostCnt := map[int64]int64{}
		for _, spec := range []struct {
			status string
			dst    *map[int64]int64
		}{
			{"", &leadCnt},
			{model.LeadStatusWon, &wonCnt},
			{model.LeadStatusLost, &lostCnt},
		} {
			q := db.Table("leads")
			if from != "" {
				q = q.Where("created_at >= ?", from+" 00:00:00")
			}
			if to != "" {
				end, err := time.ParseInLocation("2006-01-02", to, time.Local)
				if err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
					return
				}
				q = q.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
			}
			if spec.status != "" {
				q = q.Where("status = ?", spec.status)
			}
			var rows []platformOverviewCntRow
			if err := q.Select("company_id, COUNT(*) AS " + sqlQuote(db, "cnt")).
				Group("company_id").Scan(&rows).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
				return
			}
			*spec.dst = platformOverviewCntMap(rows)
		}

		now := time.Now()
		summary := platformOverviewSummary{Companies: len(comps)}
		rows := make([]platformOverviewCompany, 0, len(comps))
		for _, comp := range comps {
			lic := lics[comp.ID]
			exp := ""
			expired := false
			var daysLeft *int
			if !lic.ExpiresAt.IsZero() {
				exp = lic.ExpiresAt.Format("2006-01-02")
				expired = now.After(lic.ExpiresAt)
				d := license.DaysBetween(now, lic.ExpiresAt)
				daysLeft = &d
			}
			mpMode := comp.MPMode
			if mpMode == "" {
				mpMode = MPModePlatform
			}
			visitors, leads := visitorCnt[comp.ID], leadCnt[comp.ID]
			won, lost := wonCnt[comp.ID], lostCnt[comp.ID]

			if comp.Status == "disabled" {
				summary.Disabled++
			} else {
				summary.Enabled++
			}
			if visitors > 0 || leads > 0 {
				summary.ActiveCompanies++
			}
			summary.Visitors += visitors
			summary.Leads += leads
			summary.Won += won
			summary.StorageBytes += storeBytes[comp.ID]
			if lic.ID > 0 {
				if expired {
					summary.LicenseExpired++
				} else if daysLeft != nil && *daysLeft <= 30 {
					summary.LicenseExpiring30++
				}
			}

			rows = append(rows, platformOverviewCompany{
				CompanyID:        comp.ID,
				Name:             comp.Name,
				ShortName:        comp.ShortName,
				Status:           comp.Status,
				MPMode:           mpMode,
				Employees:        empCnt[comp.ID],
				Admins:           adminCnt[comp.ID],
				Visitors:         visitors,
				Leads:            leads,
				Won:              won,
				Lost:             lost,
				LeadRate:         leadFunnelRatio(leads, visitors),
				WonRate:          leadFunnelRatio(won, leads),
				StorageBytes:     storeBytes[comp.ID],
				WXConfigured:     wxOK[comp.ID],
				LicenseExists:    lic.ID > 0,
				LicenseEdition:   lic.Edition,
				LicenseSeats:     lic.Seats,
				LicenseExpiresAt: exp,
				LicenseDaysLeft:  daysLeft,
				LicenseExpired:   expired,
			})
		}

		// 默认按「线索数降序 → 访客数降序 → 企业编号升序」排：活跃客户与重点续费对象排前面。
		sort.SliceStable(rows, func(i, j int) bool {
			if rows[i].Leads != rows[j].Leads {
				return rows[i].Leads > rows[j].Leads
			}
			if rows[i].Visitors != rows[j].Visitors {
				return rows[i].Visitors > rows[j].Visitors
			}
			return rows[i].CompanyID < rows[j].CompanyID
		})

		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"from":      from,
				"to":        to,
				"summary":   summary,
				"companies": rows,
			},
		})
	}
}
