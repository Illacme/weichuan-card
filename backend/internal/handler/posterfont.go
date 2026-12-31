package handler

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// 海报动态字体子集（楷体 / 仿宋）。
//
// 为什么需要：Android AOSP 系统没有楷体/仿宋，微信原生 Canvas 2D 的 ctx.font
// 对具名中文字族解析也不稳，因此这两档在安卓上会落到通用 serif（思源宋体）。
// 用按「海报实际文字」动态切出的 WOFF 子集 + wx.loadFontFace(scopes:['native'])，
// 可以让这两档在所有机型上真正呈现楷书 / 仿宋字形，同时子集只有几十到百来 KB，
// 不必下发十几 MB 的完整中文字库。
//
// 原件（SIL OFL 1.1，可商用 / 可嵌入 / 可子集再分发）：
//   kai      = 霞鹜文楷 LXGWWenKai-Regular.ttf
//   fangsong = 寒蝉活仿宋 ChillHuoFangSong_Regular.otf
// 子集内字体族名改写为 WcPosterKai / WcPosterFangSong，避开 OFL 保留字体名。

const (
	posterSubsetMaxRunes = 600
	posterSubsetURLPrefix = "/poster-fonts/"
)

var (
	posterFontRoot     string
	posterFontGenMu    sync.Mutex
	posterFontFamilies = map[string]string{
		PosterFontKai:      "WcPosterKai",
		PosterFontFangSong: "WcPosterFangSong",
	}
)

// RegisterPosterFont 注册公开只读子集接口；root 为后端目录（其下 data/fonts 与 scripts/）。
func RegisterPosterFont(r *gin.Engine, root string) {
	posterFontRoot = root
	r.GET("/api/public/poster-font-subset", func(c *gin.Context) {
		family := c.Query("family")
		customName, ok := posterFontFamilies[family]
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "不支持的字体档位"})
			return
		}
		text := c.Query("text")
		if len([]rune(text)) > posterSubsetMaxRunes {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "文本过长"})
			return
		}
		path, err := ensurePosterFontSubset(family, text)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "字体子集生成失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{"family": customName, "path": path},
		})
	})
}

// subsetKey 把文本归一成有序去重字符集：相同字形集合的不同排版共享同一份缓存文件，
// 同时避免把用户输入原样拼进文件名。
func subsetKey(family, text string) string {
	seen := map[rune]bool{}
	for _, r := range text {
		seen[r] = true
	}
	runes := make([]rune, 0, len(seen))
	for r := range seen {
		runes = append(runes, r)
	}
	sort.Slice(runes, func(i, j int) bool { return runes[i] < runes[j] })
	h := sha1.New()
	h.Write([]byte(family + ":"))
	for _, r := range runes {
		h.Write([]byte(string(r)))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func posterSubsetDir() string {
	return filepath.Join(posterFontRoot, "data", "poster-fonts")
}

func ensurePosterFontSubset(family, text string) (string, error) {
	key := subsetKey(family, text)
	out := filepath.Join(posterSubsetDir(), key+".woff")
	if _, err := os.Stat(out); err == nil {
		return posterSubsetURLPrefix + key + ".woff", nil
	}
	posterFontGenMu.Lock()
	defer posterFontGenMu.Unlock()
	// 双检：并发进来时在锁内再看一次，避免重复跑子集脚本
	if _, err := os.Stat(out); err == nil {
		return posterSubsetURLPrefix + key + ".woff", nil
	}
	if err := os.MkdirAll(posterSubsetDir(), 0755); err != nil {
		return "", err
	}
	script := filepath.Join(posterFontRoot, "scripts", "subset_poster_font.py")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "python3", script, family, text, out)
	if b, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("subset %s: %v: %s", family, err, strings.TrimSpace(string(b)))
	}
	return posterSubsetURLPrefix + key + ".woff", nil
}
