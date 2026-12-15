package handler

// P2 自定义字段：定义 / 值的后台读写 + 公开名片出参 + 行业包字段落地。
//
// 三条口径写在这里，避免每个入口各写一份：
//  1. 字段定义与值都是租户自己的行，运行期不读行业包清单（包只负责首次补默认值）；
//  2. 类型、选项、值的校验统一走 internal/customfield，包解析与后台写入同一套规则；
//  3. 值的关联用 field_id，字段 key 在租户内唯一且创建后不可改——改名只改 label。

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/customfield"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// fieldDefView 字段定义的出参：options 稳定为数组（不是 JSON 字符串 / null）。
type fieldDefView struct {
	ID        int64    `json:"id"`
	Key       string   `json:"key"`
	Label     string   `json:"label"`
	Type      string   `json:"type"`
	Scope     string   `json:"scope"`
	Options   []string `json:"options"`
	Sort      int      `json:"sort"`
	CreatedAt string   `json:"createdAt"`
}

func toFieldDefView(d model.CompanyFieldDef) (fieldDefView, error) {
	opts, err := customfield.NormalizeOptions(d.Options)
	if err != nil {
		return fieldDefView{}, err
	}
	return fieldDefView{
		ID: d.ID, Key: d.FieldKey, Label: d.Label, Type: d.FieldType, Scope: d.Scope,
		Options: opts, Sort: d.Sort, CreatedAt: d.CreatedAt.Format(time.RFC3339),
	}, nil
}

func listFieldDefRows(db *gorm.DB, companyID int64) ([]model.CompanyFieldDef, error) {
	var defs []model.CompanyFieldDef
	if err := db.Where("company_id = ?", companyID).Order("sort asc, id asc").Find(&defs).Error; err != nil {
		return nil, err
	}
	return defs, nil
}

// fieldSeed 行业包补字段用的最小定义（由 industrypack.Field 转换而来，避免 handler 反向依赖包结构）。
type fieldSeed struct {
	Key     string
	Label   string
	Type    string
	Scope   string
	Options []string
	Sort    int
}

// materializeFieldSeeds 按 key 幂等补字段定义：已存在一律不覆盖（那是客户自己的字段），
// 新增才写。任一条种子非法直接整批失败，不把半套字段落到客户身上。
func materializeFieldSeeds(tx *gorm.DB, companyID int64, seeds []fieldSeed) ([]string, error) {
	added := make([]string, 0)
	for _, s := range seeds {
		if err := customfield.ValidateKey(s.Key); err != nil {
			return nil, err
		}
		if err := customfield.ValidateLabel(s.Label); err != nil {
			return nil, err
		}
		if !customfield.ValidType(s.Type) || !customfield.ValidScope(s.Scope) {
			return nil, fmt.Errorf("字段 %q 的类型 %q 或范围 %q 不在白名单里", s.Key, s.Type, s.Scope)
		}
		opts, err := customfield.EncodeOptions(customfield.Type(s.Type), s.Options)
		if err != nil {
			return nil, fmt.Errorf("字段 %q 选项不合法：%w", s.Key, err)
		}
		var n int64
		if err := tx.Model(&model.CompanyFieldDef{}).
			Where("company_id = ? AND field_key = ?", companyID, s.Key).Count(&n).Error; err != nil {
			return nil, err
		}
		if n > 0 {
			continue
		}
		row := model.CompanyFieldDef{
			CompanyID: companyID, FieldKey: s.Key, Label: s.Label,
			FieldType: s.Type, Scope: s.Scope, Options: &opts, Sort: s.Sort,
		}
		if err := tx.Create(&row).Error; err != nil {
			return nil, fmt.Errorf("新增字段 %q 失败：%w", s.Key, err)
		}
		added = append(added, s.Key)
	}
	return added, nil
}

// RegisterFields 注册自定义字段接口（企业管理员 / 平台超管，按 targetCompanyID 分流）。
func RegisterFields(r *gin.Engine, db *gorm.DB) {
	auth := middleware.AuthMiddleware(db, "admin")

	r.GET("/api/admin/fields", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		defs, err := listFieldDefRows(db, cid)
		if err != nil {
			dbWriteFailed(c, "查询自定义字段", "读取字段失败，请稍后重试", err)
			return
		}
		out := make([]fieldDefView, 0, len(defs))
		for _, d := range defs {
			v, err := toFieldDefView(d)
			if err != nil {
				dbWriteFailed(c, "解析自定义字段选项", "字段配置损坏，请联系平台处理", err)
				return
			}
			out = append(out, v)
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": out})
	})

	r.POST("/api/admin/fields", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		var req struct {
			Key     string   `json:"key"`
			Label   string   `json:"label"`
			Type    string   `json:"type"`
			Scope   string   `json:"scope"`
			Options []string `json:"options"`
			Sort    int      `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 后台自建字段不要求运营想 key：留空时服务端分配，避免「f_123」这类内部标识
		// 出现在表单里给人填错。行业包的字段才有稳定 key。
		if strings.TrimSpace(req.Key) == "" {
			req.Key = fmt.Sprintf("f_%d", time.Now().UnixNano())
		}
		if err := customfield.ValidateKey(req.Key); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		if err := customfield.ValidateLabel(req.Label); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		if !customfield.ValidType(req.Type) || !customfield.ValidScope(req.Scope) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段类型或范围不在白名单里"})
			return
		}
		if _, err := customfield.EncodeOptions(customfield.Type(req.Type), req.Options); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		added, err := materializeFieldSeeds(db, cid, []fieldSeed{{
			Key: req.Key, Label: req.Label, Type: req.Type, Scope: req.Scope, Options: req.Options, Sort: req.Sort,
		}})
		if err != nil {
			dbWriteFailed(c, "新增自定义字段", "新增字段失败，请稍后重试", err)
			return
		}
		if len(added) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段标识已存在（同一企业不能重复）"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionFieldCreate, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{"fieldKey": req.Key, "fieldType": req.Type, "scope": req.Scope},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"fieldKey": req.Key}})
	})

	r.PUT("/api/admin/fields/:id", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段 id 不合法"})
			return
		}
		var d model.CompanyFieldDef
		if err := db.First(&d, "id = ? AND company_id = ?", id, cid).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段不存在"})
			return
		}
		var req struct {
			Label   string   `json:"label"`
			Options []string `json:"options"`
			Sort    int      `json:"sort"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		if err := customfield.ValidateLabel(req.Label); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		options, err := customfield.EncodeOptions(customfield.Type(d.FieldType), req.Options)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		// 选项收窄会让已填的值变得不合法；不能悄悄留着旧值让端上渲染出一个
		// 不在选项里的标签。先逐值校验，有一处不合法整单拒绝。
		if d.FieldType == string(customfield.TypeSingle) || d.FieldType == string(customfield.TypeMulti) {
			var table any = &model.CompanyFieldValue{}
			where := "company_id = ? AND field_id = ?"
			if d.Scope == string(customfield.ScopeEmployee) {
				table = &model.EmployeeFieldValue{}
			}
			var raws []struct{ Value string }
			if err := db.Model(table).Select("value").Where(where, cid, id).Scan(&raws).Error; err != nil {
				dbWriteFailed(c, "校验字段已填值", "修改字段失败，请稍后重试", err)
				return
			}
			opts, _ := customfield.NormalizeOptions(&options)
			for _, r := range raws {
				if _, err := customfield.ValidateValue(customfield.Type(d.FieldType), opts, r.Value); err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "有企业已填写的值不在新选项里，请先修改这些值再收窄选项"})
					return
				}
			}
		}
		if err := db.Model(&model.CompanyFieldDef{}).Where("id = ? AND company_id = ?", id, cid).
			Updates(map[string]any{"label": strings.TrimSpace(req.Label), "options": options, "sort": req.Sort}).Error; err != nil {
			dbWriteFailed(c, "修改自定义字段", "保存字段失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionFieldUpdate, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{"fieldKey": d.FieldKey},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"fieldKey": d.FieldKey}})
	})

	r.DELETE("/api/admin/fields/:id", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段 id 不合法"})
			return
		}
		var d model.CompanyFieldDef
		if err := db.First(&d, "id = ? AND company_id = ?", id, cid).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段不存在"})
			return
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Where("company_id = ? AND field_id = ?", cid, id).
				Delete(&model.CompanyFieldValue{}).Error; err != nil {
				return err
			}
			if err := tx.Where("company_id = ? AND field_id = ?", cid, id).
				Delete(&model.EmployeeFieldValue{}).Error; err != nil {
				return err
			}
			return tx.Where("id = ? AND company_id = ?", id, cid).Delete(&model.CompanyFieldDef{}).Error
		})
		if err != nil {
			dbWriteFailed(c, "删除自定义字段", "删除字段失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionFieldDelete, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: map[string]any{"fieldKey": d.FieldKey},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0})
	})

	r.GET("/api/admin/fields/values", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		scope := strings.TrimSpace(c.Query("scope"))
		if !customfield.ValidScope(scope) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段范围只能是 company 或 employee"})
			return
		}
		staffID, _ := strconv.ParseInt(c.Query("staffId"), 10, 64)
		if scope == string(customfield.ScopeEmployee) {
			if staffID <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先选择员工"})
				return
			}
			var n int64
			if err := db.Model(&model.Employee{}).Where("staff_id = ? AND company_id = ?", staffID, cid).
				Count(&n).Error; err != nil || n == 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在或不属于当前企业"})
				return
			}
		}
		data, err := loadFieldValues(db, cid, scope, staffID)
		if err != nil {
			dbWriteFailed(c, "查询字段值", "读取字段值失败，请稍后重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	r.PUT("/api/admin/fields/values", auth, func(c *gin.Context) {
		cid := targetCompanyID(c)
		var req struct {
			Scope   string                 `json:"scope"`
			StaffID int64                  `json:"staffId"`
			Values  map[string]interface{} `json:"values"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		if !customfield.ValidScope(req.Scope) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字段范围只能是 company 或 employee"})
			return
		}
		if req.Scope == string(customfield.ScopeEmployee) {
			if req.StaffID <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先选择员工"})
				return
			}
			var n int64
			if err := db.Model(&model.Employee{}).Where("staff_id = ? AND company_id = ?", req.StaffID, cid).
				Count(&n).Error; err != nil || n == 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在或不属于当前企业"})
				return
			}
		}
		defs, err := listFieldDefRows(db, cid)
		if err != nil {
			dbWriteFailed(c, "查询字段定义", "保存字段值失败，请稍后重试", err)
			return
		}
		byKey := map[string]model.CompanyFieldDef{}
		for _, d := range defs {
			byKey[d.FieldKey] = d
		}
		// 先全量校验再写库：一个键值非法就整单拒绝，不留下半截已保存的值。
		type pair struct {
			def   model.CompanyFieldDef
			value string
		}
		pairs := make([]pair, 0, len(req.Values))
		for key, raw := range req.Values {
			d, ok := byKey[key]
			if !ok || d.Scope != req.Scope {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf("字段 %q 不存在或不属于该范围", key)})
				return
			}
			opts, err := customfield.NormalizeOptions(d.Options)
			if err != nil {
				dbWriteFailed(c, "解析字段选项", "字段配置损坏，请联系平台处理", err)
				return
			}
			text, err := valueToText(raw)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf("字段 %q 的值格式不正确", key)})
				return
			}
			norm, err := customfield.ValidateValue(customfield.Type(d.FieldType), opts, text)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf("字段 %q：%s", d.Label, err.Error())})
				return
			}
			pairs = append(pairs, pair{def: d, value: norm})
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			for _, p := range pairs {
				if p.def.Scope == string(customfield.ScopeEmployee) {
					row := model.EmployeeFieldValue{
						CompanyID: cid, StaffID: req.StaffID, FieldID: p.def.ID, Value: p.value,
					}
					if err := tx.Clauses(clause.OnConflict{
						Columns:   []clause.Column{{Name: "staff_id"}, {Name: "field_id"}},
						DoUpdates: clause.AssignmentColumns([]string{"value"}),
					}).Create(&row).Error; err != nil {
						return err
					}
					continue
				}
				row := model.CompanyFieldValue{CompanyID: cid, FieldID: p.def.ID, Value: p.value}
				if err := tx.Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "company_id"}, {Name: "field_id"}},
					DoUpdates: clause.AssignmentColumns([]string{"value"}),
				}).Create(&row).Error; err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			dbWriteFailed(c, "保存自定义字段值", "保存字段值失败，请稍后重试", err)
			return
		}
		keys := make([]string, 0, len(pairs))
		for _, p := range pairs {
			keys = append(keys, p.def.FieldKey)
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionFieldValueSave, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			// 只记字段名与数量，不记值本身：值可能是门店经营信息，审计日志不该多存一份。
			Detail: map[string]any{"scope": req.Scope, "staffId": req.StaffID, "fields": keys},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"saved": len(pairs)}})
	})
}

func valueToText(raw interface{}) (string, error) {
	switch v := raw.(type) {
	case nil:
		return "", nil
	case string:
		return v, nil
	case []interface{}:
		b, err := json.Marshal(v)
		if err != nil {
			return "", err
		}
		return string(b), nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// loadFieldValues 返回 {fieldKey: value}，多选值还原成数组，其余是字符串。
func loadFieldValues(db *gorm.DB, cid int64, scope string, staffID int64) (map[string]interface{}, error) {
	defs, err := listFieldDefRows(db, cid)
	if err != nil {
		return nil, err
	}
	out := map[string]interface{}{}
	for _, d := range defs {
		if d.Scope != scope {
			continue
		}
		var value string
		if scope == string(customfield.ScopeEmployee) {
			var row model.EmployeeFieldValue
			err := db.Where("company_id = ? AND staff_id = ? AND field_id = ?", cid, staffID, d.ID).
				Limit(1).Find(&row).Error
			if err != nil {
				return nil, err
			}
			value = row.Value
		} else {
			var row model.CompanyFieldValue
			err := db.Where("company_id = ? AND field_id = ?", cid, d.ID).Limit(1).Find(&row).Error
			if err != nil {
				return nil, err
			}
			value = row.Value
		}
		if d.FieldType == string(customfield.TypeMulti) {
			out[d.FieldKey] = customfield.DecodeMulti(value)
		} else {
			out[d.FieldKey] = value
		}
	}
	return out, nil
}

// publicCardFields 公开名片动态字段：只下发有值的定义，按定义 sort 排列。
// 字段值不是 PII 白名单里的固定列，但都是客户主动填写并要对外展示的内容；
// 端上按 label/type 渲染，拿不到字段 key 之外的任何包信息。
func publicCardFields(db *gorm.DB, companyID, staffID int64) []gin.H {
	out := make([]gin.H, 0)
	defs, err := listFieldDefRows(db, companyID)
	if err != nil {
		log.Printf("[FIELD][ERROR] 公开名片读取字段定义失败 company=%d err=%v", companyID, err)
		return out
	}
	for _, d := range defs {
		var value string
		if d.Scope == string(customfield.ScopeEmployee) {
			if staffID <= 0 {
				continue
			}
			var row model.EmployeeFieldValue
			if err := db.Where("company_id = ? AND staff_id = ? AND field_id = ?", companyID, staffID, d.ID).
				Limit(1).Find(&row).Error; err != nil {
				log.Printf("[FIELD][ERROR] 公开名片读取员工字段值失败 company=%d staff=%d err=%v", companyID, staffID, err)
				continue
			}
			value = row.Value
		} else {
			var row model.CompanyFieldValue
			if err := db.Where("company_id = ? AND field_id = ?", companyID, d.ID).
				Limit(1).Find(&row).Error; err != nil {
				log.Printf("[FIELD][ERROR] 公开名片读取企业字段值失败 company=%d err=%v", companyID, err)
				continue
			}
			value = row.Value
		}
		if strings.TrimSpace(value) == "" {
			continue
		}
		v := interface{}(value)
		if d.FieldType == string(customfield.TypeMulti) {
			v = customfield.DecodeMulti(value)
		}
		out = append(out, gin.H{
			"key": d.FieldKey, "label": d.Label, "type": d.FieldType,
			"scope": d.Scope, "value": v,
		})
	}
	return out
}
