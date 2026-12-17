package handler

import (
	"errors"
	"net/http"

	"weichuan/internal/industrypack"

	"github.com/gin-gonic/gin"
)

// industryPackHistory 包维度的版本历史（只读，平台超管）。
//
// 与企业侧 `/api/admin/my-industry-pack/history` 不是一个东西：那个读 audit_log，
// 回答「这家企业什么时候绑包 / 升级 / 换包」；这里读编译内置的归档快照，
// 回答「这个包的 1.0.0 → 1.1.0 → 1.2.0 到底改了什么」。两者不能合并，也不能互相替代。
//
// 历史校验失败（当前版本没归档 / 快照和清单不一致）是部署问题，如实回 500：
// 回落成空数组会让运营以为「这个包只有一版」，而真实情况是这次发版漏了归档。
func industryPackHistory(c *gin.Context) {
	h, err := industrypack.History(c.Param("code"))
	if err != nil {
		if errors.Is(err, industrypack.ErrNotFound) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "行业包不存在"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{
			"code": 1, "msg": "行业包版本历史不可用：" + err.Error(),
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": h})
}
