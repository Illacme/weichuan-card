package handler

import (
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"weichuan/internal/audit"
	"weichuan/internal/config"
	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/setting"
	"weichuan/internal/stylepreset"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RegisterContent 注册「企业内容管理」写接口（后台登录用户），覆盖：
// 公司信息 / 公司简介 / 业绩分类 / 项目案例 / 业务服务 / 首页布局。
// 多租户：全部按 targetCompanyID 收窄到单一企业——企业管理员固定本企业，
// 平台超管可用 ?companyId= 指定（缺省 1 号租户朗汇，保持既有行为）。
// tencentVideoEnabled 腾讯视频档是否可选：系统设置优先，未设置（空串）回退部署
// 环境变量 MP_TENCENT_VIDEO——与 metrics_enabled 同一套路（见 setting registry）。
//
// 保留环境变量这一路：自动化部署 / 安装向导可以在无人值守时把默认形态一次设好；
// 界面一旦显式设过就以界面为准，运维不用为了开一个功能去登服务器改配置再重启。
func tencentVideoEnabled(cfg config.Config) bool {
	return setting.GetBool("video_tencent_enabled", cfg.TencentVideo)
}

// tencentDisabledReason 腾讯视频档不可选时给界面看的理由。区分「界面显式关掉」与
// 「从未设置过」：前者再说「去系统设置打开」就够了，后者还要补一条部署侧的改法，
// 否则只看界面的运维不知道还能从环境变量那里设默认值。
func tencentDisabledReason(cfg config.Config) string {
	raw := strings.TrimSpace(setting.GetString("video_tencent_enabled", ""))
	if raw != "" {
		return "腾讯视频档已在「系统设置 → 功能开关」关闭，开启后本档才可选"
	}
	return "腾讯视频档未启用：请在「系统设置 → 功能开关」开启「腾讯视频档」，或在部署环境设环境变量 MP_TENCENT_VIDEO=true（还需先在小程序后台添加并授权腾讯视频插件、在 app.json 声明）"
}

func RegisterContent(r *gin.Engine, db *gorm.DB, cfg config.Config) {
	// ===== 视频来源能力探测 =====
	// 目前只有「腾讯视频」一档需要开关：它依赖小程序侧静态声明插件，未授权时整个
	// 小程序编译失败（见 config.TencentVideo 与 setting registry 的说明）。界面据此
	// 禁用选项并原样展示原因，别让客户配完才在真机上发现播不出来。
	r.GET("/api/admin/video-capability", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		on := tencentVideoEnabled(cfg)
		reason := ""
		if !on {
			reason = tencentDisabledReason(cfg)
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"tencentVideo":  on,
			"tencentReason": reason,
		}})
	})

	// ===== 公司基础信息（固定展示，按租户） =====
	r.GET("/api/admin/company-info", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		var ci model.CompanyInfo
		if db.First(&ci, "company_id = ?", cid).Error != nil {
			// 占位企业（tenant-clone 批量建的 1~100）只有 company 行、没有 company_infos 行。
			// 管理员在企业管理里改了企业名，进本页却全空 placeholder，会以为代码没更新。
			// 这里只给「编辑页初始值」回显 company 名，管理员一保存就建行；
			// 绝不写库，也不影响公开接口 handler.go 的 company 出参（那边仍是真实值）。
			fallback := model.CompanyInfo{CompanyID: cid, CompanyNameScale: model.DefaultTextScale}
			var comp model.Company
			if db.First(&comp, "id = ?", cid).Error == nil {
				fallback.FullName = comp.Name
				fallback.ShortName = comp.ShortName
			}
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": fallback})
			return
		}
		// 档位列后加：历史行空串归一成 large（基线字号 + 显示），后台单选才不会落空
		ci.CompanyNameScale = model.NormalizeCompanyNameScale(ci.CompanyNameScale)
		// 后台出参也过解析（与公开接口同一口径）：库里是裸键时，编辑页的 logo 预览
		// 需要一个可访问的 URL。ci 是本次查询的局部变量，解析不会写回库。
		//
		// 本文件所有出口都传 model.PlatformOrigin()：它们是 /api/admin/*，跑在平台
		// 域名下，/uploads/ 同源可达。客户自有域名只服务访客侧出参；让后台预览
		// 也依赖客户的证书 / 回源规则，等于平白多一条「客户没配好、运营先看不到图」
		// 的故障路径。公开 GET 的接线在 handler.go，两边不要混。
		ci.ResolveRefs(model.PlatformOrigin())
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": ci})
	})
	r.PUT("/api/admin/company-info", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		// 指针语义（0117）：nil = 本次不提交该列，保持原值；空串 = 显式清空。
		// 本接口被「公司信息」与「小程序设置 → 企业门面」两页共用，两页各自只编辑
		// 自己关心的字段；若非指针全量覆盖写，后保存的一页会把另一页刚配好的字段
		// 静默清空（mpOrgTagline 与 0117 的门户卡片三项都踩这个坑）。
		var req struct {
			FullName  string `json:"fullName"`
			ShortName string `json:"shortName"`
			// 首页公司名展示档位由「小程序设置 → 名片页面样式」页签写入，本页不再碰这列。
			Address string `json:"address"`
			Tel     string `json:"tel"`
			Logo    string `json:"logo"`
			// 0113：独立版「我的」页企业门面副标题；空串=回落默认，≤40 字符。
			MPOrgTagline *string `json:"mpOrgTagline"`
			// 0117：平台门户企业卡片展示字段（行业标签 / 一句话简介 / 区域地址），
			// 空串=不展示该项；长度上限见 model.MaxPortal*Runes。
			PortalIndustry *string `json:"portalIndustry"`
			PortalTagline  *string `json:"portalTagline"`
			PortalAddress  *string `json:"portalAddress"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 门面副标题沿用 0113 的语义：只去首尾空白，不压中间空白。
		if req.MPOrgTagline != nil {
			v := strings.TrimSpace(*req.MPOrgTagline)
			if utf8.RuneCountInString(v) > 40 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "门面副标题最多 40 字"})
				return
			}
			req.MPOrgTagline = &v
		}
		// 门户卡片三项：空白归一（换行 / 连续空白压成单空格）+ 长度校验；
		// 超长整单拒绝、不静默截断，前端有 maxlength 与字数提示。
		normalizePortalField := func(p *string, max int, label string) (string, string) {
			if p == nil {
				return "", ""
			}
			v := model.NormalizePortalCardText(*p)
			if utf8.RuneCountInString(v) > max {
				return "", label + "最多 " + strconv.Itoa(max) + " 字"
			}
			return v, ""
		}
		portalIndustry, msg := normalizePortalField(req.PortalIndustry, model.MaxPortalIndustryRunes, "行业标签")
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		portalTagline, msg := normalizePortalField(req.PortalTagline, model.MaxPortalTaglineRunes, "一句话简介")
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		portalAddress, msg := normalizePortalField(req.PortalAddress, model.MaxPortalAddressRunes, "区域地址")
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		// 写入侧归一（第五十九轮）：落库前把资源字段收敛成带归属前缀的裸键。
		// 失败必须放弃写入——收到的值要么属于别家企业（串号），要么是伪协议 / 穿越。
		// 归一结果写回 req，下面的新建 / 更新两条分支共用。
		if v, err := normalizeResourceRef(cfg, cid, "company-info.logo", req.Logo); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "LOGO 地址不合法，请重新上传"})
			return
		} else {
			req.Logo = v
		}
		var ci model.CompanyInfo
		if db.First(&ci, "company_id = ?", cid).Error != nil {
			// 新建：档位缺省 large，展示档位由样式页维护；指针字段未提交时落零值（空串）。
			ci = model.CompanyInfo{
				CompanyID: cid, FullName: req.FullName, ShortName: req.ShortName,
				CompanyNameScale: model.DefaultTextScale, Address: req.Address, Tel: req.Tel, Logo: req.Logo,
				PortalIndustry: portalIndustry, PortalTagline: portalTagline, PortalAddress: portalAddress,
			}
			if req.MPOrgTagline != nil {
				ci.MPOrgTagline = *req.MPOrgTagline
			}
			if err := db.Create(&ci).Error; err != nil {
				dbWriteFailed(c, "保存公司基础信息（新建）", "保存失败，请稍后重试", err)
				return
			}
		} else {
			updates := map[string]interface{}{
				"full_name": req.FullName, "short_name": req.ShortName,
				"address": req.Address, "tel": req.Tel, "logo": req.Logo,
			}
			// 指针字段只在显式提交时写库；显式空串即清空，未提交保持原值。
			if req.MPOrgTagline != nil {
				updates["mp_org_tagline"] = *req.MPOrgTagline
			}
			if req.PortalIndustry != nil {
				updates["portal_industry"] = portalIndustry
			}
			if req.PortalTagline != nil {
				updates["portal_tagline"] = portalTagline
			}
			if req.PortalAddress != nil {
				updates["portal_address"] = portalAddress
			}
			if err := db.Model(&ci).Updates(updates).Error; err != nil {
				dbWriteFailed(c, "保存公司基础信息（更新）", "保存失败，请稍后重试", err)
				return
			}
			// GORM 的 map 更新不回写结构体：手工同步，否则回包还是改动前的旧值，
			// 界面「保存后立刻刷新」看起来像没生效（与 company-profile 同一处理）。
			ci.FullName = req.FullName
			ci.ShortName = req.ShortName
			ci.Address = req.Address
			ci.Tel = req.Tel
			ci.Logo = req.Logo
			if req.MPOrgTagline != nil {
				ci.MPOrgTagline = *req.MPOrgTagline
			}
			if req.PortalIndustry != nil {
				ci.PortalIndustry = portalIndustry
			}
			if req.PortalTagline != nil {
				ci.PortalTagline = portalTagline
			}
			if req.PortalAddress != nil {
				ci.PortalAddress = portalAddress
			}
		}
		// 门户企业列表（/api/public/portal-companies）可挂 CDN 缓存，出参里的简称 / LOGO /
		// 门户卡片三项都来自 company_infos：保存公司信息后递增公开缓存版本，端上下次请求
		// 带新 ?cv=N 直接回源拿新卡片，不必等 TTL 到期。
		if _, err := setting.Bump(setting.KeyPublicCacheVersion); err != nil {
			log.Printf("[CONTENT][ERROR] 公司信息保存后刷新公开缓存版本失败：%v", err)
		}
		// 已经落库了，这里解析的是**副本**：直接改 ci 再 Save 会把 /uploads/t/5/x.jpg
		// 写回库，形态从裸键退回历史形态且无任何报错（见 model/refs.go 的落地纪律）。
		resp := ci
		resp.ResolveRefs(model.PlatformOrigin())
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentInfo, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{"fullName": req.FullName},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": resp})
	})

	// ===== 公司简介 + 视频（按租户） =====
	r.GET("/api/admin/company-profile", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		var cp model.CompanyProfile
		if db.First(&cp, "company_id = ?", cid).Error != nil {
			cp = model.CompanyProfile{
				CompanyID:            cid,
				VideoSource:          model.VideoSourceNone,
				VideoChannelPlayMode: model.DefaultVideoChannelPlayMode,
			}
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": cp})
			return
		}
		// 该列后加，历史行是空串；归一成 none 免得前端下拉框落到未选中态
		if cp.VideoSource == "" {
			cp.VideoSource = model.VideoSourceNone
		}
		// 字号列后加，历史行空串归一成 large（= 现状 30rpx），后台下拉框才不会落到未选中态
		cp.IntroFontScale = model.NormalizeIntroFontScale(cp.IntroFontScale)
		// 播放方式列后加，历史行空串归一成 embed，保证升级前后都是原位内嵌播放。
		cp.VideoChannelPlayMode = model.NormalizeVideoChannelPlayMode(cp.VideoChannelPlayMode)
		// cover / videoUrl / videoBackupUrl 三处都可能来自上传，后台预览要用可访问 URL
		cp.ResolveRefs(model.PlatformOrigin())
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": cp})
	})
	r.PUT("/api/admin/company-profile", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		var req struct {
			IntroText string `json:"introText"`
			// 简介展示档位由「小程序设置 → 名片页面样式」页签写入，本页不再碰这列。
			VideoSource          string `json:"videoSource"`
			VideoChannelID       string `json:"videoChannelId"`
			VideoChannelPlayMode string `json:"videoChannelPlayMode"`
			VideoFeedID          string `json:"videoFeedId"`
			VideoFeedToken       string `json:"videoFeedToken"`
			VideoVid             string `json:"videoVid"`
			VideoURL             string `json:"videoUrl"`
			VideoFallbackURL     bool   `json:"videoFallbackUrl"`
			// 自托管 MP4 档的备用地址（主源失败时切换）。channels / tencent 档不用它，
			// 那两档仍把 videoUrl 当兜底源——存量行为保持不变。
			VideoBackupURL string `json:"videoBackupUrl"`
			// 是否自动播放。腾讯视频插件的 autoplay 默认 true，必须显式下传，
			// 否则「后台关掉」在小程序端不生效（见 model.CompanyProfile.VideoAutoplay）。
			VideoAutoplay bool   `json:"videoAutoplay"`
			Cover         string `json:"cover"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 写入侧归一（第五十九轮）：三个资源字段一起收敛。
		//
		// videoUrl 这里**不按 videoSource 分档**：归一函数本身对「合法外域 URL」
		// 原样保留（RefForeignURL），所以「外部 MP4 直链」档填 CDN 地址照旧能存，
		// 「自托管上传」档填本平台地址则被收敛成裸键。分档判反而要多维护一份
		// 「哪一档算本平台资源」的映射，将来加档必漏。
		for _, f := range []struct {
			name  string
			label string
			ptr   *string
		}{
			{"company-profile.videoUrl", "视频地址", &req.VideoURL},
			{"company-profile.videoBackupUrl", "备用地址", &req.VideoBackupURL},
			{"company-profile.cover", "封面图", &req.Cover},
		} {
			v, err := normalizeResourceRef(cfg, cid, f.name, *f.ptr)
			if err != nil {
				// 三个字段共用一句文案时，线上只能靠猜是哪一处（真实报障：客户既换了封面
				// 又填了兜底地址，看到「视频或封面地址不合法」不知道该改哪个）。这里点名到字段；
				// 原因只记类别、原值只记 host——地址常带签名，进日志等于泄露凭证。
				log.Printf("[REF][WARN] %s 归一失败 company=%d host=%s err=%s",
					f.name, cid, urlHost(*f.ptr), refErrKind(err))
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": f.label + "不合法，请重新上传或检查地址"})
				return
			}
			*f.ptr = v
		}
		if !model.IsValidVideoSource(req.VideoSource) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "视频来源取值非法"})
			return
		}
		if req.VideoSource == "" {
			req.VideoSource = model.VideoSourceNone
		}
		// 播放方式空串/脏值收敛到 embed，老调用方不传也保持历史行为。
		req.VideoChannelPlayMode = model.NormalizeVideoChannelPlayMode(req.VideoChannelPlayMode)
		// 跳转打开走 wx.openChannelsActivity，官方要求 finderUserName（sph...）+ feedId，
		// feed-token 不能用于这个接口。前端置灰拦不住直接调接口，服务端必须复核。
		if req.VideoSource == model.VideoSourceChannels && req.VideoChannelPlayMode == model.VideoChannelPlayModeRedirect {
			req.VideoChannelID = strings.TrimSpace(req.VideoChannelID)
			req.VideoFeedID = strings.TrimSpace(req.VideoFeedID)
			if req.VideoChannelID == "" || req.VideoFeedID == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "跳转播放需要同时填写视频号 ID 和 feedId"})
				return
			}
		}
		// 腾讯视频档：插件须在 app.json 静态声明，未授权会让整个小程序编译失败，
		// 故默认关闭、由运维在系统设置（或部署环境变量 MP_TENCENT_VIDEO）显式开启。
		// 服务端必须拦——前端只是把选项置灰，直接调接口照样能绕过。
		if req.VideoSource == model.VideoSourceTencent {
			if !tencentVideoEnabled(cfg) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "腾讯视频档未启用：请先在「系统设置 → 功能开关」开启「腾讯视频档」"})
				return
			}
			// vid 是这一档唯一的取片凭证，空着等于配了个永远播不出来的档
			if strings.TrimSpace(req.VideoVid) == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "腾讯视频档需要填写 vid"})
				return
			}
			req.VideoVid = strings.TrimSpace(req.VideoVid)
		}
		// 先判断有没有行，再把 req 落到结构体上。
		//
		// 为什么不沿用「Updates(fields) 后直接回 cp」：GORM 不会把 map 里的值写回
		// 结构体，客户端拿到的是**改动前**的旧值。自动播放开关这种「保存后立刻看
		// 开关状态」的场景，会被当成「保存没生效」而反复点。
		var cp model.CompanyProfile
		exists := db.First(&cp, "company_id = ?", cid).Error == nil
		cp.CompanyID = cid
		cp.IntroText = req.IntroText
		// 档位由样式页维护：更新分支保留 First 读到的原值，
		// 新建分支（cp 为零值）落缺省 large——不能写空串让端上 radio 落空。
		if !exists {
			cp.IntroFontScale = model.DefaultTextScale
		}
		cp.VideoSource = req.VideoSource
		cp.VideoChannelID = req.VideoChannelID
		cp.VideoChannelPlayMode = req.VideoChannelPlayMode
		cp.VideoFeedID = req.VideoFeedID
		cp.VideoFeedToken = req.VideoFeedToken
		cp.VideoVid = req.VideoVid
		cp.VideoURL = req.VideoURL
		cp.VideoFallbackURL = req.VideoFallbackURL
		cp.VideoBackupURL = req.VideoBackupURL
		cp.VideoAutoplay = req.VideoAutoplay
		cp.Cover = req.Cover

		fields := map[string]interface{}{
			"intro_text":              req.IntroText,
			"video_source":            req.VideoSource,
			"video_channel_id":        req.VideoChannelID,
			"video_channel_play_mode": req.VideoChannelPlayMode,
			"video_feed_id":           req.VideoFeedID,
			"video_feed_token":        req.VideoFeedToken,
			"video_vid":               req.VideoVid,
			"video_url":               req.VideoURL,
			"video_fallback_url":      req.VideoFallbackURL,
			"video_backup_url":        req.VideoBackupURL,
			"video_autoplay":          req.VideoAutoplay,
			"cover":                   req.Cover,
		}
		if exists {
			// 不判 RowsAffected==0：重复点保存、值没变时 MySQL 返回 0 行受影响，
			// 那不是「没找到」，当成失败会把一次幂等保存报成错误。
			// 但 Error 必须判——否则写库失败也回 code:0，用户以为存上了。
			//
			// err 必须落日志：前端只能看到一句「保存失败」，而最常见的真实原因是
			// **升级时漏同步 migrations/ 目录导致新列不存在**（2026-11-03 的 0035、
			// 2026-11-05 的 0038 都栽在这），MySQL 报 Unknown column。不打出来，
			// 用户和运维只能对着红条猜；msg 保持不回显原始 SQL 错误（不泄露表结构）。
			if err := db.Model(&cp).Updates(fields).Error; err != nil {
				log.Printf("[CONTENT][ERROR] 保存公司简介失败（更新）company=%d err=%v", cid, err)
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
				return
			}
		} else if err := db.Create(&cp).Error; err != nil {
			log.Printf("[CONTENT][ERROR] 保存公司简介失败（新建）company=%d err=%v", cid, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		resp := cp
		resp.ResolveRefs(model.PlatformOrigin())
		// videoFeedToken 是取片凭证，绝不能进审计表；只记档位便于回答「谁把视频源换掉了」
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentProfile, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{
				"videoSource":          req.VideoSource,
				"videoChannelPlayMode": req.VideoChannelPlayMode,
			},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": resp})
	})

	// ===== 业绩分类（按租户） =====
	r.GET("/api/admin/categories", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var list []model.AchievementCategory
		db.Where("company_id = ?", targetCompanyID(c)).Order("sort asc").Find(&list)
		for i := range list {
			list[i].ResolveRefs(model.PlatformOrigin())
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": list})
	})
	r.POST("/api/admin/categories", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		// 单独请求结构而不是直接绑 model：Enabled 必须区分「没传」（缺省 true）与
		// 「明确传 false」（新建即停用）。绑 model 的话客户端不传时就是零值 false，
		// 新建出来的分类会是停用状态——不报错、首页却不出现。
		var req struct {
			Name     string `json:"name"`
			Icon     string `json:"icon"`
			Sort     int    `json:"sort"`
			IsLocked bool   `json:"isLocked"`
			Enabled  *bool  `json:"enabled"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Name == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid := targetCompanyID(c) // 租户外键以服务端解析为准，不信客户端
		// 写入侧归一（第五十九轮）。放在 cid 解析之后：scope 由 cid 推导，
		// 而 cid 必须以服务端解析的为准，否则客户端传个 companyId 就能把键写到别家名下。
		icon := req.Icon
		if v, err := normalizeResourceRef(cfg, cid, "category.icon", icon); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "图标地址不合法，请重新上传"})
			return
		} else {
			icon = v
		}
		reqEnabled := true
		if req.Enabled != nil {
			reqEnabled = *req.Enabled
		}
		cat := model.AchievementCategory{
			CompanyID: cid,
			Name:      req.Name,
			Icon:      icon,
			Sort:      req.Sort,
			IsLocked:  req.IsLocked,
			Enabled:   reqEnabled,
		}
		if err := db.Create(&cat).Error; err != nil {
			dbWriteFailed(c, "新建业绩分类", "保存失败，请稍后重试", err)
			return
		}
		resp := cat
		resp.ResolveRefs(model.PlatformOrigin())
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentCategory, TargetType: "category", TargetID: strconv.FormatInt(cat.ID, 10),
			Detail: map[string]any{"op": "create", "name": cat.Name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": resp})
	})
	registerSortRoute(r, db, "/api/admin/categories/sort", &model.AchievementCategory{}, targetCompanyID)
	r.PUT("/api/admin/categories/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Name     string `json:"name"`
			Icon     string `json:"icon"`
			Sort     int    `json:"sort"`
			IsLocked bool   `json:"isLocked"`
			// 指针：nil = 本次不动启用状态（老调用方 / 没带这个字段的请求不该把停用的
			// 分类悄悄重新启用）；明确传 false 才停用。后台表单每次都带。
			Enabled *bool `json:"enabled"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid := targetCompanyID(c)
		if v, err := normalizeResourceRef(cfg, cid, "category.icon", req.Icon); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "图标地址不合法，请重新上传"})
			return
		} else {
			req.Icon = v
		}
		// 「未找到」用带租户条件的查询判定，不用 RowsAffected：重复保存相同值时
		// MySQL 原样 UPDATE 的 RowsAffected=0，据此判「未找到」会把一次幂等保存报成错误。
		// 先查出记录再更新，同时把租户越权拦在这里（查不到即无权或不存在）。
		var cat model.AchievementCategory
		if db.First(&cat, "id = ? AND company_id = ?", id, cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		upd := map[string]interface{}{
			"name": req.Name, "icon": req.Icon, "sort": req.Sort, "is_locked": req.IsLocked,
		}
		if req.Enabled != nil {
			// 必须走 map：结构体 Updates 会把 false 当成「没填」跳过，停用就存不进去。
			upd["enabled"] = *req.Enabled
		}
		if err := db.Model(&cat).Updates(upd).Error; err != nil {
			dbWriteFailed(c, "更新业绩分类", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentCategory, TargetType: "category", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "update", "name": req.Name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
	r.DELETE("/api/admin/categories/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		cid := targetCompanyID(c)
		var cat model.AchievementCategory
		if db.First(&cat, "id = ? AND company_id = ?", id, cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 强校验：分类下存在项目则禁止删除（避免产生孤立数据，按租户统计）
		var pcnt int64
		db.Model(&model.ProjectCase{}).Where("category_id = ? AND company_id = ?", id, cid).Count(&pcnt)
		if pcnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该分类下存在项目，无法删除"})
			return
		}
		if cat.IsLocked {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "锁定分类不可删除"})
			return
		}
		res := db.Delete(&cat)
		if res.Error != nil {
			dbWriteFailed(c, "删除业绩分类", "删除失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentCategory, TargetType: "category", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "delete", "name": cat.Name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// ===== 项目案例（按租户） =====
	r.GET("/api/admin/projects", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		catID, _ := strconv.ParseInt(c.Query("categoryId"), 10, 64)
		q := db.Where("company_id = ?", cid).Order("sort asc")
		if catID > 0 {
			q = q.Where("category_id = ?", catID)
		}
		var list []model.ProjectCase
		q.Find(&list)
		data := make([]gin.H, 0, len(list))
		for _, p := range list {
			data = append(data, projectToMap(p))
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})
	r.POST("/api/admin/projects", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		in, ok := bindProject(c, cfg, cid)
		if !ok {
			return
		}
		alb, _ := json.Marshal(in.Album)
		p := model.ProjectCase{
			CompanyID: cid, CategoryID: in.CategoryID, Name: in.Name, Summary: in.Summary, Detail: in.Detail,
			Cover: in.Cover, Album: string(alb), IsHomeFeatured: in.IsHomeFeatured,
			Enabled: in.Enabled, Sort: in.Sort,
		}
		if err := db.Create(&p).Error; err != nil {
			dbWriteFailed(c, "新建项目案例", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentProject, TargetType: "project", TargetID: strconv.FormatInt(p.ID, 10),
			Detail: map[string]any{"op": "create", "name": in.Name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": projectToMap(p)})
	})
	registerSortRoute(r, db, "/api/admin/projects/sort", &model.ProjectCase{}, targetCompanyID)
	r.PUT("/api/admin/projects/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		cid := targetCompanyID(c)
		in, ok := bindProject(c, cfg, cid)
		if !ok {
			return
		}
		var p model.ProjectCase
		if db.First(&p, "id = ? AND company_id = ?", id, cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		alb, _ := json.Marshal(in.Album)
		if err := db.Model(&p).Updates(map[string]interface{}{
			"category_id": in.CategoryID, "name": in.Name, "summary": in.Summary,
			"detail": in.Detail, "cover": in.Cover, "album": string(alb),
			"is_home_featured": in.IsHomeFeatured, "enabled": in.Enabled, "sort": in.Sort,
		}).Error; err != nil {
			dbWriteFailed(c, "更新项目案例", "保存失败，请稍后重试", err)
			return
		}
		// 二次查库不是多余的：GORM 的 map 更新不会把值写回结构体，回包要给出
		// 改动后的新值（含数据库刚刷新的 updated_at），必须重读这一行。
		if err := db.First(&p, "id = ?", id).Error; err != nil {
			dbWriteFailed(c, "重读项目案例", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentProject, TargetType: "project", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "update", "name": in.Name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": projectToMap(p)})
	})
	r.DELETE("/api/admin/projects/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		res := db.Delete(&model.ProjectCase{}, "id = ? AND company_id = ?", id, targetCompanyID(c))
		if res.Error != nil {
			dbWriteFailed(c, "删除项目案例", "删除失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentProject, TargetType: "project", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "delete"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// ===== 业务服务（按租户） =====
	r.GET("/api/admin/services", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var list []model.BizService
		db.Where("company_id = ?", targetCompanyID(c)).Order("sort asc").Find(&list)
		for i := range list {
			list[i].ResolveRefs(model.PlatformOrigin())
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": list})
	})
	r.POST("/api/admin/services", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var req struct {
			Title   string `json:"title"`
			Icon    string `json:"icon"`
			Content string `json:"content"`
			Sort    int    `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Title == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid := targetCompanyID(c)
		if v, err := normalizeResourceRef(cfg, cid, "service.icon", req.Icon); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "图标地址不合法，请重新上传"})
			return
		} else {
			req.Icon = v
		}
		s := model.BizService{CompanyID: cid, Title: req.Title, Icon: req.Icon, Content: req.Content, Sort: req.Sort}
		if err := db.Create(&s).Error; err != nil {
			dbWriteFailed(c, "新建业务服务", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentService, TargetType: "service", TargetID: strconv.FormatInt(s.ID, 10),
			Detail: map[string]any{"op": "create", "title": req.Title},
		})
		resp := s
		resp.ResolveRefs(model.PlatformOrigin())
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": resp})
	})
	registerSortRoute(r, db, "/api/admin/services/sort", &model.BizService{}, targetCompanyID)
	r.PUT("/api/admin/services/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Title   string `json:"title"`
			Icon    string `json:"icon"`
			Content string `json:"content"`
			Sort    int    `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid := targetCompanyID(c)
		if v, err := normalizeResourceRef(cfg, cid, "service.icon", req.Icon); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "图标地址不合法，请重新上传"})
			return
		} else {
			req.Icon = v
		}
		// 与 categories 同理：先按租户查存在性，不用 RowsAffected 判「未找到」——
		// MySQL 原样 UPDATE 的 RowsAffected=0 会把一次幂等保存报成错误。
		var svc model.BizService
		if db.First(&svc, "id = ? AND company_id = ?", id, cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if err := db.Model(&svc).Updates(map[string]interface{}{"title": req.Title, "icon": req.Icon, "content": req.Content, "sort": req.Sort}).Error; err != nil {
			dbWriteFailed(c, "更新业务服务", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentService, TargetType: "service", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "update", "title": req.Title},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
	r.DELETE("/api/admin/services/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		res := db.Delete(&model.BizService{}, "id = ? AND company_id = ?", id, targetCompanyID(c))
		if res.Error != nil {
			dbWriteFailed(c, "删除业务服务", "删除失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentService, TargetType: "service", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "delete"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// ===== 企业资质荣誉（0122，独立证书墙，与业绩分类 / 项目案例彻底解耦） =====
	validateHonor := func(name, issuer, issuedAt, cert string) (string, string, string, string, string) {
		name = strings.TrimSpace(name)
		issuer = strings.TrimSpace(issuer)
		issuedAt = strings.TrimSpace(issuedAt)
		cert = strings.TrimSpace(cert)
		if name == "" {
			return "", "", "", "", "请输入资质荣誉名称"
		}
		if utf8.RuneCountInString(name) > model.MaxHonorNameRunes {
			return "", "", "", "", "资质荣誉名称最多 60 字"
		}
		if utf8.RuneCountInString(issuer) > model.MaxHonorIssuerRunes {
			return "", "", "", "", "颁发机构最多 60 字"
		}
		if utf8.RuneCountInString(issuedAt) > model.MaxHonorIssuedRunes {
			return "", "", "", "", "获得时间最多 20 字"
		}
		return name, issuer, issuedAt, cert, ""
	}
	normalizeHonorCert := func(cid int64, cert string) (string, string) {
		v, err := normalizeResourceRef(cfg, cid, "honor.certificate", cert)
		if err != nil {
			return "", "证书图片无法识别，请重新上传"
		}
		return v, ""
	}
	bumpHonorCache := func() {
		if _, err := setting.Bump(setting.KeyPublicCacheVersion); err != nil {
			log.Printf("[CONTENT][ERROR] 资质荣誉保存后刷新公开缓存版本失败：%v", err)
		}
	}
	r.GET("/api/admin/honors", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var list []model.CompanyHonor
		db.Where("company_id = ?", targetCompanyID(c)).Order("sort asc, id asc").Find(&list)
		for i := range list {
			list[i].ResolveRefs(model.PlatformOrigin())
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": list})
	})
	r.POST("/api/admin/honors", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var req struct {
			Name        string `json:"name"`
			Issuer      string `json:"issuer"`
			IssuedAt    string `json:"issuedAt"`
			Certificate string `json:"certificate"`
			Sort        int    `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		name, issuer, issuedAt, cert, msg := validateHonor(req.Name, req.Issuer, req.IssuedAt, req.Certificate)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		cid := targetCompanyID(c)
		cert, msg = normalizeHonorCert(cid, cert)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		h := model.CompanyHonor{
			CompanyID: cid, Name: name, Issuer: issuer, IssuedAt: issuedAt,
			Certificate: cert, Sort: req.Sort,
		}
		if err := db.Create(&h).Error; err != nil {
			dbWriteFailed(c, "新建资质荣誉", "保存失败，请稍后重试", err)
			return
		}
		bumpHonorCache()
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentHonor, TargetType: "honor", TargetID: strconv.FormatInt(h.ID, 10),
			Detail: map[string]any{"op": "create", "name": name},
		})
		resp := h
		resp.ResolveRefs(model.PlatformOrigin())
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": resp})
	})
	registerSortRoute(r, db, "/api/admin/honors/sort", &model.CompanyHonor{}, targetCompanyID)
	r.PUT("/api/admin/honors/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Name        string `json:"name"`
			Issuer      string `json:"issuer"`
			IssuedAt    string `json:"issuedAt"`
			Certificate string `json:"certificate"`
			Sort        int    `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		name, issuer, issuedAt, cert, msg := validateHonor(req.Name, req.Issuer, req.IssuedAt, req.Certificate)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		cid := targetCompanyID(c)
		cert, msg = normalizeHonorCert(cid, cert)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		var h model.CompanyHonor
		if db.First(&h, "id = ? AND company_id = ?", id, cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if err := db.Model(&h).Updates(map[string]interface{}{
			"name": name, "issuer": issuer, "issued_at": issuedAt,
			"certificate": cert, "sort": req.Sort,
		}).Error; err != nil {
			dbWriteFailed(c, "更新资质荣誉", "保存失败，请稍后重试", err)
			return
		}
		bumpHonorCache()
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentHonor, TargetType: "honor", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "update", "name": name},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
	r.DELETE("/api/admin/honors/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		res := db.Delete(&model.CompanyHonor{}, "id = ? AND company_id = ?", id, targetCompanyID(c))
		if res.Error != nil {
			dbWriteFailed(c, "删除资质荣誉", "删除失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		bumpHonorCache()
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentHonor, TargetType: "honor", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"op": "delete"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// ===== 小程序展示配置（板块顺序 + 首页背景 + 详情页时间档位 + 风格模板，按租户） =====
	r.GET("/api/admin/home-layout", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		var hl model.HomeLayout
		order := []string{}
		var bgImage string
		var bgMask int
		// 0095：名片卡背景图与遮罩浓度。无配置行时缺省空串 / 40 = 无背景白底卡片。
		cardBgImage := ""
		cardBgMask := 40
		// 0096：分享封面与员工自助白名单开关。缺省空串 / false = 沿用微信默认截屏、员工端不出现自助入口。
		shareCover := ""
		// 0116：转发标题模板。缺省空串 = 端上使用内置默认模板（姓名 · 职位 | 企业简称）。
		shareTitleTemplate := ""
		staffStyleEnabled, staffCardBgEnabled := false, false
		// 无配置行（新租户）时浓度回默认 100（原色），与模型 tag / 迁移默认值一致，
		// 前端滑杆才不会落在 0（几乎不显主色）却无从解释。
		bgGradient := 100
		configVersion := int64(1)
		// 三项展示数量 / 效果缺省取上限与 static：新租户与 0049 之前的存量行
		// 都按「和加配置前一样」渲染，不会一升级就少显示内容。
		categoryLimit, featuredCount := model.DefaultCategoryLimit, model.DefaultFeaturedCount
		featuredEffect := model.DefaultFeaturedEffect
		featuredRatio := model.DefaultFeaturedRatio
		// 0093：精选案例手势滑动开关缺省 true（纯增量交互，存量零视觉突变）。
		featuredSwipeEnabled := true
		// 0094 / 0115：无布局行时读侧回落 true——0094 之前建的老企业本来就没有这一行，
		// 生效口径一直是「开启」，不能因为读不到行就突然藏掉名单。新企业开通时
		// defaultHomeLayout 已显式建行写 false，不会走到这个回落分支。
		showTeamWall := true
		// 封面图下方是否再显示名称：缺省 false（名称已画进封面图，再渲染就重复）。
		// 零值 false 与缺省一致，所以新租户 / 存量行不写这三列也是对的。
		showCategoryName, showServiceName, showFeaturedName := false, false, false
		// 没有配置行（新租户 / 从未保存过）时回缺省档位，而不是空串——
		// 前端 radio 拿到空串会一个都不选中，看起来像配置丢了。
		projectMode, serviceMode := model.DefaultTimeMode, model.DefaultTimeMode
		styleID, brandColorID := mptemplate.DefaultID, (*string)(nil)
		// 风格系统 v2 第 1 期：模块变体组合，空/脏回落空 map（零突变）。
		// 后台本期只读回显，写入口第 2 期才开放。
		layoutVariants := stylepreset.VariantMap{}
		// 名片卡右上角 LOGO 的尺寸 / 位置档位（0053）。缺省 medium / center =
		// 加配置前写死的 150×44 + aspectFit 居中，存量租户回显也不会突变。
		logoSize, logoAlign := model.DefaultLogoSize, model.DefaultLogoAlign
		// 访客留资入口开关与对外承诺天数（0072）。缺省「显示 + 不承诺」=
		// 加开关之前的行为：既有企业的获客入口不会因为多了个开关就消失，
		// 也不会被替企业许下它没答应的时限。
		showLeadEntry, leadPromiseDays := true, 0
		// 0124：门户页留资默认归企业管理员统一承接，不悄悄派给某位员工。
		portalLeadTarget, portalLeadStaffID := model.PortalLeadTargetAdmin, int64(0)
		// 封面图名称的对齐 / 字体 / 字重 / 倾斜（0073），缺省 default = 跟随风格 / 系统字体 / 原字重。
		coverNameAlign := model.CoverNameAlignDefault
		coverNameFont := model.CoverNameFontDefault
		coverNameWeight := model.CoverNameWeightDefault
		coverNameStyle := model.CoverNameStyleDefault
		coverNameSize := model.CoverNameSizeMedium
		// 精选案例分页指示条四档（0075），缺省逐字等于加配置前端上写死的观感：
		// bar + theme + medium + center = 12rpx 灰色圆点 / 当前页 28rpx 主题色条 / 居中。
		featDotStyle := model.FeatDotStyleBar
		featDotColor := model.FeatDotColorTheme
		featDotSize := model.FeatDotSizeMedium
		featDotAlign := model.FeatDotAlignCenter
		// 0076：三个模块标题缺省显示、名称缺省空串（= 端上用写死默认名），
		// 新租户与加配置前的存量行逐字一致，不因多了开关就集体隐藏标题。
		showIntroTitle, showAchievementTitle, showServiceTitle := true, true, true
		var introTitle, achievementTitle, serviceTitle string
		// 0079：模块级开关、名片卡字段显隐、简介截断行数、留资入口标题。
		// 缺省全部等于加配置前的实际行为，无配置行时后台显示的就是「什么都不变」。
		showCompanyNameOnCard, showCaseButton := true, true
		showProfileBlock, showServiceBlock, showMoreCases := true, true, true
		showContactPhone, showContactLandline, showContactEmail, showContactAddress := true, true, true, true
		showCardCodeEntry := true
		showPosterCard := true
		cardCodeBadgeStyle := model.DefaultCardCodeBadge
		codeModalStyle := model.DefaultCodeModal
		introClamp := 0
		var leadEntryTitle string
		// 0125：企业门户页专属门面配置。无配置行 / 旧行时按迁移 DEFAULT 回落，
		// 与加配置前的门户页逐字一致，存量企业零突变。
		portalHero, portalHeadline := "", ""
		portalBlocks := append([]string(nil), model.DefaultPortalBlocks...)
		portalHeroMask := model.DefaultPortalHeroMask
		portalShowContact, portalShowIntro, portalShowHonors := true, true, true
		portalShowProjects, portalShowServices := true, true
		portalShowTel, portalShowAddress := true, true
		portalShowHonorsTitle, portalShowProjectsTitle, portalShowServicesTitle, portalShowStaffTitle := true, true, true, true
		portalHonorsTitle, portalProjectsTitle, portalServicesTitle, portalStaffTitle := "", "", "", ""
		// 0130：两项业绩分类能力默认关闭、分类导航标题默认显示（存量零突变）
		portalShowProjectCategories, portalShowCategories, portalShowCategoriesTitle := false, false, true
		portalCategoriesTitle := ""
		if db.First(&hl, "company_id = ?", cid).Error == nil {
			if hl.ConfigVersion > 0 {
				configVersion = hl.ConfigVersion
			}
			if hl.Order != "" {
				// 与公开接口同一口径：脏 JSON 留痕后按默认顺序降级，不让整页打不开。
				if e := json.Unmarshal([]byte(hl.Order), &order); e != nil {
					log.Printf("[CONTENT][WARN] 模块顺序解析失败 company=%d（admin GET 已按默认顺序出参）：%v", cid, e)
					order = nil
				}
			}
			bgImage, bgMask = hl.BgImage, hl.BgMask
			cardBgImage, cardBgMask = hl.CardBgImage, clampMask(hl.CardBgMask)
			shareCover = hl.ShareCover
			shareTitleTemplate = model.NormalizeShareTitleTemplate(hl.ShareTitleTemplate)
			staffStyleEnabled, staffCardBgEnabled = hl.StaffStyleEnabled, hl.StaffCardBgEnabled
			bgGradient = clampMask(hl.BgGradientStrength)
			categoryLimit = clampInt(hl.CategoryLimit, 0, 20)
			featuredCount = clampInt(hl.FeaturedCount, 0, 3)
			featuredEffect = model.NormalizeFeaturedEffect(hl.FeaturedEffect)
			featuredRatio = model.NormalizeFeaturedRatio(hl.FeaturedRatio)
			featuredSwipeEnabled = hl.FeaturedSwipeEnabled
			showTeamWall = hl.ShowTeamWall
			portalHero, portalHeroMask = hl.PortalHero, model.ClampPortalHeroMask(hl.PortalHeroMask)
			portalHeadline = hl.PortalHeadline
			portalShowTel, portalShowAddress = hl.PortalShowTel, hl.PortalShowAddress
			portalShowContact = portalShowTel && portalShowAddress
			portalShowIntro = hl.PortalShowIntro
			portalShowHonors = hl.PortalShowHonors
			portalShowProjects, portalShowServices = hl.PortalShowProjects, hl.PortalShowServices
			portalShowTel, portalShowAddress = hl.PortalShowTel, hl.PortalShowAddress
			portalShowHonorsTitle, portalShowProjectsTitle = hl.PortalShowHonorsTitle, hl.PortalShowProjectsTitle
			portalShowServicesTitle, portalShowStaffTitle = hl.PortalShowServicesTitle, hl.PortalShowStaffTitle
			portalHonorsTitle = normalizeModuleTitle(hl.PortalHonorsTitle)
			portalProjectsTitle = normalizeModuleTitle(hl.PortalProjectsTitle)
			portalServicesTitle = normalizeModuleTitle(hl.PortalServicesTitle)
			portalStaffTitle = normalizeModuleTitle(hl.PortalStaffTitle)
			portalShowProjectCategories = hl.PortalShowProjectCategories
			portalShowCategories = hl.PortalShowCategories
			portalShowCategoriesTitle = hl.PortalShowCategoriesTitle
			portalCategoriesTitle = normalizeModuleTitle(hl.PortalCategoriesTitle)
			portalBlocks = model.ResolvePortalBlocks(hl.PortalOrder)
			showCategoryName, showServiceName, showFeaturedName = hl.ShowCategoryName, hl.ShowServiceName, hl.ShowFeaturedName
			// 存量行（0040 之前建的）列值由迁移默认值补上，理论上不会是空串；
			// 仍过一遍归一，避免脏值让前端渲染出未知档位。
			projectMode = model.NormalizeTimeMode(hl.ProjectTimeMode)
			serviceMode = model.NormalizeTimeMode(hl.ServiceTimeMode)
			// 0053 两列同理：空串（历史行）一律归一成缺省档，否则前端 radio 会一个都不选中。
			logoSize = model.NormalizeLogoSize(hl.LogoSize)
			logoAlign = model.NormalizeLogoAlign(hl.LogoAlign)
			// 0072 两列：存量行由迁移默认值补上（1 / 0），仍是加开关前的行为。
			// 承诺天数过一遍钳制，脏值（负 / 过大）不能让后台数字框显示成
			// 一个谁也调不回去的数。
			showLeadEntry = hl.ShowLeadEntry
			leadPromiseDays = model.ClampLeadPromiseDays(hl.LeadPromiseDays)
			if t := model.NormalizePortalLeadTarget(hl.PortalLeadTarget); t != "" {
				portalLeadTarget = t
			}
			portalLeadStaffID = hl.PortalLeadStaffID
			coverNameAlign = model.NormalizeCoverNameAlign(hl.CoverNameAlign)
			coverNameFont = model.NormalizeCoverNameFont(hl.CoverNameFont)
			coverNameWeight = model.NormalizeCoverNameWeight(hl.CoverNameWeight)
			coverNameStyle = model.NormalizeCoverNameStyle(hl.CoverNameStyle)
			coverNameSize = model.NormalizeCoverNameSize(hl.CoverNameSize)
			// 0075 四档同过一遍归一：存量行由迁移默认值补上，脏值不能让后台
			// radio 一个都不选中，也不能让端上四套 class 全部落空。
			featDotStyle = model.NormalizeFeatDotStyle(hl.FeatDotStyle)
			featDotColor = model.NormalizeFeatDotColor(hl.FeatDotColor)
			featDotSize = model.NormalizeFeatDotSize(hl.FeatDotSize)
			featDotAlign = model.NormalizeFeatDotAlign(hl.FeatDotAlign)
			showIntroTitle, showAchievementTitle, showServiceTitle = hl.ShowIntroTitle, hl.ShowAchievementTitle, hl.ShowServiceTitle
			introTitle, achievementTitle, serviceTitle = hl.IntroTitle, hl.AchievementTitle, hl.ServiceTitle
			// 0079：存量行由迁移默认值补上（1 / 0 / ''），仍是加配置前的行为。
			// introClamp 与公开接口同口径钳制：脏值不能让后台数字框显示成
			// 一个谁也调不回去的数，也不能让端上把简介折成一行。
			showCompanyNameOnCard, showCaseButton = hl.ShowCompanyNameOnCard, hl.ShowCaseButton
			showProfileBlock, showServiceBlock, showMoreCases = hl.ShowProfileBlock, hl.ShowServiceBlock, hl.ShowMoreCases
			showContactPhone, showContactLandline = hl.ShowContactPhone, hl.ShowContactLandline
			showContactEmail, showContactAddress = hl.ShowContactEmail, hl.ShowContactAddress
			showCardCodeEntry = hl.ShowCardCodeEntry
			showPosterCard = hl.ShowPosterCard
			cardCodeBadgeStyle = model.NormalizeCardCodeBadgeStyle(hl.CardCodeBadgeStyle)
			codeModalStyle = model.NormalizeCodeModalStyle(hl.CodeModalStyle)
			introClamp = clampInt(hl.IntroClamp, 0, model.MaxIntroClamp)
			leadEntryTitle = normalizeModuleTitle(hl.LeadEntryTitle)
			// 两轴：优先读 style_id / brand_color_id；0042 已回填存量行，
			// style_id 在 MySQL 端与 SQLite AutoMigrate 均有 DEFAULT 'default'，
			// 空串兜底见 effectiveStyleBrand。
			styleID, brandColorID = effectiveStyleBrand(hl)
			layoutVariants = stylepreset.ParseVariantMap(hl.LayoutVariants)
		}
		// 清单与授权态一并下发：后台不必自己硬编码模板，且能直接把「未开通」
		// 的高级款置灰并说明原因，而不是等保存时才被拒。
		entitled := license.ResolveFor(c.Request.Context(), cid).HasFeature(mptemplate.FeatureAdvanced)
		// 首页视频下方「公司名 / 简介」的文字展示档位：控件归本页签，故随本端点回显。
		// 两列物理上仍在各自表，单独读并归一（新租户缺省 large）。
		nameScale, introScale := homeTextScales(db, cid)
		// 管理端同样要还原资源引用：写入侧把 /uploads/p/xxx 归一成库内裸键 p/xxx，
		// 若这里直接把裸键吐给后台，<img src="p/xxx"> 会被浏览器按当前页面路径
		// 相对解析而裂图——公开接口 /api/home-layout 一直有这一步，后台漏了。
		// 后台固定走平台入口（PlatformOrigin），不依赖客户自有域名 / 回源规则。
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"order": order, "bgImage": model.ResolveResourceRef(bgImage, model.PlatformOrigin()), "bgMask": bgMask,
			"cardBgImage": model.ResolveResourceRef(cardBgImage, model.PlatformOrigin()), "cardBgMask": cardBgMask,
			"shareCover":         model.ResolveResourceRef(shareCover, model.PlatformOrigin()),
			"shareTitleTemplate": shareTitleTemplate,
			"staffStyleEnabled":  staffStyleEnabled,
			"staffCardBgEnabled": staffCardBgEnabled,
			"bgGradientStrength": bgGradient,
			"configVersion":      configVersion,
			"categoryLimit":      categoryLimit, "featuredCount": featuredCount,
			"featuredEffect":       featuredEffect,
			"featuredRatio":        featuredRatio,
			"featuredSwipeEnabled": featuredSwipeEnabled,
			"showTeamWall":         showTeamWall,
			"showCategoryName":     showCategoryName, "showServiceName": showServiceName,
			"showFeaturedName": showFeaturedName,
			"projectTimeMode":  projectMode, "serviceTimeMode": serviceMode,
			"logoSize": logoSize, "logoAlign": logoAlign,
			"showLeadEntry": showLeadEntry, "leadPromiseDays": leadPromiseDays,
			"portalLeadTarget": portalLeadTarget, "portalLeadStaffId": portalLeadStaffID,
			"portalHero": model.ResolveResourceRef(portalHero, model.PlatformOrigin()), "portalHeroMask": portalHeroMask,
			"portalHeadline":    portalHeadline,
			"portalShowContact": portalShowContact, "portalShowIntro": portalShowIntro,
			"portalShowHonors": portalShowHonors, "portalShowShowcase": portalShowProjects && portalShowServices,
			"portalShowProjects": portalShowProjects, "portalShowServices": portalShowServices,
			"portalShowTel": portalShowTel, "portalShowAddress": portalShowAddress,
			"portalShowHonorsTitle": portalShowHonorsTitle, "portalHonorsTitle": portalHonorsTitle,
			"portalShowProjectsTitle": portalShowProjectsTitle, "portalProjectsTitle": portalProjectsTitle,
			"portalShowServicesTitle": portalShowServicesTitle, "portalServicesTitle": portalServicesTitle,
			"portalShowStaffTitle": portalShowStaffTitle, "portalStaffTitle": portalStaffTitle,
			"portalShowProjectCategories": portalShowProjectCategories,
			"portalShowCategories":        portalShowCategories,
			"portalShowCategoriesTitle":   portalShowCategoriesTitle,
			"portalCategoriesTitle":       portalCategoriesTitle,
			"portalOrder":                 portalBlocks,
			"coverNameAlign":              coverNameAlign, "coverNameFont": coverNameFont,
			"coverNameWeight": coverNameWeight, "coverNameStyle": coverNameStyle,
			"coverNameSize": coverNameSize,
			"featDotStyle":  featDotStyle, "featDotColor": featDotColor,
			"featDotSize": featDotSize, "featDotAlign": featDotAlign,
			"showIntroTitle": showIntroTitle, "showAchievementTitle": showAchievementTitle,
			"showServiceTitle": showServiceTitle,
			"introTitle":       introTitle, "achievementTitle": achievementTitle, "serviceTitle": serviceTitle,
			"styleId": styleID, "brandColorId": brandColorID,
			"layoutVariants":   layoutVariants,
			"companyNameScale": nameScale, "introFontScale": introScale,
			// 0079：模块级开关 / 名片卡字段显隐 / 简介截断 / 留资入口标题
			"showCompanyNameOnCard": showCompanyNameOnCard, "showCaseButton": showCaseButton,
			"showProfileBlock": showProfileBlock, "showServiceBlock": showServiceBlock,
			"showMoreCases":    showMoreCases,
			"showContactPhone": showContactPhone, "showContactLandline": showContactLandline,
			"showContactEmail": showContactEmail, "showContactAddress": showContactAddress,
			"showCardCodeEntry":  showCardCodeEntry,
			"showPosterCard":     showPosterCard,
			"cardCodeBadgeStyle": cardCodeBadgeStyle,
			"codeModalStyle":     codeModalStyle,
			"introClamp":         introClamp,
			"leadEntryTitle":     leadEntryTitle,
			"templates":          mptemplate.All(),
			"templateEntitled":   entitled,
		}})
	})
	r.PUT("/api/admin/home-layout", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		cid := targetCompanyID(c)
		var req struct {
			// Order 也必须是指针：新增「风格模板」页签后，模板页只提交风格两轴，
			// 若仍无条件写 order_col，会把客户配好的板块顺序冲成 "null"——
			// 没人报错、前台只是悄悄回到默认顺序，属于典型的静默数据丢失。
			Order *[]string `json:"order"`
			// 指针区分「未提供」（保持原值）与「传空串」（清空背景）——
			// 前端分块保存时可能只提交板块顺序，不能把背景顺手清掉。
			BgImage *string `json:"bgImage"`
			BgMask  *int    `json:"bgMask"`
			// 0095：名片卡背景图与遮罩浓度，指针语义同上（nil=本次不提交）。
			// CardBgImage 允许内置素材 /api/assets/file/cardbgs/...（只读直连，不走上传归一）
			// 或运营自行上传的资源引用（走 normalizeResourceRef 归一成库内裸键）。
			CardBgImage *string `json:"cardBgImage"`
			CardBgMask  *int    `json:"cardBgMask"`
			// 0096：分享封面（微信转发封面，5:4 居中裁切）；指针语义同上。
			// 与 CardBgImage 同一规则：内置素材 /api/assets/file/... 不归一，其余走资源归一。
			ShareCover *string `json:"shareCover"`
			// 0116：转发标题模板（占位符 {{name}} / {{title}} / {{company}}）；指针语义，
			// nil = 本次不提交、空串 = 清空回默认模板。写入侧做空白折叠与 60 字截断。
			ShareTitleTemplate *string `json:"shareTitleTemplate"`
			// 0096：员工自助白名单开关（是否允许员工自选整体风格 / 名片卡背景）。
			// 指针语义：nil = 本次不提交；缺省 false 用 *bool 才能如实存 false。
			StaffStyleEnabled  *bool `json:"staffStyleEnabled"`
			StaffCardBgEnabled *bool `json:"staffCardBgEnabled"`
			// 顶部品牌主色浓度 0~100，与背景同属「页面样式」页签；指针语义同上。
			BgGradientStrength *int `json:"bgGradientStrength"`
			// 首页业绩分类 / 精选案例的数量与循环效果（0049），同属「名片页面样式」页签。
			// 指针语义同上：风格页只提交两轴时不能把这三项冲成缺省。
			CategoryLimit  *int    `json:"categoryLimit"`
			FeaturedCount  *int    `json:"featuredCount"`
			FeaturedEffect *string `json:"featuredEffect"`
			FeaturedRatio  *string `json:"featuredRatio"`
			// 0093：精选案例手势滑动开关，指针语义——只改风格的保存不能把客户关掉的
			// 滑动开关重新打开；缺省 true，用 bool 会让局部更新把它写成 false。
			FeaturedSwipeEnabled *bool `json:"featuredSwipeEnabled"`
			// 0094 / 0115：门户员工名片墙开关，指针语义同上；不传保持库里原值，
			// 局部保存不能把客户关掉（或刚打开）的员工名片墙冲回缺省。
			ShowTeamWall *bool `json:"showTeamWall"`
			// 封面图下方是否再显示名称（0050）。指针语义同上：只改数量的请求不能把
			// 这两个开关冲回 false——那会让客户刚打开的「显示名称」莫名失效。
			ShowCategoryName *bool `json:"showCategoryName"`
			ShowServiceName  *bool `json:"showServiceName"`
			ShowFeaturedName *bool `json:"showFeaturedName"`
			// 两个时间档位同理用指针：后台可能只改案例那一栏，不能把服务刷成缺省。
			ProjectTimeMode *string `json:"projectTimeMode"`
			ServiceTimeMode *string `json:"serviceTimeMode"`
			// 两轴风格 / 色系（P5 起的新写入形态）：styleId 决定布局族、
			// brandColorId 只覆盖颜色（nil = 用该风格默认色）。
			StyleID      *string `json:"styleId"`
			BrandColorID *string `json:"brandColorId"`
			// 风格系统 v2 第 2 期：模块变体组合，与两轴同属「风格模板」页签。
			// 指针区分「未提供」（不动该列）与「显式空对象」（清空覆盖、回到全局风格）。
			// 本期开放后台单模块选择，写库前过 stylepreset.ValidVariantMap 白名单。
			LayoutVariants *stylepreset.VariantMap `json:"layoutVariants"`
			// 首页视频下方「公司名 / 简介」文字展示档位，控件归本「名片页面样式」页签。
			// 指针语义：nil 表示本次不提交（不动对应列）。
			CompanyNameScale *string `json:"companyNameScale"`
			IntroFontScale   *string `json:"introFontScale"`
			// 名片卡右上角 LOGO 的尺寸 / 位置档位（0053）。指针语义同上：
			// 风格页只提交两轴时，不能把客户调好的 LOGO 档位冲回缺省。
			LogoSize  *string `json:"logoSize"`
			LogoAlign *string `json:"logoAlign"`
			// 访客留资入口开关与对外承诺天数（0072），同属本页签。
			// 指针语义同上：风格页签只提交两轴时，不能把客户配好的留资设置冲回缺省。
			// 尤其 ShowLeadEntry 缺省是 true——若这里用 bool 而不是 *bool，
			// 「只改 LOGO 档位」的保存会把它写成 false，企业会以为线索功能坏了。
			ShowLeadEntry   *bool `json:"showLeadEntry"`
			LeadPromiseDays *int  `json:"leadPromiseDays"`
			// 0124：门户页访客留资承接方与指定员工，指针语义同上。
			PortalLeadTarget  *string `json:"portalLeadTarget"`
			PortalLeadStaffID *int64  `json:"portalLeadStaffId"`
			// 0125：企业门户页专属门面配置，指针语义同上——局部保存不能把
			// 头图 / 标语 / 展示开关冲回缺省。头图走资源归一，遮罩夹 0~80，
			// 标语按 rune 截 40 字。
			PortalHero         *string `json:"portalHero"`
			PortalHeroMask     *int    `json:"portalHeroMask"`
			PortalHeadline     *string `json:"portalHeadline"`
			PortalShowContact  *bool   `json:"portalShowContact"`
			PortalShowIntro    *bool   `json:"portalShowIntro"`
			PortalShowHonors   *bool   `json:"portalShowHonors"`
			PortalShowShowcase *bool   `json:"portalShowShowcase"`
			// 0127：精选案例与业务服务拆成两个独立显隐开关；指针语义同上，
			// 写回时同时更新兼容列 portal_show_showcase（= 两者相与）。
			PortalShowProjects *bool `json:"portalShowProjects"`
			PortalShowServices *bool `json:"portalShowServices"`
			// 0128：联系电话 / 企业地址独立显隐；四块中间板块标题显示开关与自定义名称。
			// 指针语义同上：只提交旧 portalShowContact 时两颗新联系开关同步跟随；
			// 标题空串是合法值（= 回落默认名），靠指针区分「没提交」与「提交空串」。
			PortalShowTel           *bool   `json:"portalShowTel"`
			PortalShowAddress       *bool   `json:"portalShowAddress"`
			PortalShowHonorsTitle   *bool   `json:"portalShowHonorsTitle"`
			PortalHonorsTitle       *string `json:"portalHonorsTitle"`
			PortalShowProjectsTitle *bool   `json:"portalShowProjectsTitle"`
			PortalProjectsTitle     *string `json:"portalProjectsTitle"`
			PortalShowServicesTitle *bool   `json:"portalShowServicesTitle"`
			PortalServicesTitle     *string `json:"portalServicesTitle"`
			PortalShowStaffTitle    *bool   `json:"portalShowStaffTitle"`
			PortalStaffTitle        *string `json:"portalStaffTitle"`
			// 0130：方案 1 精选案例卡内分类胶囊；方案 2 独立业绩分类导航与标题。
			PortalShowProjectCategories *bool   `json:"portalShowProjectCategories"`
			PortalShowCategories        *bool   `json:"portalShowCategories"`
			PortalShowCategoriesTitle   *bool   `json:"portalShowCategoriesTitle"`
			PortalCategoriesTitle       *string `json:"portalCategoriesTitle"`
			// 0126 / 0127 / 0130：门户页中间六块顺序，指针语义同上——nil=本次不提交，
			// 空数组 = 恢复默认；非法排列整单拒绝，不静默回落。
			PortalOrder *[]string `json:"portalOrder"`
			// 封面图名称的对齐 / 字体 / 字重 / 倾斜（0073），同属「名片页面样式」页签。
			// 指针语义同上：风格页只提交两轴时不能把客户配好的档位冲回缺省。
			CoverNameAlign  *string `json:"coverNameAlign"`
			CoverNameFont   *string `json:"coverNameFont"`
			CoverNameWeight *string `json:"coverNameWeight"`
			CoverNameStyle  *string `json:"coverNameStyle"`
			CoverNameSize   *string `json:"coverNameSize"`
			// 精选案例分页指示条四档（0075），同属「名片页面样式」页签。
			// 指针语义：风格页只提交两轴时不能把客户配好的样式冲回缺省。
			FeatDotStyle *string `json:"featDotStyle"`
			FeatDotColor *string `json:"featDotColor"`
			FeatDotSize  *string `json:"featDotSize"`
			FeatDotAlign *string `json:"featDotAlign"`
			// 三个模块标题的显示开关与自定义名（0076）。指针语义同上：
			// 只改风格的保存不能把客户关掉的标题重新打开、或抹掉已改的名字。
			ShowIntroTitle       *bool   `json:"showIntroTitle"`
			ShowAchievementTitle *bool   `json:"showAchievementTitle"`
			ShowServiceTitle     *bool   `json:"showServiceTitle"`
			IntroTitle           *string `json:"introTitle"`
			AchievementTitle     *string `json:"achievementTitle"`
			ServiceTitle         *string `json:"serviceTitle"`
			// 0079：模块级开关、名片卡字段显隐、简介截断与留资入口标题。
			// 指针语义与上面全部字段一致：nil = 本次不提交、保持原值。
			// 这里必须用 *bool 而不是 bool——九个开关缺省都是 true，用 bool 会让
			// 「只改板块顺序」的保存把它们全写成 false，首页整块整块地消失。
			ShowCompanyNameOnCard *bool `json:"showCompanyNameOnCard"`
			ShowCaseButton        *bool `json:"showCaseButton"`
			ShowProfileBlock      *bool `json:"showProfileBlock"`
			ShowServiceBlock      *bool `json:"showServiceBlock"`
			ShowMoreCases         *bool `json:"showMoreCases"`
			ShowContactPhone      *bool `json:"showContactPhone"`
			ShowContactLandline   *bool `json:"showContactLandline"`
			ShowContactEmail      *bool `json:"showContactEmail"`
			ShowContactAddress    *bool `json:"showContactAddress"`
			// 0090：头像 / Logo 点击弹码开关，同样必须用 *bool 防局部更新冲掉 false。
			ShowCardCodeEntry *bool `json:"showCardCodeEntry"`
			// 0108：名片首页「生成名片海报」卡片开关，指针语义同上（缺省 true）。
			ShowPosterCard *bool `json:"showPosterCard"`
			// 0092：入口标识样式与弹层背景；*string 区分「本次不提交」与「显式提交空串」。
			CardCodeBadgeStyle *string `json:"cardCodeBadgeStyle"`
			CodeModalStyle     *string `json:"codeModalStyle"`
			// 0 是合法值（= 不截断），不能拿「非零才提交」判断，故同样用指针。
			IntroClamp *int `json:"introClamp"`
			// 空串是合法值（= 回落默认名），是否提交看指针而不是看内容。
			LeadEntryTitle *string `json:"leadEntryTitle"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 写入侧归一（第五十九轮）。bgImage 是 *string：nil 表示「本次不提交背景」，
		// 必须在解引用**之前**判，否则会把「只改板块顺序」的请求当成「清空背景」。
		if req.BgImage != nil {
			v, err := normalizeResourceRef(cfg, cid, "home-layout.bgImage", *req.BgImage)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "背景图地址不合法，请重新上传"})
				return
			}
			req.BgImage = &v
		}
		// 0095：名片卡背景图。内置素材（/api/assets/file/...）随二进制内嵌、公开只读，
		// 不是上传对象，不走资源归一（否则会被当成无归属前缀的历史路径记日志）；
		// 空串表示清空背景；其余按普通资源引用归一，防止库内混入 /uploads/ 绝对路径。
		if req.CardBgImage != nil {
			v := strings.TrimSpace(*req.CardBgImage)
			if v != "" && !strings.HasPrefix(v, "/api/assets/file/") {
				nv, err := normalizeResourceRef(cfg, cid, "home-layout.cardBgImage", v)
				if err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "名片卡背景图地址不合法，请重新选择"})
					return
				}
				v = nv
			}
			req.CardBgImage = &v
		}
		// 0096：分享封面，规则与名片卡背景一致：内置素材只读直连不归一，其余走资源归一。
		if req.ShareCover != nil {
			v := strings.TrimSpace(*req.ShareCover)
			if v != "" && !strings.HasPrefix(v, "/api/assets/file/") {
				nv, err := normalizeResourceRef(cfg, cid, "home-layout.shareCover", v)
				if err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "分享封面图地址不合法，请重新选择"})
					return
				}
				v = nv
			}
			req.ShareCover = &v
		}
		// 0125：门户页头图，规则与名片卡背景一致：内置素材只读直连不归一，
		// 其余走资源归一；空串表示清空头图、回落默认顶部样式。
		if req.PortalHero != nil {
			v := strings.TrimSpace(*req.PortalHero)
			if v != "" && !strings.HasPrefix(v, "/api/assets/file/") {
				nv, err := normalizeResourceRef(cfg, cid, "home-layout.portalHero", v)
				if err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "门户页头图无法识别，请重新上传"})
					return
				}
				v = nv
			}
			req.PortalHero = &v
		}
		if req.PortalHeroMask != nil {
			v := model.ClampPortalHeroMask(*req.PortalHeroMask)
			req.PortalHeroMask = &v
		}
		if req.PortalHeadline != nil {
			v := strings.TrimSpace(*req.PortalHeadline)
			if utf8.RuneCountInString(v) > model.MaxPortalHeadlineRunes {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "一句话介绍最多 40 字"})
				return
			}
			req.PortalHeadline = &v
		}
		// 0126 / 0127：门户页中间五块顺序归一；空数组 = 恢复默认（存空串），非法排列整单拒绝。
		var portalOrderDB string
		if req.PortalOrder != nil {
			if len(*req.PortalOrder) == 0 {
				portalOrderDB = ""
			} else {
				arr, _ := json.Marshal(*req.PortalOrder)
				norm, err := model.NormalizePortalOrder(string(arr))
				if err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
					return
				}
				portalOrderDB = norm
			}
		}
		// 0116：转发标题模板是纯文本（不是资源引用，不走 URL 归一），只做空白清洗与长度截断。
		// 空串合法（= 清空回端上默认模板），是否提交看指针而不是看内容。
		if req.ShareTitleTemplate != nil {
			v := model.NormalizeShareTitleTemplate(*req.ShareTitleTemplate)
			req.ShareTitleTemplate = &v
		}
		// 枚举值非法一律拒绝，不做「静默兜底成 date」：后台是唯一写入方，
		// 存进一个不认识的档位只会让端上渲染出不显示也不报错的空白。
		projectMode, serviceMode := "", ""
		if req.ProjectTimeMode != nil {
			if projectMode = model.NormalizeTimeMode(*req.ProjectTimeMode); projectMode == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "案例时间显示档位无效"})
				return
			}
		}
		if req.ServiceTimeMode != nil {
			if serviceMode = model.NormalizeTimeMode(*req.ServiceTimeMode); serviceMode == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "服务时间显示档位无效"})
				return
			}
		}
		// 循环效果是随包内置的白名单：端上拿到未知 id 会既不是静态也不是轮播，
		// 整块精选案例消失且后台看不出原因，所以非法值与时间档位一样直接拒绝。
		featuredEffect := ""
		if req.FeaturedEffect != nil {
			if featuredEffect = model.NormalizeFeaturedEffect(*req.FeaturedEffect); featuredEffect == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "循环呈现效果无效"})
				return
			}
		}
		// 裁切比例同属白名单：端上拿到未知档位时四个 class 全落空，
		// 图片既不是原图比例也没有固定容器，整块版式会乱掉，故非法值直接拒绝。
		featuredRatio := ""
		if req.FeaturedRatio != nil {
			if featuredRatio = model.NormalizeFeaturedRatio(*req.FeaturedRatio); featuredRatio == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "裁切比例无效"})
				return
			}
		}
		// 数量钳制后原地写回指针：0（隐藏分类网格 / 隐藏精选案例）与 1（只显一张）
		// 都是合法值，不能用局部变量零值当「未提交」标记；nil 才表示本次不带这个字段。
		if req.CategoryLimit != nil {
			v := clampInt(*req.CategoryLimit, 0, 20)
			req.CategoryLimit = &v
		}
		if req.FeaturedCount != nil {
			v := clampInt(*req.FeaturedCount, 0, 3)
			req.FeaturedCount = &v
		}
		// 文字展示档位是纯展示偏好：非法/空值归一成 large，不因此拒掉整次保存。
		// 与 timeMode（白名单拒绝）不同——端上拿到不认识的字号档只会 class 落空，
		// 归一成 large 保证「关不掉也调不小」不会发生。
		nameScale, introScale := "", ""
		if req.CompanyNameScale != nil {
			nameScale = model.NormalizeCompanyNameScale(*req.CompanyNameScale)
		}
		if req.IntroFontScale != nil {
			introScale = model.NormalizeIntroFontScale(*req.IntroFontScale)
		}
		// LOGO 尺寸 / 位置同理：纯展示偏好，非法值归一成缺省档而不是拒掉整次保存。
		// 与 timeMode（非法即拒）的差别在于后果——端上拿到不认识的档只让 class 落空、
		// 退回基线尺寸，不会出现「东西不见了」这种需要客服介入的形态。
		logoSize, logoAlign := "", ""
		if req.LogoSize != nil {
			logoSize = model.NormalizeLogoSize(*req.LogoSize)
		}
		if req.LogoAlign != nil {
			logoAlign = model.NormalizeLogoAlign(*req.LogoAlign)
		}
		// 封面图名称四档：纯展示偏好，非法归一成 default（= 不加规则）而非拒掉保存。
		// 只有提交的字段才归一并写回指针：nil 表示本次不提交，不能把它当缺省写库。
		if req.CoverNameAlign != nil {
			v := model.NormalizeCoverNameAlign(*req.CoverNameAlign)
			req.CoverNameAlign = &v
		}
		if req.CoverNameFont != nil {
			v := model.NormalizeCoverNameFont(*req.CoverNameFont)
			req.CoverNameFont = &v
		}
		if req.CoverNameWeight != nil {
			v := model.NormalizeCoverNameWeight(*req.CoverNameWeight)
			req.CoverNameWeight = &v
		}
		if req.CoverNameStyle != nil {
			v := model.NormalizeCoverNameStyle(*req.CoverNameStyle)
			req.CoverNameStyle = &v
		}
		if req.CoverNameSize != nil {
			v := model.NormalizeCoverNameSize(*req.CoverNameSize)
			req.CoverNameSize = &v
		}
		// 指示条四档也是纯展示偏好：非法归一到缺省档而非拒掉整次保存。
		// 端上拿到未知档只会 class 落空、退回基线形态，不至于「分页点不见了」。
		if req.FeatDotStyle != nil {
			v := model.NormalizeFeatDotStyle(*req.FeatDotStyle)
			req.FeatDotStyle = &v
		}
		if req.FeatDotColor != nil {
			v := model.NormalizeFeatDotColor(*req.FeatDotColor)
			req.FeatDotColor = &v
		}
		if req.FeatDotSize != nil {
			v := model.NormalizeFeatDotSize(*req.FeatDotSize)
			req.FeatDotSize = &v
		}
		if req.FeatDotAlign != nil {
			v := model.NormalizeFeatDotAlign(*req.FeatDotAlign)
			req.FeatDotAlign = &v
		}
		// 承诺天数原地写回指针（与 CategoryLimit 同一手法）：0 是合法值
		// （= 不承诺、只说「尽快」），不能用局部变量零值当「未提交」标记，
		// 否则「把承诺关掉」这次保存会被当成没提交，客户怎么点都关不掉。
		if req.LeadPromiseDays != nil {
			v := model.ClampLeadPromiseDays(*req.LeadPromiseDays)
			req.LeadPromiseDays = &v
		}
		// 0124：门户留资承接方校验。发给管理员时强制清空指定员工，避免库里留着
		// 旧员工编号造成「界面说管理员、实际仍派给员工」的错配；
		// 指定员工时必须明确选一位本企业在职员工，不允许静默回落到任意人。
		if req.PortalLeadTarget != nil {
			t := model.NormalizePortalLeadTarget(*req.PortalLeadTarget)
			if t == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "访客留资承接方式不受支持"})
				return
			}
			req.PortalLeadTarget = &t
			if t == model.PortalLeadTargetAdmin {
				zero := int64(0)
				req.PortalLeadStaffID = &zero
			} else if req.PortalLeadStaffID == nil || *req.PortalLeadStaffID <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先选择承接员工"})
				return
			}
		}
		if req.PortalLeadStaffID != nil && *req.PortalLeadStaffID > 0 {
			var emp model.Employee
			if err := db.First(&emp, "staff_id = ? AND company_id = ? AND status = ?",
				*req.PortalLeadStaffID, cid, "enabled").Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "所选员工不存在或已停用"})
				return
			}
		}
		// 简介截断行数原地写回指针（与 CategoryLimit / LeadPromiseDays 同一手法）：
		// 0 是合法值（= 不截断），不能用局部变量零值当「未提交」标记，
		// 否则「把截断关掉」这次保存会被当成没提交，客户怎么点都关不掉。
		if req.IntroClamp != nil {
			v := clampInt(*req.IntroClamp, 0, model.MaxIntroClamp)
			req.IntroClamp = &v
		}
		if req.LeadEntryTitle != nil {
			v := normalizeModuleTitle(*req.LeadEntryTitle)
			req.LeadEntryTitle = &v
		}
		// 0128：门户页四块自定义标题与员工页同口径——trim + 按 rune 截 32 字，
		// 空串合法（= 回落默认名），是否提交看指针。
		for _, p := range []*string{
			req.PortalHonorsTitle, req.PortalProjectsTitle,
			req.PortalServicesTitle, req.PortalStaffTitle, req.PortalCategoriesTitle,
		} {
			if p != nil {
				v := normalizeModuleTitle(*p)
				*p = v
			}
		}

		// ===== 风格 / 色系（两轴，P5 起全叉乘）=====
		// styleId 决定布局族，brandColorId 只覆盖颜色；任意风格 × 任意已知色系都合法
		// （4 × 11 = 44 种）。两轴是唯一写入形态，不存在单列 templateId 兼容分支。
		//
		// themeTouched 是「三个页签各存各的」不变量的开关：只有本次请求**显式带了**
		// 任一风格字段，才允许写风格三列。「名片页面样式」页签只提交
		// order/背景/时间档位，若这里无条件写缺省值，会把客户选好的高级风格
		// 静默冲回 default——没人报错、后台与访客所见悄悄不一致。
		themeTouched := req.StyleID != nil || req.BrandColorID != nil || req.LayoutVariants != nil
		styleID := mptemplate.DefaultID
		var brandColorID *string
		if req.StyleID != nil {
			if sid := mptemplate.NormalizeStyle(*req.StyleID); sid == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "整体风格无效"})
				return
			} else {
				styleID = sid
			}
		}
		if req.BrandColorID != nil {
			bc := *req.BrandColorID
			if bc != "" {
				if !mptemplate.IsKnownBrandColor(bc) {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "品牌色系无效"})
					return
				}
				// P5：树形归属已废止，这里只留组合合法性兜底（挡未知风格 / 未知色系）。
				// 不能再按「色系属于哪个风格」拒绝，否则 3/4 的组合会被无声砍掉。
				if !mptemplate.IsValidCombo(styleID, &bc) {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "风格与品牌色系组合无效"})
					return
				}
				brandColorID = &bc
			}
			// 显式传空串 = 用该风格默认色（brandColorID 保持 nil）。
		}
		// 模块变体：写库前过白名单，非法组合整单拒绝——后台是唯一写入方，
		// 存进一个不认识的 (module, variant) 只会让端上渲染出没有 .mv-* 规则的
		// 空白版式而没人报错（与 0079 的枚举值同口径）。显式空对象合法 = 清空覆盖。
		layoutVariantsJSON := ""
		if req.LayoutVariants != nil {
			if !stylepreset.ValidVariantMap(*req.LayoutVariants) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "模块变体组合无效"})
				return
			}
			b, err := json.Marshal(*req.LayoutVariants)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "模块变体组合无效"})
				return
			}
			// 空组合统一落空串，与第 1 期缺省口径一致（基线快照比较、脏值回落都按
			// 「空串或 {} = 无覆盖」处理；存 {} 会让两种空值在库里长得不一样）。
			if len(*req.LayoutVariants) == 0 {
				layoutVariantsJSON = ""
			} else {
				layoutVariantsJSON = string(b)
			}
		}

		// 授权只卡「新选高级款」这一个动作，不把整个 PUT 挂 RequireFeature：
		// 后者会连首页背景、板块顺序、时间档位一起拦掉，没买高级模板的客户
		// 连基础展示设置都保存不了。
		// 已在用高级款但授权到期时，带着同一个组合保存其它设置仍放行；
		// 切回默认也放行——降级只禁止「新选」，不破坏客户既有配置。
		if themeTouched && mptemplate.IsAdvancedCombo(styleID, brandColorID) {
			var cur model.HomeLayout
			curStyle, curBrand := mptemplate.DefaultID, (*string)(nil)
			if db.First(&cur, "company_id = ?", cid).Error == nil {
				curStyle, curBrand = effectiveStyleBrand(cur)
			}
			changed := curStyle != styleID || !brandEqual(curBrand, brandColorID)
			if changed &&
				!license.ResolveFor(c.Request.Context(), cid).HasFeature(mptemplate.FeatureAdvanced) {
				c.JSON(http.StatusOK, gin.H{"code": 403, "msg": "当前授权未开通高级风格模板，请联系服务商升级"})
				return
			}
		}

		orderJSON := ""
		if req.Order != nil {
			// []string 的 Marshal 没有失败分支（无 chan/func/循环引用），忽略 err 是安全的。
			b, _ := json.Marshal(*req.Order)
			orderJSON = string(b)
		}
		var hl model.HomeLayout
		if db.First(&hl, "company_id = ?", cid).Error != nil {
			// 新行：没显式提交 order 时也要落成合法缺省值，不能写 "null"
			// （端上会把空 id 当成不认识的模板）。风格两轴由 styleID（缺省 DefaultID）
			// / brandColorID 直接写入，不再有单列 templateId 派生。
			createdOrder := orderJSON
			if createdOrder == "" {
				createdOrder = `["achievement","service"]`
			}
			created := model.HomeLayout{
				CompanyID:       cid,
				Order:           createdOrder,
				ProjectTimeMode: model.DefaultTimeMode,
				ServiceTimeMode: model.DefaultTimeMode,
				StyleID:         styleID,
				BrandColorID:    brandColorID,
				// 风格系统 v2：新行显式落变体组合（未提交即空串 = 沿用全局风格）。
				LayoutVariants: layoutVariantsJSON,
				CategoryLimit:  model.DefaultCategoryLimit,
				FeaturedCount:  model.DefaultFeaturedCount,
				FeaturedEffect: model.DefaultFeaturedEffect,
				// 0053：新行必须显式带上两个缺省档。GORM 的 default tag 只在
				// 零值字段上生效，但这里显式写出来更抗「有人改了 tag」。
				LogoSize:  model.DefaultLogoSize,
				LogoAlign: model.DefaultLogoAlign,
				// 0072：新行同样显式带缺省。ShowLeadEntry 缺省 true 是硬要求——
				// GORM 的 default tag 对 bool 零值会生效，但显式写出来更抗「有人改了 tag」。
				ShowLeadEntry:     true,
				LeadPromiseDays:   0,
				PortalLeadTarget:  model.PortalLeadTargetAdmin,
				PortalLeadStaffID: 0,
				// 0125：新行显式落门户页门面缺省，避免 tag 改动造成零突变失效。
				PortalHeroMask:     model.DefaultPortalHeroMask,
				PortalShowContact:  true,
				PortalShowIntro:    true,
				PortalShowHonors:   true,
				PortalShowShowcase: true,
				PortalShowProjects: true,
				PortalShowServices: true,
				// 0128：新行显式落联系方式与四块标题缺省，避免 tag 改动导致零突变失效。
				PortalShowTel:           true,
				PortalShowAddress:       true,
				PortalShowHonorsTitle:   true,
				PortalShowProjectsTitle: true,
				PortalShowServicesTitle: true,
				PortalShowStaffTitle:    true,
				// 0130：新行显式落两项默认关闭、分类导航标题默认显示。
				PortalShowCategoriesTitle: true,
				// 0073：新行显式带缺省档，避免 tag 被改后静默变成空串。
				CoverNameAlign:  model.CoverNameAlignDefault,
				CoverNameFont:   model.CoverNameFontDefault,
				CoverNameWeight: model.CoverNameWeightDefault,
				CoverNameStyle:  model.CoverNameStyleDefault,
				CoverNameSize:   model.CoverNameSizeMedium,
				// 0075：新行显式带缺省，避免 tag 被改后静默变成空串。
				FeatDotStyle: model.FeatDotStyleBar,
				FeatDotColor: model.FeatDotColorTheme,
				FeatDotSize:  model.FeatDotSizeMedium,
				FeatDotAlign: model.FeatDotAlignCenter,
				// 0076：新行显式带缺省 true / 空串，避免 tag 被改后静默变成隐藏。
				ShowIntroTitle: true, ShowAchievementTitle: true, ShowServiceTitle: true,
				IntroTitle: "", AchievementTitle: "", ServiceTitle: "",
				// 0079：新行显式带缺省（九项显示 / 不截断 / 空标题）。与 0072 / 0076
				// 同一理由：GORM 的 default tag 在某些写法下会被绕过，显式写出来更抗
				// 「有人改了 tag」，也避免新租户建出来就少一块内容。
				ShowCompanyNameOnCard: true, ShowCaseButton: true,
				ShowProfileBlock: true, ShowServiceBlock: true, ShowMoreCases: true,
				ShowContactPhone: true, ShowContactLandline: true,
				ShowContactEmail: true, ShowContactAddress: true,
				ShowCardCodeEntry:    true,
				ShowPosterCard:       true,
				FeaturedSwipeEnabled: true,
				// 0094 / 0115：PUT 建行通常发生在 0094 之前建的老企业身上（从来没保存过
				// 首页布局，读侧一直按开启回落）。建行时保持开启，绝不能因为管理员第一次
				// 进来改个样式就把存量企业的员工名片墙关掉；新企业的行由 defaultHomeLayout
				// 建行时显式写 false。下面 req.ShowTeamWall != nil 时仍按请求覆盖。
				ShowTeamWall: true,
				IntroClamp:   0, LeadEntryTitle: "",
			}
			if req.BgImage != nil {
				created.BgImage = *req.BgImage
			}
			if req.BgMask != nil {
				created.BgMask = clampMask(*req.BgMask)
			}
			// 0095：新行显式落名片卡背景两列（缺省无背景 + 40 遮罩）。
			created.CardBgMask = 40
			if req.CardBgImage != nil {
				created.CardBgImage = *req.CardBgImage
			}
			if req.CardBgMask != nil {
				created.CardBgMask = clampMask(*req.CardBgMask)
			}
			// 0125：新行显式落门户页门面七项，缺省已在上字面量写明，这里只覆盖本次提交的项。
			if req.PortalHero != nil {
				created.PortalHero = *req.PortalHero
			}
			if req.PortalHeroMask != nil {
				created.PortalHeroMask = *req.PortalHeroMask
			}
			if req.PortalHeadline != nil {
				created.PortalHeadline = *req.PortalHeadline
			}
			if req.PortalShowContact != nil {
				created.PortalShowContact = *req.PortalShowContact
			}
			if req.PortalShowIntro != nil {
				created.PortalShowIntro = *req.PortalShowIntro
			}
			if req.PortalShowHonors != nil {
				created.PortalShowHonors = *req.PortalShowHonors
			}
			if req.PortalShowShowcase != nil && req.PortalShowProjects == nil && req.PortalShowServices == nil {
				created.PortalShowProjects = *req.PortalShowShowcase
				created.PortalShowServices = *req.PortalShowShowcase
			}
			if req.PortalShowProjects != nil {
				created.PortalShowProjects = *req.PortalShowProjects
			}
			if req.PortalShowServices != nil {
				created.PortalShowServices = *req.PortalShowServices
			}
			created.PortalShowShowcase = created.PortalShowProjects && created.PortalShowServices
			// 0128：只提交旧 portalShowContact 且未提交两颗新开关时同步跟随；
			// 兼容列恒等于两者相与。
			if req.PortalShowContact != nil && req.PortalShowTel == nil && req.PortalShowAddress == nil {
				created.PortalShowTel = *req.PortalShowContact
				created.PortalShowAddress = *req.PortalShowContact
			}
			if req.PortalShowTel != nil {
				created.PortalShowTel = *req.PortalShowTel
			}
			if req.PortalShowAddress != nil {
				created.PortalShowAddress = *req.PortalShowAddress
			}
			created.PortalShowContact = created.PortalShowTel && created.PortalShowAddress
			if req.PortalShowHonorsTitle != nil {
				created.PortalShowHonorsTitle = *req.PortalShowHonorsTitle
			}
			if req.PortalHonorsTitle != nil {
				created.PortalHonorsTitle = *req.PortalHonorsTitle
			}
			if req.PortalShowProjectsTitle != nil {
				created.PortalShowProjectsTitle = *req.PortalShowProjectsTitle
			}
			if req.PortalProjectsTitle != nil {
				created.PortalProjectsTitle = *req.PortalProjectsTitle
			}
			if req.PortalShowServicesTitle != nil {
				created.PortalShowServicesTitle = *req.PortalShowServicesTitle
			}
			if req.PortalServicesTitle != nil {
				created.PortalServicesTitle = *req.PortalServicesTitle
			}
			if req.PortalShowStaffTitle != nil {
				created.PortalShowStaffTitle = *req.PortalShowStaffTitle
			}
			if req.PortalStaffTitle != nil {
				created.PortalStaffTitle = *req.PortalStaffTitle
			}
			if req.PortalShowProjectCategories != nil {
				created.PortalShowProjectCategories = *req.PortalShowProjectCategories
			}
			if req.PortalShowCategories != nil {
				created.PortalShowCategories = *req.PortalShowCategories
			}
			if req.PortalShowCategoriesTitle != nil {
				created.PortalShowCategoriesTitle = *req.PortalShowCategoriesTitle
			}
			if req.PortalCategoriesTitle != nil {
				created.PortalCategoriesTitle = *req.PortalCategoriesTitle
			}
			if req.PortalOrder != nil {
				created.PortalOrder = portalOrderDB
			}
			// 0096：新行显式落分享封面与员工自助开关（缺省空串 / 关闭）。
			if req.ShareCover != nil {
				created.ShareCover = *req.ShareCover
			}
			// 0116：转发标题模板缺省空串（端上用内置默认模板），只有显式提交才覆盖。
			if req.ShareTitleTemplate != nil {
				created.ShareTitleTemplate = *req.ShareTitleTemplate
			}
			if req.StaffStyleEnabled != nil {
				created.StaffStyleEnabled = *req.StaffStyleEnabled
			}
			if req.StaffCardBgEnabled != nil {
				created.StaffCardBgEnabled = *req.StaffCardBgEnabled
			}
			created.BgGradientStrength = 100
			if req.BgGradientStrength != nil {
				created.BgGradientStrength = clampMask(*req.BgGradientStrength)
			}
			if req.CategoryLimit != nil {
				created.CategoryLimit = *req.CategoryLimit
			}
			if req.FeaturedCount != nil {
				created.FeaturedCount = *req.FeaturedCount
			}
			if req.FeaturedEffect != nil {
				created.FeaturedEffect = featuredEffect
			}
			if req.FeaturedRatio != nil {
				created.FeaturedRatio = featuredRatio
			}
			if req.FeaturedSwipeEnabled != nil {
				created.FeaturedSwipeEnabled = *req.FeaturedSwipeEnabled
			}
			if req.ShowTeamWall != nil {
				created.ShowTeamWall = *req.ShowTeamWall
			}
			if req.ShowCategoryName != nil {
				created.ShowCategoryName = *req.ShowCategoryName
			}
			if req.ShowServiceName != nil {
				created.ShowServiceName = *req.ShowServiceName
			}
			if req.ShowFeaturedName != nil {
				created.ShowFeaturedName = *req.ShowFeaturedName
			}
			if projectMode != "" {
				created.ProjectTimeMode = projectMode
			}
			if serviceMode != "" {
				created.ServiceTimeMode = serviceMode
			}
			if logoSize != "" {
				created.LogoSize = logoSize
			}
			if logoAlign != "" {
				created.LogoAlign = logoAlign
			}
			if req.ShowLeadEntry != nil {
				created.ShowLeadEntry = *req.ShowLeadEntry
			}
			if req.LeadPromiseDays != nil {
				created.LeadPromiseDays = *req.LeadPromiseDays
			}
			if req.PortalLeadTarget != nil {
				created.PortalLeadTarget = *req.PortalLeadTarget
			}
			if req.PortalLeadStaffID != nil {
				created.PortalLeadStaffID = *req.PortalLeadStaffID
			}
			if req.CoverNameAlign != nil {
				created.CoverNameAlign = *req.CoverNameAlign
			}
			if req.CoverNameFont != nil {
				created.CoverNameFont = *req.CoverNameFont
			}
			if req.CoverNameWeight != nil {
				created.CoverNameWeight = *req.CoverNameWeight
			}
			if req.CoverNameStyle != nil {
				created.CoverNameStyle = *req.CoverNameStyle
			}
			if req.CoverNameSize != nil {
				created.CoverNameSize = *req.CoverNameSize
			}
			if req.FeatDotStyle != nil {
				created.FeatDotStyle = *req.FeatDotStyle
			}
			if req.FeatDotColor != nil {
				created.FeatDotColor = *req.FeatDotColor
			}
			if req.FeatDotSize != nil {
				created.FeatDotSize = *req.FeatDotSize
			}
			if req.FeatDotAlign != nil {
				created.FeatDotAlign = *req.FeatDotAlign
			}
			if req.ShowIntroTitle != nil {
				created.ShowIntroTitle = *req.ShowIntroTitle
			}
			if req.ShowAchievementTitle != nil {
				created.ShowAchievementTitle = *req.ShowAchievementTitle
			}
			if req.ShowServiceTitle != nil {
				created.ShowServiceTitle = *req.ShowServiceTitle
			}
			if req.IntroTitle != nil {
				created.IntroTitle = normalizeModuleTitle(*req.IntroTitle)
			}
			if req.AchievementTitle != nil {
				created.AchievementTitle = normalizeModuleTitle(*req.AchievementTitle)
			}
			if req.ServiceTitle != nil {
				created.ServiceTitle = normalizeModuleTitle(*req.ServiceTitle)
			}
			// 0079：同一手法——只有本次显式提交了才覆盖新行上的缺省值。
			if req.ShowCompanyNameOnCard != nil {
				created.ShowCompanyNameOnCard = *req.ShowCompanyNameOnCard
			}
			if req.ShowCaseButton != nil {
				created.ShowCaseButton = *req.ShowCaseButton
			}
			if req.ShowCardCodeEntry != nil {
				created.ShowCardCodeEntry = *req.ShowCardCodeEntry
			}
			if req.ShowPosterCard != nil {
				created.ShowPosterCard = *req.ShowPosterCard
			}
			if req.ShowProfileBlock != nil {
				created.ShowProfileBlock = *req.ShowProfileBlock
			}
			if req.ShowServiceBlock != nil {
				created.ShowServiceBlock = *req.ShowServiceBlock
			}
			if req.ShowMoreCases != nil {
				created.ShowMoreCases = *req.ShowMoreCases
			}
			if req.ShowContactPhone != nil {
				created.ShowContactPhone = *req.ShowContactPhone
			}
			if req.ShowContactLandline != nil {
				created.ShowContactLandline = *req.ShowContactLandline
			}
			if req.ShowContactEmail != nil {
				created.ShowContactEmail = *req.ShowContactEmail
			}
			if req.ShowContactAddress != nil {
				created.ShowContactAddress = *req.ShowContactAddress
			}
			if req.IntroClamp != nil {
				created.IntroClamp = *req.IntroClamp
			}
			if req.LeadEntryTitle != nil {
				created.LeadEntryTitle = *req.LeadEntryTitle
			}
			if err := db.Create(&created).Error; err != nil {
				dbWriteFailed(c, "新建首页布局", "保存失败，请稍后重试", err)
				return
			}
		} else {
			upd := map[string]interface{}{}
			if orderJSON != "" {
				upd["order_col"] = orderJSON
			}
			if req.BgImage != nil {
				upd["bg_image"] = *req.BgImage
			}
			if req.BgMask != nil {
				upd["bg_mask"] = clampMask(*req.BgMask)
			}
			// 0095：名片卡背景图与遮罩只在本次显式提交时写，风格页只提交两轴时不能冲掉。
			if req.CardBgImage != nil {
				upd["card_bg_image"] = *req.CardBgImage
			}
			if req.CardBgMask != nil {
				upd["card_bg_mask"] = clampMask(*req.CardBgMask)
			}
			// 0096：分享封面与员工自助开关只在显式提交时写，局部保存不能冲掉。
			if req.ShareCover != nil {
				upd["share_cover"] = *req.ShareCover
			}
			// 0116：转发标题模板同样只在显式提交时写（空串 = 显式清空回默认模板）。
			if req.ShareTitleTemplate != nil {
				upd["share_title_template"] = *req.ShareTitleTemplate
			}
			if req.StaffStyleEnabled != nil {
				upd["staff_style_enabled"] = *req.StaffStyleEnabled
			}
			if req.StaffCardBgEnabled != nil {
				upd["staff_card_bg_enabled"] = *req.StaffCardBgEnabled
			}
			if req.BgGradientStrength != nil {
				upd["bg_gradient_strength"] = clampMask(*req.BgGradientStrength)
			}
			if req.CategoryLimit != nil {
				upd["category_limit"] = *req.CategoryLimit
			}
			if req.FeaturedCount != nil {
				upd["featured_count"] = *req.FeaturedCount
			}
			if featuredEffect != "" {
				upd["featured_effect"] = featuredEffect
			}
			if featuredRatio != "" {
				upd["featured_ratio"] = featuredRatio
			}
			// 0093 手势滑动开关只在本次显式提交时写；风格页只提交两轴时不能冲掉 false。
			if req.FeaturedSwipeEnabled != nil {
				upd["featured_swipe_enabled"] = *req.FeaturedSwipeEnabled
			}
			// 0094 门户员工名片墙开关同样只在显式提交时写。
			if req.ShowTeamWall != nil {
				upd["show_team_wall"] = *req.ShowTeamWall
			}
			// 两个开关只在本次显式提交时写：指针区分「未提供」与「传 false」，
			// 前者保持原值——否则后台只改分类数量的那次保存会把刚打开的名称开关关掉。
			if req.ShowCategoryName != nil {
				upd["show_category_name"] = *req.ShowCategoryName
			}
			if req.ShowServiceName != nil {
				upd["show_service_name"] = *req.ShowServiceName
			}
			if req.ShowFeaturedName != nil {
				upd["show_featured_name"] = *req.ShowFeaturedName
			}
			if projectMode != "" {
				upd["project_time_mode"] = projectMode
			}
			if serviceMode != "" {
				upd["service_time_mode"] = serviceMode
			}
			// LOGO 两档只在本次显式提交时写：否则背景页签的保存会把客户调好的档位
			// 静默冲回缺省（与上面两个开关同一类静默丢失）。
			if logoSize != "" {
				upd["logo_size"] = logoSize
			}
			if logoAlign != "" {
				upd["logo_align"] = logoAlign
			}
			// 留资入口两项只在本次显式提交时写：背景页签的保存不能把客户
			// 关掉的入口重新打开、也不能把承诺天数清零（与上面两个开关同一类静默丢失）。
			if req.ShowLeadEntry != nil {
				upd["show_lead_entry"] = *req.ShowLeadEntry
			}
			if req.LeadPromiseDays != nil {
				upd["lead_promise_days"] = *req.LeadPromiseDays
			}
			if req.PortalLeadTarget != nil {
				upd["portal_lead_target"] = *req.PortalLeadTarget
			}
			if req.PortalLeadStaffID != nil {
				upd["portal_lead_staff_id"] = *req.PortalLeadStaffID
			}
			// 0125：门户页专属门面七项只在本次显式提交时写，其它页签的保存
			// 不能把客户配好的头图 / 标语 / 展示开关静默冲回缺省。
			if req.PortalHero != nil {
				upd["portal_hero"] = *req.PortalHero
			}
			if req.PortalHeroMask != nil {
				upd["portal_hero_mask"] = *req.PortalHeroMask
			}
			if req.PortalHeadline != nil {
				upd["portal_headline"] = *req.PortalHeadline
			}
			if req.PortalShowContact != nil {
				upd["portal_show_contact"] = *req.PortalShowContact
			}
			if req.PortalShowIntro != nil {
				upd["portal_show_intro"] = *req.PortalShowIntro
			}
			if req.PortalShowHonors != nil {
				upd["portal_show_honors"] = *req.PortalShowHonors
			}
			if req.PortalShowShowcase != nil || req.PortalShowProjects != nil || req.PortalShowServices != nil {
				sp, ss := hl.PortalShowProjects, hl.PortalShowServices
				if req.PortalShowShowcase != nil && req.PortalShowProjects == nil && req.PortalShowServices == nil {
					sp, ss = *req.PortalShowShowcase, *req.PortalShowShowcase
				}
				if req.PortalShowProjects != nil {
					sp = *req.PortalShowProjects
				}
				if req.PortalShowServices != nil {
					ss = *req.PortalShowServices
				}
				upd["portal_show_projects"] = sp
				upd["portal_show_services"] = ss
				upd["portal_show_showcase"] = sp && ss
			}
			// 0128：联系电话 / 企业地址独立显隐，兼容列 portal_show_contact = 两者相与。
			// 只提交旧开关且未提交新开关时，新两列同步跟随旧值。
			if req.PortalShowContact != nil || req.PortalShowTel != nil || req.PortalShowAddress != nil {
				st, sa := hl.PortalShowTel, hl.PortalShowAddress
				if req.PortalShowContact != nil && req.PortalShowTel == nil && req.PortalShowAddress == nil {
					st, sa = *req.PortalShowContact, *req.PortalShowContact
				}
				if req.PortalShowTel != nil {
					st = *req.PortalShowTel
				}
				if req.PortalShowAddress != nil {
					sa = *req.PortalShowAddress
				}
				upd["portal_show_tel"] = st
				upd["portal_show_address"] = sa
				upd["portal_show_contact"] = st && sa
			}
			// 0128：四块中间板块标题的显示开关与自定义名称（空串合法 = 回落默认名）。
			if req.PortalShowHonorsTitle != nil {
				upd["portal_show_honors_title"] = *req.PortalShowHonorsTitle
			}
			if req.PortalHonorsTitle != nil {
				upd["portal_honors_title"] = *req.PortalHonorsTitle
			}
			if req.PortalShowProjectsTitle != nil {
				upd["portal_show_projects_title"] = *req.PortalShowProjectsTitle
			}
			if req.PortalProjectsTitle != nil {
				upd["portal_projects_title"] = *req.PortalProjectsTitle
			}
			if req.PortalShowServicesTitle != nil {
				upd["portal_show_services_title"] = *req.PortalShowServicesTitle
			}
			if req.PortalServicesTitle != nil {
				upd["portal_services_title"] = *req.PortalServicesTitle
			}
			if req.PortalShowStaffTitle != nil {
				upd["portal_show_staff_title"] = *req.PortalShowStaffTitle
			}
			if req.PortalStaffTitle != nil {
				upd["portal_staff_title"] = *req.PortalStaffTitle
			}
			if req.PortalShowProjectCategories != nil {
				upd["portal_show_project_categories"] = *req.PortalShowProjectCategories
			}
			if req.PortalShowCategories != nil {
				upd["portal_show_categories"] = *req.PortalShowCategories
			}
			if req.PortalShowCategoriesTitle != nil {
				upd["portal_show_categories_title"] = *req.PortalShowCategoriesTitle
			}
			if req.PortalCategoriesTitle != nil {
				upd["portal_categories_title"] = *req.PortalCategoriesTitle
			}
			if req.PortalOrder != nil {
				upd["portal_order"] = portalOrderDB
			}
			// 封面图名称四档只在本次显式提交时写：风格页只提交两轴时不能冲回缺省。
			if req.CoverNameAlign != nil {
				upd["cover_name_align"] = *req.CoverNameAlign
			}
			if req.CoverNameFont != nil {
				upd["cover_name_font"] = *req.CoverNameFont
			}
			if req.CoverNameWeight != nil {
				upd["cover_name_weight"] = *req.CoverNameWeight
			}
			if req.CoverNameStyle != nil {
				upd["cover_name_style"] = *req.CoverNameStyle
			}
			if req.CoverNameSize != nil {
				upd["cover_name_size"] = *req.CoverNameSize
			}
			// 指示条四档只在本次显式提交时写：风格页只提交两轴时不能冲回缺省。
			if req.FeatDotStyle != nil {
				upd["feat_dot_style"] = *req.FeatDotStyle
			}
			if req.FeatDotColor != nil {
				upd["feat_dot_color"] = *req.FeatDotColor
			}
			if req.FeatDotSize != nil {
				upd["feat_dot_size"] = *req.FeatDotSize
			}
			if req.FeatDotAlign != nil {
				upd["feat_dot_align"] = *req.FeatDotAlign
			}
			if req.ShowIntroTitle != nil {
				upd["show_intro_title"] = *req.ShowIntroTitle
			}
			if req.ShowAchievementTitle != nil {
				upd["show_achievement_title"] = *req.ShowAchievementTitle
			}
			if req.ShowServiceTitle != nil {
				upd["show_service_title"] = *req.ShowServiceTitle
			}
			// 名称 trim + 按 rune 截断 32 字：空串是合法值（= 回落默认名），
			// 所以不能像别的字段那样用空串判断「没提交」——是否提交看指针。
			if req.IntroTitle != nil {
				upd["intro_title"] = normalizeModuleTitle(*req.IntroTitle)
			}
			if req.AchievementTitle != nil {
				upd["achievement_title"] = normalizeModuleTitle(*req.AchievementTitle)
			}
			if req.ServiceTitle != nil {
				upd["service_title"] = normalizeModuleTitle(*req.ServiceTitle)
			}
			// 0079：九个开关、截断行数、留资入口标题只在本次显式提交时写。
			// 少了这层「是否提交」的判断，风格页签只提交两轴的那次保存就会把
			// 客户关掉的模块重新打开（或反过来把整块关掉）——没有人报错，
			// 客户只看到首页某一块自己消失了或自己冒出来了。
			if req.ShowCompanyNameOnCard != nil {
				upd["show_company_name_on_card"] = *req.ShowCompanyNameOnCard
			}
			if req.ShowCaseButton != nil {
				upd["show_case_button"] = *req.ShowCaseButton
			}
			if req.ShowCardCodeEntry != nil {
				upd["show_card_code_entry"] = *req.ShowCardCodeEntry
			}
			if req.ShowPosterCard != nil {
				upd["show_poster_card"] = *req.ShowPosterCard
			}
			if req.CardCodeBadgeStyle != nil {
				upd["card_code_badge_style"] = model.NormalizeCardCodeBadgeStyle(*req.CardCodeBadgeStyle)
			}
			if req.CodeModalStyle != nil {
				upd["code_modal_style"] = model.NormalizeCodeModalStyle(*req.CodeModalStyle)
			}
			if req.ShowProfileBlock != nil {
				upd["show_profile_block"] = *req.ShowProfileBlock
			}
			if req.ShowServiceBlock != nil {
				upd["show_service_block"] = *req.ShowServiceBlock
			}
			if req.ShowMoreCases != nil {
				upd["show_more_cases"] = *req.ShowMoreCases
			}
			if req.ShowContactPhone != nil {
				upd["show_contact_phone"] = *req.ShowContactPhone
			}
			if req.ShowContactLandline != nil {
				upd["show_contact_landline"] = *req.ShowContactLandline
			}
			if req.ShowContactEmail != nil {
				upd["show_contact_email"] = *req.ShowContactEmail
			}
			if req.ShowContactAddress != nil {
				upd["show_contact_address"] = *req.ShowContactAddress
			}
			if req.IntroClamp != nil {
				upd["intro_clamp"] = *req.IntroClamp
			}
			if req.LeadEntryTitle != nil {
				upd["lead_entry_title"] = *req.LeadEntryTitle
			}
			// 只在本次显式提交了风格字段时才写风格两列：否则只提交 order / 背景 /
			// 时间档位的页签会把客户选好的模板静默冲回 default（见 themeTouched 注释）。
			// style_id / brand_color_id 是存储真值；brand_color_id 是 *string，
			// nil 即写 NULL（用风格默认色）。
			if themeTouched {
				upd["style_id"] = styleID
				upd["brand_color_id"] = brandColorID
			}
			// 变体与两轴同属风格页签：显式提交（含空对象清空）才写，未提交保持原值。
			if req.LayoutVariants != nil {
				upd["layout_variants"] = layoutVariantsJSON
			}
			// 0067：任何一次成功保存都递增展示配置版本，端上据此检测变化并自动刷新。
			// 用 SQL 表达式而非读改写：并发保存时两次 +1 不会互相覆盖（GORM 的 Updates
			// 遇到 map 里 gorm.Expr 会原样下发，不会被引号包成字符串）。
			// 放在 len(upd) 判断之前，保证即使本次是「无字段变化的空保存」，版本也会
			// 递增——管理员点保存就是「我改了配置」的语义，端上应无条件重拉一次。
			upd["config_version"] = gorm.Expr("config_version + 1")
			// 三个页签各存各的：只带风格字段的 payload 只改风格三列，
			// 其余展示配置一律不动。0067 起 upd 恒含 config_version，故每次保存
			// 都至少更新一列——「无字段空保存」也会递增版本，端上无条件重拉一次。
			if len(upd) > 0 {
				if err := db.Model(&hl).Updates(upd).Error; err != nil {
					dbWriteFailed(c, "更新首页布局", "保存失败，请稍后重试", err)
					return
				}
			}
		}
		// 首页文字两档位：物理列在 company_infos / company_profiles，用窄更新只碰这一列，
		// 不带全量字段避免误清空公司信息 / 简介视频。任一次写失败即整体报错——
		// 静默放过会出现「样式页看着存了、端上字号没变」这类无从察觉的失败。
		if nameScale != "" {
			if err := saveHomeTextScale(db, "company_infos", cid, "company_name_scale", nameScale); err != nil {
				dbWriteFailed(c, "保存首页公司名档位", "保存失败，请稍后重试", err)
				return
			}
		}
		if introScale != "" {
			if err := saveHomeTextScale(db, "company_profiles", cid, "intro_font_scale", introScale); err != nil {
				dbWriteFailed(c, "保存首页简介档位", "保存失败，请稍后重试", err)
				return
			}
		}

		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentLayout, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{
				"orderTouched": orderJSON != "", "themeTouched": themeTouched,
				"nameTouched": nameScale != "", "introTouched": introScale != "",
				"categoryTouched": req.CategoryLimit != nil,
				"featuredTouched": req.FeaturedCount != nil || req.FeaturedEffect != nil || req.FeaturedSwipeEnabled != nil,
				"teamWallTouched": req.ShowTeamWall != nil,
				"logoTouched":     logoSize != "" || logoAlign != "",
				"leadTouched":     req.ShowLeadEntry != nil || req.LeadPromiseDays != nil || req.LeadEntryTitle != nil || req.PortalLeadTarget != nil || req.PortalLeadStaffID != nil,
				"portalFaceTouched": req.PortalHero != nil || req.PortalHeroMask != nil || req.PortalHeadline != nil ||
					req.PortalShowContact != nil || req.PortalShowIntro != nil || req.PortalShowHonors != nil ||
					req.PortalShowShowcase != nil || req.PortalShowProjects != nil || req.PortalShowServices != nil ||
					req.PortalShowTel != nil || req.PortalShowAddress != nil ||
					req.PortalShowHonorsTitle != nil || req.PortalHonorsTitle != nil ||
					req.PortalShowProjectsTitle != nil || req.PortalProjectsTitle != nil ||
					req.PortalShowServicesTitle != nil || req.PortalServicesTitle != nil ||
					req.PortalShowStaffTitle != nil || req.PortalStaffTitle != nil ||
					req.PortalShowProjectCategories != nil || req.PortalShowCategories != nil ||
					req.PortalShowCategoriesTitle != nil || req.PortalCategoriesTitle != nil ||
					req.PortalOrder != nil,
			},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
}

// homeTextScales 读首页视频下方两处文字的展示档位，供「名片页面样式」页签回显。
// 两列物理上仍在 company_infos / company_profiles，但控件已归 home-layout 端点管，
// 避免再给这两个字段开一对专门端点（写入口越少越不容易半接线）。
// 缺省 / 历史空串一律归一成 large——新租户和升级存量都不能让前端 radio 落空。
func homeTextScales(db *gorm.DB, cid int64) (nameScale, introScale string) {
	nameScale, introScale = model.DefaultTextScale, model.DefaultTextScale
	var ci model.CompanyInfo
	if db.Select("company_name_scale").Limit(1).Find(&ci, "company_id = ?", cid).RowsAffected > 0 {
		nameScale = model.NormalizeCompanyNameScale(ci.CompanyNameScale)
	}
	var cp model.CompanyProfile
	if db.Select("intro_font_scale").Limit(1).Find(&cp, "company_id = ?", cid).RowsAffected > 0 {
		introScale = model.NormalizeIntroFontScale(cp.IntroFontScale)
	}
	return
}

// saveHomeTextScale 窄更新单个档位列：行存在只改这一列、不碰其它字段；
// 不存在则建行带该档位（新租户可能从样式页先配档位，此时基础信息行还没有）。
// 判「行是否存在」用 Limit(1).Find 而非 RowsAffected——MySQL 原样 UPDATE 返 0，
// 把 0 当成「没找到」会走建行分支撞唯一键。
func saveHomeTextScale(db *gorm.DB, table string, cid int64, column, scale string) error {
	exists := false
	switch table {
	case "company_infos":
		var ci model.CompanyInfo
		exists = db.Select("id").Limit(1).Find(&ci, "company_id = ?", cid).RowsAffected > 0
	case "company_profiles":
		var cp model.CompanyProfile
		exists = db.Select("id").Limit(1).Find(&cp, "company_id = ?", cid).RowsAffected > 0
	}
	if exists {
		return db.Table(table).Where("company_id = ?", cid).Update(column, scale).Error
	}
	if table == "company_profiles" {
		return db.Create(&model.CompanyProfile{CompanyID: cid, IntroFontScale: scale, VideoSource: model.VideoSourceNone}).Error
	}
	return db.Create(&model.CompanyInfo{CompanyID: cid, CompanyNameScale: scale}).Error
}

// clampMask 把遮罩浓度钳制到 0~100（前端滑块范围一致，服务端兜底防越界写入）。
// 也用于首页顶部品牌主色浓度——两者都是 0~100 的滑杆，钳制规则相同。
func clampMask(v int) int {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return v
}

// normalizeModuleTitle 清洗模块自定义标题（0076）：去首尾空白 + 按 rune 截断 32 字。
// 空串是合法值（端上回落写死默认名），调用方靠指针区分「没提交」与「提交空串」。
// 按 rune 而非 byte：列在 MySQL 是 VARCHAR(32) 按字符计，中文一个字 3 字节，
// 按字节截断会把一个汉字劈成两半、存出乱码；按 rune 截断两边口径一致。
func normalizeModuleTitle(v string) string {
	s := strings.TrimSpace(v)
	r := []rune(s)
	if len(r) > 32 {
		return string(r[:32])
	}
	return s
}

// effectiveStyleBrand 返回某行的有效两轴值：优先读 style_id / brand_color_id。
// style_id 在 0042 迁移与 SQLite AutoMigrate 均有 DEFAULT 'default'，存量行已回填，
// 理论上非空；空串兜底按 DefaultID 渲染（视觉与上线前逐字一致），不再依赖已删除的
// template_id 兼容列（见迁移 0043）。
func effectiveStyleBrand(hl model.HomeLayout) (string, *string) {
	if hl.StyleID != "" {
		return hl.StyleID, hl.BrandColorID
	}
	return mptemplate.DefaultID, nil
}

// brandEqual 比较两个 *string 色系是否相等（均 nil 视为相等）。
func brandEqual(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// registerSortRoute 注册「批量排序」接口，项目案例 / 业绩分类 / 业务服务共用。
//
// 请求体为 [{id, sort}]，在单个事务内逐条更新，避免前端拖拽或上下箭头
// 调整顺序时中途失败留下「部分生效」的中间态。
//
// companyID 在请求时解析目标租户（见 targetCompanyID）：排序更新同样带
// company_id 条件，企业管理员排不到别家的数据。
//
// ⚠️ 调用位置有约束：本函数注册的静态 /sort 路由必须排在同资源的
// PUT /xxx/:id 之前注册，否则 "sort" 会被 :id 参数路由匹配吞掉。
func registerSortRoute(r *gin.Engine, db *gorm.DB, path string, dest interface{}, companyID func(*gin.Context) int64) {
	r.PUT(path, middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var items []struct {
			ID   int64 `json:"id"`
			Sort int   `json:"sort"`
		}
		if c.ShouldBindJSON(&items) != nil || len(items) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid := companyID(c)
		tx := db.Begin()
		if tx.Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败，请稍后重试"})
			return
		}
		for _, it := range items {
			if it.ID <= 0 {
				continue
			}
			if err := tx.Model(dest).Where("id = ? AND company_id = ?", it.ID, cid).
				Update("sort", it.Sort).Error; err != nil {
				tx.Rollback()
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "更新失败"})
				return
			}
		}
		if err := tx.Commit().Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionContentSort, TargetType: "sort", TargetID: c.FullPath(),
			Detail: map[string]any{"count": len(items)},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
}

// bindProject 解析项目案例的写请求体（album 为字符串数组，映射至 JSON 列）
// bindProject 解析并归一项目案例入参。
//
// 归一放在这里而不是两个调用点各写一遍：POST 与 PUT 共用这个函数，两处各写一次的话，
// 将来加第三个入口（批量导入 / 复制案例）必然漏，而漏了不会报错——只是那个入口写进
// 库的又是历史形态，半年后查不出来是谁绕过了归一。
//
// 归一失败返回 false 且已经写好响应：cover / album 里出现别家企业的键或伪协议时，
// 放弃整个保存比「把非法那一张丢掉、其余照写」安全——后者会让用户以为图集全存上了。
func bindProject(c *gin.Context, cfg config.Config, companyID int64) (projectInput, bool) {
	var in projectInput
	if c.ShouldBindJSON(&in) != nil || in.Name == "" {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
		return in, false
	}
	cover, err := normalizeResourceRef(cfg, companyID, "project.cover", in.Cover)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "封面地址不合法，请重新上传"})
		return in, false
	}
	album, err := normalizeResourceRefs(cfg, companyID, "project.album", in.Album)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "图集地址不合法，请重新上传"})
		return in, false
	}
	in.Cover, in.Album = cover, album
	return in, true
}

type projectInput struct {
	CategoryID     int64    `json:"categoryId"`
	Name           string   `json:"name"`
	Summary        string   `json:"summary"`
	Detail         string   `json:"detail"`
	Cover          string   `json:"cover"`
	Album          []string `json:"album"`
	IsHomeFeatured bool     `json:"isHomeFeatured"`
	Enabled        bool     `json:"enabled"`
	Sort           int      `json:"sort"`
}

// projectToMap 把模型转为含 album 数组的响应结构（模型 Album 为 json:"-"）
func projectToMap(p model.ProjectCase) gin.H {
	var album []string
	if p.Album != "" {
		// 与公开接口同口径：脏 JSON 留痕后降级为空相册，后台仍能打开编辑页修复。
		if err := json.Unmarshal([]byte(p.Album), &album); err != nil {
			log.Printf("[CONTENT][WARN] 案例相册解析失败 project=%d（后台出参已按空相册）：%v", p.ID, err)
			album = nil
		}
	}
	// 后台出参与公开 /api/projects/:id 同一口径：库里是裸键时也要补回 /uploads/ 前缀，
	// 否则运营在编辑页看到封面/图集破图，而公开页正常——这种「一半好一半坏」最容易被
	// 当成前端 bug 排查半天。p 是入参的值副本，解析不会影响 DB。
	p.ResolveRefs(model.PlatformOrigin())
	album = model.ResolveResourceRefs(album, model.PlatformOrigin())
	return gin.H{
		"id":             p.ID,
		"categoryId":     p.CategoryID,
		"name":           p.Name,
		"summary":        p.Summary,
		"detail":         p.Detail,
		"cover":          p.Cover,
		"album":          album,
		"isHomeFeatured": p.IsHomeFeatured,
		"enabled":        p.Enabled,
		"sort":           p.Sort,
		"createdAt":      p.CreatedAt,
		// 后台列表的「更新时间」列靠它：运营要判断的是「哪些案例内容旧了该翻新」，
		// 更新时间比创建时间更贴近这个问题。服务列表直接序列化整个模型，天然带 updatedAt。
		"updatedAt": p.UpdatedAt,
	}
}
