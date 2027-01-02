# 多租户自有存储 · P0b 业务 URL 边界清单

> **状态：清单 + 源码级守门已落地；出参侧（10 条公开 GET + signHandler + R11–R15 后台出口）
> 已全部接入；写入侧（W1 上传 / W2 素材 / W3 小程序码 / W5 预签名）已接入带归属前缀的对象键
> （`t/<cid>/...` / `p/...`；本地驱动仍存驱动返回的相对 URL，严格裸键 + nginx R1
> 属云驱动阶段）。**
> 所有行号来自 2026-11-13 对仓库的实读。守门在
> `backend/internal/storage/ref_boundaries_test.go`。
>
> 关联：`docs/tenant-storage-design.md` §3.1 / §4、`docs/commercial-readiness.md` 第五十三／五十七轮。
>
> **界面术语对照（2026-11-22）**：后台已把「存储档案」改称 **「文件存储」**、
> 「分发档案」改称 **「CDN 分发」**。下文「档案」指同一批配置，代码标识不变。
>
> **私有桶不改变本清单的出参契约（2026-11-23 / 第八十七轮）**：`public_read=false` 时
> 公开 GET 仍返回稳定的 `/uploads/t/<cid>/...`；`OriginFor` 继续回落平台统一入口，
> 只是读侧由 nginx 交给后端现签后 302。10 条公开 GET（0122 增 `/api/honors`）、后台出口与 `ResolveRef` 均不改。

---

## 0. 为什么先要一份清单

P0a 已经把纯函数写好了，但真正接入时最容易出事的**不是函数写错，是漏点**。
漏一个的表现是「同一张图在 A 页面是新的 `t/<cid>/...`、B 页面还是旧绝对 URL」，
或者更糟：某个后台表单把绝对 URL 直接写回库，把去 URL 化的成果冲掉，
而页面全 200、没有任何报错——又是「没人报错时用户无从察觉」。

**本轮最重要的发现**：P1 加的边缘缓存只覆盖 **5 条**公开只读接口
（`cdnCache(c)` 在 `handler/handler.go` 出现 5 次，TTL 现在由后台
「系统设置 → 小程序 → 公开接口缓存时长」配置，默认 0 = 关闭、可显式开启），
但 `handler.go` 里下发资源 URL 的公开 GET 有 **10 条**（0122 起）。
若照着「那五条缓存接口」去接 `ResolveRef`，会直接漏掉 5 条：

| 漏掉的接口 | 下发的资源字段 | 证据 |
| --- | --- | --- |
| `/api/company` | `logo` | `handler.go:144-147` |
| `/api/team` | `avatar`（白名单字段手工组装） | `handler.go:192`、`handler.go:206` 注释明确「刻意不设 Cache-Control」 |
| `/api/projects/:id` | `cover`、`album`（JSON 数组） | `handler.go:278-293` |
| `/api/services/:id` | 内嵌整个 `model.BizService`（含 `icon`） | `handler.go:326-329` |

所以设计稿 §3.1「`Resolve` 必须覆盖六条缓存接口」那句**不够**，
正确口径是：**所有出参序列化点**都要过，缓存只是其中一层的时序约束。

---

## 1. 写入侧：URL 从哪里进入系统

后端真正调用 `Uploader` 写对象并拿到 URL 的，只有 4 个文件（守门精确对账文件集合）：

| # | 位置 | 标识符 | 归属（将来 `Scope`） | 为什么是边界 |
| --- | --- | --- | --- | --- |
| W1 | `handler/upload.go:94` | `up.Save(fh)` | `ScopeTenant`（或平台超管 `cid=0` → `ScopePlatform`） | 上传主入口；`upload.go:105` 紧接着 `submitMediaCheck(db, cfg, c, u)` |
| W2 | `handler/assets.go:156` | `up.SaveBytes(rel, data, assets.ContentType(item.File))` | **固定 `ScopePlatform`** | 素材库采用，`rel = library/<id>.<ext>`；不能被 JWT `companyId` 带跑 |
| W3 | `handler/wechat.go:255` | `up.SaveBytes(key, b, "image/jpeg")` | **固定 `ScopePlatform`** | 小程序码，`wxacode/<staffID>.jpg`；`wechat.go:260` 把 `publicURL` 放进内存缓存 |
| W4 | `handler/media_check.go:460` | `up.SaveBytes(row.ObjectKey, data, contentType)` | **按 `row.CompanyID`** | 违规下架覆盖占位图；现在不带租户，多租户下会写错桶 |

另外两类不产生对象、但会把 URL 送进业务字段：

| # | 位置 | 标识符 | 说明 |
| --- | --- | --- | --- |
| W5 | `handler/storage.go:83` | `gin.H{"putUrl": putURL, "url": finalURL, "key": key}` | 直传预签名返回的 `finalURL`，端上拿到后随表单提交入库 |
| W6 | `handler/media_check.go:86` | `func submitMediaCheck(...)` → `:135-136` `URL: d.URL` / `ObjectKey: d.Key` | 送检时把绝对 URL 与反推的对象键各存一份 |

前端把 URL 交回业务表单的 3 个点：

| # | 位置 | 标识符 |
| --- | --- | --- |
| W7 | `frontend/src/api/uploadFile.ts:91` | `return p.data.url`（直传成功后的 finalURL） |
| W8 | `frontend/src/components/UploadField.vue:249` | `(res.data.urls \|\| [])[0]`（multipart 回退） |
| W9 | `frontend/src/components/AssetPicker.vue:239-258` | `emit('picked', resp.data.url)` / `urls.push(resp.data.url)`（素材采用） |

> **接入顺序（已订正，2026-11-13 实装）**：必须先让出参侧兼容三形态，再切写入侧收敛成 `NormalizeRef` 产出的裸键。
> 旧版「先写入侧再出参侧」顺序是**错的**——线上双轨（存量老图走本地盘 `/uploads/`、新上传走对象存储绝对 URL），
> 先写键会有一段窗口期，库里同时存在裸键与旧 URL，而出参侧还没兼容完 → 页面直接裂图。
> 正确顺序的依据：出参侧用 `ResolveRef` 兼容三形态（云端绝对 URL 原样、本地 `/uploads/` 原样、
> 将来裸键/`p/`/`t/` 前缀自动补回 `/uploads/`）对**现行数据零行为变更**，因此先接出参侧是安全的。
>
> **现状（2026-11-13）**：出参侧已在第五十三轮接好（见 §5.2）；写入侧在第五十四轮接入
> 带归属前缀的对象键（W1/W2/W3/W5，见 §5.3）——对象真正落到 `t/<cid>/...` 或 `p/...`
> 前缀下；**第五十九轮在 12 个业务表单写入点落库前统一归一（见 §5.5）**，库里也从
> 「驱动返回的 `/uploads/<key>`」收敛成裸键 `t/<cid>/x`，端上契约零改动
> （出参侧 `ResolveRef` 把裸键补回 `/uploads/`）。
> 仍未做的是云驱动下的验收（R1 的 `/uploads/`→桶 反代）与存量回填（P3）——
> 老对象（键不带前缀）**必须**原样保留，写入侧补前缀会让它们立刻 404。
> 出参侧口径集中在 `backend/internal/model/refs.go`（`ResolveResourceRef` + 六个模型的 `ResolveRefs()`），
> 经 `storage.ResolveRef(raw, "")` 走通；写入侧口径集中在 `storage.NormalizeOrKeep`
> 与 `handler/resourceref.go`（落库前无条件归一，无回滚开关）。

---

## 2. 库里哪些字段存的是资源引用

`backend/internal/model/models.go` 与 `model/media_check.go` 的**资源型 json 字段**
（守门精确对账这个集合，新增同类字段必红）：

| json 字段 | 模型 / 证据 | 备注 |
| --- | --- | --- |
| `avatar` | `models.go:17`（Employee）、`:341`（OpenApply） | 员工头像 / 申请表头像 |
| `logo` | `models.go:76` | 企业 LOGO |
| `videoUrl` | `models.go:138` | 主视频；五档来源之一 |
| `videoBackupUrl` | `models.go:144` | 备用 MP4 |
| `cover` | `models.go:155`（CompanyProfile）、`:197`（ProjectCase） | 封面 |
| `icon` | `models.go:183`（Category）、`:216`（BizService） | 图标 |
| `bgImage` | `models.go:267` | 首页背景 |
| `cardBgImage` | `models.go:937`（0095 HomeLayout）、`:969`（0096 StaffStyleOverride） | 名片卡背景图：内置 `/api/assets/file/cardbgs/...` 只读直连或上传后归一；出参过 `ResolveResourceRef`。员工覆盖表只存内置素材白名单里的引用，`/api/card` 根级 `cardStyle.cardBgImage` 由 `handler/staffstyle.go` 按员工归属企业的 origin 解析 |
| `shareCover` | `models.go:943`（0096） | 转发分享封面图：内置 `/api/assets/file/...` 只读直连或上传后归一；后台 GET / 公开 `/api/home-layout` 出参过 `ResolveResourceRef` |
| `url` | `media_check.go:27` | 送检时的绝对地址 |

**两个隐藏边界**（守门单独钉住，最容易漏）：

- `ProjectCase.Album`（`models.go:198`）是 `json:"-"`、列 `column:album;type:json`，
  **存的是 URL 数组字符串**，靠 `handler/content.go:767` 的 `projectToMap`
  与 `handler.go:291-297` 的 `json.Unmarshal` 展开成 `album` 数组出参。
  它不在 json 字段集合里，按「扫 json tag」找边界必然漏掉。
  模型方法解不开 JSON 字符串，所以**只能在两处展开点手工调 `model.ResolveResourceRefs`**
  （`content.go:776`、`handler.go:297`）——守门 `TestAlbumExpansionSitesResolved`
  钉住「展开点恰好 2 处，且这两处必须调 `model.ResolveResourceRefs`」：
  数量变了就报红，逼人重新确认「新增的展开点接了没有」，而不是等线上裂图。
- `MediaCheck.ObjectKey`（`media_check.go:31`，`json:"objectKey"`）是从 URL 反推的裸键；
  P0 之后 `mediachk.ObjectKey`（`mediachk.go:159`）那段反推逻辑应退休。

**同名但不是 URL、不要误接**的 8 个字段（守门白名单，逐条写明理由）：

| json 字段 | 为什么不算 |
| --- | --- |
| `videoFallbackUrl` | `bool` 开关（`models.go:139`），名字带 Url 但不是地址 |
| `bgMask` | `int` 蒙层浓度（`models.go:270`） |
| `bgGradientStrength` | `int` 首页顶部主色浓度（`models.go:271`），带 `bg` 前缀但与 `bgMask` 同类，是滑杆数值不是地址 |
| `bgId` | 内置背景 id（`models.go:446`），值是 `poster-*` / `c-*` 标识 |
| `files` | 存储用量累计文件数（`model/storage_usage.go:26`），`int64` |
| `logoSize` | 名片 LOGO 尺寸档（`models.go:495`，0053），值是 `small` / `medium` / `large`；带 `logo` 前缀但是档位不是地址 |
| `logoAlign` | 名片 LOGO 位置档（`models.go:496`，0053），值是 `left` / `center` / `right`；真正的地址是不带后缀的 `logo` |
| `coverNameAlign` | 封面图名称对齐档（`models.go`，0073），值是 `default` / `left` / `center` / `right`；带 `cover` 前缀但是档位枚举，不是封面地址 |
| `coverNameFont` | 封面图名称字体档（0073），值是 `default` / `serif` / `sans` / `yahei` / `kai` / `fangsong`（仿宋）；同理是档位不是地址 |
| `coverNameWeight` | 封面图名称字重档（0073），值是 `default` / `bold` / `normal`；档位枚举不是地址 |
| `coverNameStyle` | 封面图名称倾斜档（0073），值是 `default` / `italic` / `normal`；档位枚举不是地址 |
| `coverNameSize` | 封面图名称字号档（0073），值是 `large` / `medium` / `small`；档位枚举不是地址 |
| `publicBaseUrl` | **确实是 URL，但角色相反**：租户自有访问域名（`model/tenant_storage.go`，列 `public_base_url`）。它是 `ResolveRef(raw, origin)` 里那个 **origin 的候选值**——解析器的**输入**，不是输出。对它调 `ResolveRef` 只会得到荒谬结果（`https://img.c7.com` 会被当成「存量绝对 URL」原样返回，或更糟：被当相对路径拼上 `/uploads/`）。它的出参处理是**原样回显**给平台超管的配置界面。第六十八轮订正：此前「第一阶段恒为空、连回显都还没有」已不成立——现在它会回显 `publicBaseUrl`，并附 `publicBaseUrlActive=false` / `publicBaseUrlNote` 如实说明实况。**第六十九轮再订正**：出参侧按租户选 origin 已接入，`public_base_url` 经 `publicOriginState` 判定后成为 `model.Origin.Base`，确实作为 origin 进了 `storage.ResolveRefForTenant`；但它在配置接口里**仍是原样回显的输入**，不是资源字段的输出，白名单理由与「不许对它调 `ResolveRef`」的边界都不变 |
| `publicBaseUrl` | **确实是 URL，但角色相反**：租户自有访问域名（`model/tenant_storage.go`，列 `public_base_url`）。它是 `ResolveRef(raw, origin)` 里那个 **origin 的候选值**——解析器的**输入**，不是输出。对它调 `ResolveRef` 只会得到荒谬结果（`https://img.c7.com` 会被当成「存量绝对 URL」原样返回，或更糟：被当相对路径拼上 `/uploads/`）。它的出参处理是**原样回显**给平台超管的配置界面。第六十八轮订正：此前「第一阶段恒为空、连回显都还没有」已不成立——现在它会回显 `publicBaseUrl`，并附 `publicBaseUrlActive=false` / `publicBaseUrlNote` 如实说明实况。**第六十九轮再订正**：出参侧按租户选 origin 已接入，`public_base_url` 经 `publicOriginState` 判定后成为 `model.Origin.Base`，确实作为 origin 进了 `storage.ResolveRefForTenant`；但它在配置接口里**仍是原样回显的输入**，不是资源字段的输出，白名单理由与「不许对它调 `ResolveRef`」的边界都不变 |

| `baseUrl` | 存储档案的上传返回基址（`model/storage_profile.go`，0054）。与 `publicBaseUrl` 同属解析器的**输入**（上传实例构造用的平台统一入口），不是资源字段；不要对它调 `ResolveRef` |
| `storageProfileId` / `deliveryProfileId` | 绑定表外键整数（0054）；正则因 `profile` 中含 `file` 命中，实际是档案主键，不是文件地址 |
| `sourceProfileId` / `targetProfileId` | 迁移任务的外键整数（0054）；同上，是档案主键 |
| `previousStorageProfileId` / `previousDeliveryProfileId` | 绑定表的回滚游标外键整数（0057）；同上因 `profile` 含 `file` 命中，实际是档案主键。只记录「切换前的那一套」供一键回滚，不参与任何出参 URL 拼接 |

> `publicBaseUrl` 与 `baseUrl` 是这批里「长得像资源字段、语义却是解析器输入」的两条。
> 将来若真有人把它接进 `ResolveRefs`，症状不是裂图，而是**配置页显示的基址被悄悄改形**，
> 而且只在客户启用自有域名后才暴露——所以它进白名单时单独写了理由，不留「同类合并」的余地。

---

## 3. 出参侧：URL 从哪里离开系统

### 3.1 公开只读接口（`handler/handler.go`，守门精确对账 10 条出参路由；0122 新增 `/api/honors`）

> 守门的 `want` 集合是**这 10 条下发资源 URL 的路由**。0067 新增的第 11 条公开 GET
> `/api/home-layout/version`（展示配置版本探针）只回一个整数版本号、不携带任何资源 URL，
> 故刻意不进这张表；守门另用 `require.True(got["/api/home-layout/version"])` + 检查
> `no-store` / 不含 `bgImage` 单独钉住它（往探针里塞资源字段会立刻变红，逼着补 ResolveRef 与登记）。

| 路由 | 下发内容 | 60s 边缘缓存 |
| --- | --- | --- |
| `/api/card` | `employee` / `company` / `profile` 三个模型整体；0096 起根级 `cardStyle.cardBgImage`（员工覆盖，按员工归属企业 origin 解析，解析在 `cdnCache` 之前完成） | ✅ `:126` |
| `/api/company` | `"logo": ci.Logo` | ❌ |
| `/api/team` | 白名单 `"avatar": e.Avatar` | ❌ `:206` 刻意不设 |
| `/api/achievements` | `categories` / `featured` 模型数组（含 `icon` / `cover`） | ✅ `:240` |
| `/api/projects` | `data: ps` 模型数组 | ✅ `:258` |
| `/api/projects/:id` | 显式 `gin.H` 的 `cover` + `album` 数组 | ❌ |
| `/api/services` | `data: s` 模型数组 | ✅ `:308` |
| `/api/services/:id` | 内嵌 `model.BizService` + `timeMode` | ❌ |
| `/api/home-layout` | 根级 `bgImage` / `cardBgImage` / `shareCover` | ✅ `:361` |
| `/api/honors` | `data: hs` 模型数组（0122，含 `certificate`） | ✅ |

**时序约束**：带缓存的 6 条（0122 新增 `/api/honors`），解析必须在 `cdnCache(c)` **之前**完成；
错误分支仍不许带缓存头（`public_list_test.go` 已钉）。
**第六十九轮起响应不再是「统一入口 URL」**：按租户选 origin 后，同一条路由对不同企业
可能返回不同域名的绝对 URL。缓存键必须能区分租户——小程序对这批 GET 都会带
`?companyId=`，`/api/card` 按 `staffId` 定位（staff_id 全局唯一）。
若 CDN 配成忽略 query string 缓存，A 企业的客户域名响应会被发给 B 企业访客；
这是**绑定客户分发域名**之前必须确认的接入层项（设计稿 §3.8）。

> **接入状态（2026-11-13 实装 / 2026-11-14 第六十九轮升级）**：上表 10 条路由**已全部接入**
> `model/refs.go` 的出参侧解析（整模型路由调 `ResolveRefs(o)`、内联 `gin.H` 路由调
> `model.ResolveResourceRef(raw, o)`），对现行生产数据零行为变更。
> 第六十九轮把 `o` 从平台零值升级为按 `company_id` 取的 `model.Origin`：
> `/api/card` 用 `e.CompanyID`，其余 9 条用 `publicCompanyID(c, db)`；
> 判定单点在 `handler/publicorigin.go`（`profileOriginResolver` + `profileOriginDiag`
> 两个注入点，薄封装 `publicOriginFor(cid)` / `publicOriginDiagnosis(cid)`）。
> 第七十五轮删除开关后，没有绑定档案的企业 `o` 仍是平台零值，出参与第六十八轮一致。
> 接线守门见 `TestPublicOriginWiringGate`（按路由块逐个对账 + 至少 10 条读数兜底）。

### 3.2 其它出参出口

| # | 位置 | 标识符 | 接入情况 |
| --- | --- | --- | --- |
| R10 | `handler/wechat.go:238,271` | `gin.H{"url": url}` | 小程序码；私有桶走 `resolveWxacodeURL` 限时签名（第五十三轮已接） |
| R11 | `handler/content.go:72,111,129,230` | `"data": ci` / `"data": cp` | 后台企业信息 / 公司简介 GET + PUT，**第五十七轮已接**（GET 就地解析、PUT 对副本解析） |
| R12 | `handler/content.go:347,376` → `:775-776` | `"data": projectToMap(p)` | 后台案例详情 / 编辑，**第五十七轮已接**：`p.ResolveRefs()` + `album = model.ResolveResourceRefs(album)` |
| R13 | `handler/content.go:239,397`（列表）/ `:255,418`（POST 回显） | `"data": list` / `"data": resp` | 后台分类 / 服务，**第五十七轮已接**（`for i := range list { list[i].ResolveRefs() }`） |
| R14 | `handler/apply.go:109`（`/api/employee/me`）、`:842`（员工导出）、`handler/wechat_binding.go:66`（`employeeBindingRows`，后台员工列表 + `?staffIds=`） | `"data": e` / `"data": list` | 员工模型（含 `avatar`），**第五十七轮已接**（「我的」+ 导出），**第六十九轮后补**：列表这条出口漏接，新上传归一成裸键后后台头像裂图（上传成功却显示「加载失败」），已在 `employeeBindingRows` 内 `e.ResolveRefs(model.PlatformOrigin())` 收口 |
| R15 | `handler/settings.go:73` / `handler/wechat_admin.go:91` | `"data": items` / `rows` | **核查后判定无需接**（见下，仅指配置元数据接口；同文件新增的门户出参另见 R16） |
| R16 | `handler/settings.go` `/api/public/portal-companies` | `gin.H{"logo": ...}` | 平台门户白名单企业的 LOGO，**已接**：`model.ResolveResourceRef(ci.Logo, publicOriginFor(id))`，按企业归属选 origin，与 §3.1 `/api/company` 同口径。只读出参、不写库；`TestRefWiringGate` 的 sanctioned 集合已登记 `settings.go` |
| R17 | `handler/staffstyle.go:108`（`effectiveCardStyle`） | `/api/card` 根级 `cardStyle.cardBgImage` | 0096 员工端有限自助：员工覆盖的名片卡背景（仅内置 cardbg 素材白名单内的引用）按员工归属企业 origin 解析成可直取 URL，只读出参、不写库；`TestRefWiringGate` 的 sanctioned 集合已登记 `staffstyle.go` |

**第六十九轮：出参 origin 在 §3.1 与 §3.2 之间刻意不同**（不是漏点）：

- §3.1 的 10 条公开 GET，以及 R14 的 `/api/employee/me`（小程序「我的」页，端上消费），
  传 `publicOriginFor(db, cid)`；
- §3.2 里所有 `/api/admin/*` 后台出口（含员工导出、`projectToMap` 的 album 展开），
  一律传 `model.PlatformOrigin()`。管理端跑在平台域名下、`/uploads/` 同源可达；
  让后台预览依赖客户证书 / 回源规则只会多一条无谓的裂图路径。

`TestPublicOriginWiringGate` 分别钉住这两边。另：`/api/public/settings` **不下发任何
资源 URL**，因此不在本表内；第六十九轮起它在显式 `?companyId=` 时回传
`assetOrigin` / `assetOriginActive` / `assetOriginNote` 三个**诊断**字段，
供运维核对某家此刻的实况，不参与端上 URL 拼接（裸拉不回传，避免按缺省企业串号）。

**R15 为什么不需要接**（这属于判断，不是漏点，所以写清依据）：

- `settings.go:73` 的 `/api/admin/settings` 出的是 `setting.All()`，即 `setting/setting.go`
  的配置项元数据（`miniprogram_base_url` / `upload_base_url` / `upload_video_max_mb` 等）。
  这些是**基址与阈值**，不是某张图的引用；**该接口**不携带任何 logo/image/avatar 字段。
  注意同文件后来新增的 `/api/public/portal-companies`（R16）确实下发 `logo`——那是另一条
  路由，已单独接入解析并登记 sanctioned，不改变本行「配置元数据接口无需接」的判断。
- `wechat_admin.go:91` 出的是 `buildBindingRows` 产出的 `wechatBindingRow`
  （`Kind`/`ID`/`Name`/`CompanyID`/`CompanyName`/`WechatBound`/`WXOpenidMasked`/`CreatedAt`），
  `wechat_admin.go:191-228` 逐字段看过，**不含任何资源字段**。刻意不塞 `avatar` 也是隐私口径：
  这个接口是「按 openid 反查绑定关系」的运维入口，回传越多越像信息泄露面。

> **原方案已作废**：本清单初版建议「在统一序列化出口（model marshal hook 或 repository 层）
> 一次做掉，不要逐点改 handler」。实装时放弃了这个方案，理由有两条：
> 一是 `gin.H` 内联出参（`/api/company`、`/api/team`、`/api/projects/:id`、`/api/home-layout`、
> `projectToMap`）根本不经过模型序列化，marshal hook 覆盖不到，会留下一半接了一半没接的裂缝；
> 二是 marshal hook 意味着**任何**序列化都自动改写，包括将来可能出现的「原样回吐给写接口」
> 路径——那正是把 `/uploads/...` 写回库的入口。
> 逐点改的代价是「新增接口要记得接」，对策是把清单和守门当作验收关卡（§4），
> 并且用 `TestAlbumExpansionSitesResolved` 钉住「album 展开点必须调解析」，
> 让漏点变成红测试而不是线上裂图。

### 3.3 端上消费契约（改 URL 形态必须两端对账）

| # | 位置 | 契约 |
| --- | --- | --- |
| C1 | `miniprogram/utils/request.ts:31-35` | `assetUrl`：绝对地址原样返回，相对路径拼 `baseUrl()` |
| C2 | `frontend/src/utils/thumb.ts` | `thumbnailURL`：URL 末位扩展名前插 `_thumb` |
| C3 | `frontend/src/components/ImageThumb.vue` | 管理端缩略图组件 |

小程序里调用 `assetUrl(` 的文件共 **15 个**（含定义处与两个测试）；
第一百二十一轮新增的 `pages/admin/sec/sec.ts` 用它预览送检图，
`MediaCheck.URL` 是送检时的绝对地址、按 C1 原样返回，裸相对键才拼 `baseUrl()`，
与后台 `ContentSec.vue` 的缩略图口径一致。
守门精确对账这个集合：新增页面用到资源 URL 就要重新确认契约。
`ref_test.go` 的 `TestResolveRefPreservesThumbnailContract` 已验证
`ResolveRef` 输出仍是普通 URL 形态、`_thumb` 派生后仍落在同一租户前缀下。

---

## 4. 源码级守门守的是什么

`backend/internal/storage/ref_boundaries_test.go` 五组断言：

| 断言 | 防的是什么 |
| --- | --- |
| `TestP0bBoundaryTokensStillExist` | 清单里每个文件 + 标识符必须真实存在；代码挪走 / 改名后清单不许腐 |
| `TestP0bUploaderWriteSitesMatchBoundaryList` | `handler/*.go` 中含 `up.Save(` / `up.SaveBytes(` 的**文件集合**必须等于 W1–W4；新增写入点必红 |
| `TestP0bPublicGetRoutesMatchBoundaryList` | `handler.go` 的公开 GET 路由集合必须等于 §3.1 的 10 条；`cdnCache(c)` 必须恰好 6 处（TTL 已后台可配，不许写死 60）；新增公开接口必红 |
| `TestP0bResourceJSONFieldsMatchBoundaryList` | model 包里所有「名字含 url/image/logo/cover/avatar/icon/bg/file/album」的 json 字段集合必须等于 §2 的 8 个 + 4 个白名单；新增资源字段必红。另单独钉住 `album` / `object_key` 两个隐藏边界 |
| `TestP0bMiniProgramAssetUrlConsumersMatchBoundaryList` | 小程序里含 `assetUrl(` 的 `.ts` 文件集合必须等于 15 个；端上新增消费点必红 |

这些断言**不依赖运行时行为**，纯源码对账，因此和 P0a 的
`TestRefWiringGate`（在 `ref_p0a_guard_test.go`，原 `TestP0aRefIsNotWiredIntoProduction`）一样，在真正接线时会变红——
那是要求「按清单逐点接入、逐点把断言改成已接入」的信号，不是让人删断言。
实装轮已把该守门升级为三集合对账（见 §5.2），出参侧接入后由它兜底「写入侧 API 不出 storage 包」。

第五十七轮在同文件（`ref_p0a_guard_test.go`）新增 `TestAlbumExpansionSitesResolved`：
盯 `album` 的两处展开点数量与解析调用。它守的是**清单之外的漏点**——
`album` 不在 json 字段集合里，`TestP0bResourceJSONFieldsMatchBoundaryList` 看不见它，
只能靠「展开点必须带解析」这一层拦住。

---

## 5. 本轮边界

本清单横跨两轮，边界口径要分开记：

### 5.1 清单轮（初始，P0a 纯函数 + P0b 边界清单，零行为变更）

- 只新增清单文档 + 守门测试 + P0a 纯函数（`storage/ref.go`）；**生产代码路径零改动**；
- 没有写迁移、没有动 `deploy/baota/nginx-site.live.conf`、没有回填存量数据；
- 没有跑 `./server migrate`、没有碰线上二进制；
- 反向验证：分别注入「新增上传写入点」「新增公开路由」「新增资源 json 字段」，
  三组守门必红；还原后哈希零漂移、全绿（见决策记录补记）。

### 5.2 实装轮（2026-11-13 / 第五十三轮，只接出参侧）

**核心订正**：原清单「先写入侧再出参侧」顺序是错的——线上双轨（存量老图走本地盘 `/uploads/`、
新上传走对象存储绝对 URL），先写键会裂图。本轮先接出参侧、写入侧（W1–W9 / `NormalizeRef`）留到下一阶段。

本轮实际改动的生产代码路径：

- **新增 `backend/internal/model/refs.go`**（出参侧解析口径集中地，`storage` 反向依赖 `model` 合法，
  因 `storage` 不依赖 `model`）：
  - `ResolveResourceRef(raw)`：空值返回空、解析失败返回原值（不静默降级）、经 `storage.ResolveRef(raw, "")` 走通；
  - 六个模型的 `ResolveRefs()`：`Employee.Avatar` / `CompanyInfo.Logo` /
    `CompanyProfile.Cover,VideoURL,VideoBackupURL` / `AchievementCategory.Icon` /
    `ProjectCase.Cover` / `BizService.Icon`；字段集合严格对齐 §2。
- **`handler/handler.go` 接入 10 条公开 GET**：
  - 整模型序列化路由（`/api/card`、`/api/achievements`、`/api/projects`、`/api/services`、
    `/api/services/:id`）在 `cdnCache(c)` **之前**调 `ResolveRefs()`；
  - 内联 `gin.H` 路由（`/api/company`、`/api/team`、`/api/projects/:id`、`/api/home-layout`）
    直接调 `model.ResolveResourceRef(...)`（见 `handler.go:152,198,220,298,304,393`）。
- **`handler/storage.go` 的 `signHandler` 修正**：用 `storage.ObjectKeyFromURL` 复用 `legacyRel`
  （先判 `/uploads/` 再判基址），修复 `UploadBaseURL` 为空时把 `/uploads/x.jpg` 错截成
  `uploads/x.jpg` 的旧 bug（`ref_wiring_test.go` 已钉空 base 场景）。
- **守门升级**（`ref_p0a_guard_test.go` 的 `TestRefWiringGate`，原 `TestP0aRefIsNotWiredIntoProduction`）：
  三集合对账——写入侧 API（`NormalizeRef`/`ObjectKeyFor`/`ParseRef`/`IsNormalizedRef`）一律不得出 `storage` 包；
  `storage.ResolveRef` 只允许在 `model/refs.go`；`model.ResolveResourceRef`/`ResolveRefs()` 只允许在
  sanctioned 出参侧文件（`model/refs.go`、`model/refs_test.go`、`handler/handler.go`、`handler/storage.go`、
  `handler/ref_wiring_test.go` 各自）。新增 `ref_objectkey_test.go`、`ref_wiring_test.go`、`model/refs_test.go`。

**行为保证**：对现行生产数据**零行为变更**（云绝对 URL 原样、本地 `/uploads/` 原样、空值空串、
不安全引用返回原值）；哈希零漂移、全绿；反向验证注入 `storage.NormalizeRef` 真实调用 → 守门正确报红、
定位到 `handler/storage.go`，还原后复绿。

**仍未做**：写入侧（W1–W9 / `NormalizeRef` 收敛成裸键）、存量回填、迁移、碰线上二进制——下一阶段。

### 5.3 写入侧实装（2026-11-13 / 第五十四轮，本地驱动安全版）

**核心取舍**：本轮只让**对象真正落到带归属前缀的键**（`t/<cid>/...` / `p/...`），
而**库里仍写驱动返回的 URL**。本地驱动下该 URL 本就是相对路径 `/uploads/<key>`
（与第五十三轮前的 `/uploads/<name>` 同形态），所以端上契约、前端、出参侧**零改动**，
`ResolveRef` 对 `/uploads/...` 原样保留（no-op）。**严格裸键**（库里只写 `t/<cid>/x`）
+ nginx `/uploads/`→桶 反代（R1）留到云驱动阶段——那时才需要把 `<origin>/uploads/<key>`
反代到对象桶，否则会 404。

**实际改动（生产代码路径）**：

| 落点 | 改动 |
| --- | --- |
| **W1** `handler/upload.go` | `Uploader.Save` 接口由 `Save(fh)` 改为 `Save(fh, key)`（Local/MinIO/OSS 三实现同步）；上传循环先 `ObjectKeyFor(scope, cid, RandName(ext))` 生成带前缀键再 `up.Save(fh, objKey)`。平台超管（cid=0）落 `p/`，员工/租户落 `t/<cid>/` |
| **W2** `handler/assets.go` | 素材采用 rel 经 `ObjectKeyFor(ScopePlatform, 0, rel)` 落 `p/library/...` |
| **W3** `handler/wechat.go` | 小程序码 key 经 `ObjectKeyFor(ScopePlatform, 0, rel)` 落 `p/wxacode/...` |
| **W5** `handler/storage.go` | 预签名签的是带前缀键（`ObjectKeyFor(scope, cid, name)`），客户端直传落桶即落该前缀；返回的 `url`（finalURL）形态不变 |
| **W4/W6** `handler/media_check.go` | **无需改**：`submitMediaCheck` 经 `mediachk.Plan` 已把 URL 反推成裸键（`d.Key`），下架占位图直接复用 `row.ObjectKey`（已带前缀）。单桶阶段写同一键即可，P2 多桶时才需按 `row.CompanyID` 选实例 |
| **W7–W9** 前端 | **无需改**：后端返回的仍是驱动 URL（本地 `/uploads/<key>`），前端存/预览逻辑不变 |

**接口变更（`storage.Uploader`）**：`Save(fh *multipart.FileHeader, key string) (string, error)`。
`key` 由调用方经 `storage.ObjectKeyFor` 生成；`Save` 内部新增 `validateObjectKey` 防御
（拒绝空值 / `..` 路径穿越 / 绝对路径 / 反斜杠，防止 `filepath.Join(Dir, "../x")` 写出 Dir 之外）。

**守门升级**：`TestRefWiringGate` 的 sanctioned 集合新增 `upload.go` / `assets.go` / `wechat.go`，
并修正 `writeAPI` 分支漏了的 `&& !sanctioned[p]`（此前它无条件封禁写入侧 API，接线后必须放行
sanctioned 文件）。边界 token 更新 W1/W2 的标识符并新增 4 条 `storage.ObjectKeyFor(...)` 锚点。

**反向验证**：临时在非 sanctioned 文件（`handler/zzz_ref_probe_test.go`）调用 `storage.ObjectKeyFor`，
`TestRefWiringGate` 正确报红并定位到该行；删除探针后复绿。新增 `storage/save_key_test.go`
锁住「对象落在带前缀键下 + 非法键拒写」。

**门禁**：`gofmt` 干净、`go vet ./...` 通过、`go test ./...` 全包绿（含 handler 58s、storage 9s）。
`golangci-lint` 本沙箱无二进制（上一轮已 lint 绿，本轮只增 Go 源码，未重跑）。
前端零改动 → 未跑 vue-tsc / Vitest / eslint / vite build。

**仍未做**：严格裸键（库里只写 `t/<cid>/x`）、nginx R1（`/uploads/`→桶 反代）、
`NormalizeRef` 收敛、存量回填、迁移 0044、云驱动多桶切换——下一阶段。

### 5.4 后台出参收口（2026-11-13 / 第五十七轮，对现行数据零行为变更）

第五十三轮只接了**公开**那 9 条 + `signHandler`，R11–R15 这五组后台出口一直挂着「未接」。
本轮补齐，理由不是「清单要求」，而是一个具体的失效场景：

> **后台裂图比公开页裂图难被发现。** 公开页坏了立刻有人报；后台是运营一个人看到编辑页
> 预览破图，第一反应通常是「前端 bug」，而此时公开页正常，排查方向直接被带偏。

写入侧还没收敛成裸键，所以这一步对现行数据是 no-op（库里是 `/uploads/...` 或云绝对 URL，
`ResolveRef` 原样返回）。它接的是**将来**：写入侧一旦收敛成 `t/<cid>/x`，
后台与公开页同时认，不会出现「一半好一半坏」。

**实际改动**：

| 落点 | 改动 |
| --- | --- |
| `model/refs.go` | 新增 `ResolveResourceRefs([]string) []string`（nil/空原样返回，避免 `null`→`[]` 的契约变化）；重写注释，把覆盖范围明确为「所有出参」并写入落地纪律 |
| `handler/content.go` | GET company-info / company-profile 就地 `ResolveRefs()`；PUT 两者用 `resp := x; resp.ResolveRefs()`；categories/services 的 GET 走 `for i := range list`、POST 回显用副本；`projectToMap` 加 `p.ResolveRefs()` + `album = model.ResolveResourceRefs(album)` |
| `handler/apply.go` | `/api/employee/me`（`:109`）与员工导出（`:842`）各加 `e.ResolveRefs()` |
| `handler/handler.go` | `album` 的 for 循环改为 `model.ResolveResourceRefs(album)`（与 `content.go` 同一实现，两份口径合成一处） |
| `ref_p0a_guard_test.go` | sanctioned 新增 `content.go` / `apply.go`；新增 `TestAlbumExpansionSitesResolved` |

**落地纪律（本轮最重要的结论，已写进 `model/refs.go` 注释）**：
**只解析「本次请求不会再写库」的值。**

- GET：查询结果是局部变量，就地解析；
- PUT/POST：先落库，再对**副本**解析后出参（`resp := x; resp.ResolveRefs()`）。

反过来（先解析再 Save）会把 `/uploads/t/5/x.jpg` 写回库，形态从裸键退回历史形态，
**而且没有任何报错**——`upload_base_url` 改动影响存量的老问题就是这么复发的。
这条靠测试钉住：`TestAdminExitsResolveBareKeys` / `TestEmployeeMeResolvesAvatar`
在断言出参的同时，直接回查 DB 断言仍是裸键。

**新增测试**（`handler/refs_exit_test.go`，三条）：

| 测试 | 钉住什么 |
| --- | --- |
| `TestAdminExitsResolveBareKeys` | 后台 company-info 出参把 `t/1/logo.png` 补成 `/uploads/t/1/logo.png`；且 DB 未被污染 |
| `TestAdminProjectExitResolvesCoverAndAlbum` | cover 走模型方法、album 走展开点手工解析；三元素分别验证「裸键补前缀 / 存量绝对 URL 原样 / 空保持空」 |
| `TestEmployeeMeResolvesAvatar` | `/api/employee/me` 的 avatar；DB 未被污染 |

**反向验证（逐点，必须做）**：三处解析分别注掉，三条测试各自报红且报在**自己那一行**——
`refs_exit_test.go:33`（logo）、`:64`（cover）、`:86`（avatar）；
再单独只注掉 album 那一行，报在 `:67`（`t/1/a1.jpg` vs `/uploads/t/1/a1.jpg`）。
四处还原后哈希零漂移、三测复绿。

**门禁**：`gofmt -l` 本轮改动文件干净（仓内另有 5 个既有文件因结构体字段对齐而长期在列，
非本轮引入，要统一应单独一轮做格式化基线）、`go vet ./...` 通过、
`go test ./...` 全包绿（handler 50s、storage 6s）。前端零改动 → 未跑 vue-tsc / Vitest / eslint / build。

**仍未做**：严格裸键、`NormalizeRef` 收敛（写入侧）、存量回填、迁移 0044、
生成器接真实配置表（当时的 `tenant_storage_configs` → snippet；第七十五轮已改为读存储档案）。

### 5.5 写入侧收敛（2026-11-13 / 第五十九轮，落库形态从三种混存收敛到裸键）

§1 的 W1–W9 表容易让人以为「把上传接口改掉就收敛了」。**不是。** 真正把 URL 送进业务字段的
是 **12 个业务表单写入点**——它们收的是前端回填上来的字符串，与哪个驱动、哪次上传无关。
本轮在这 12 处落库前统一过 `storage.NormalizeOrKeep`：

| # | 落点 | `field` 标签 | 备注 |
| --- | --- | --- | --- |
| 1 | `content.go:91` PUT company-info | `company-info.logo` | 失败回「LOGO 地址不合法，请重新上传」 |
| 2 | `content.go:178` PUT company-profile | `videoUrl` / `videoBackupUrl` / `cover` | **按 `videoSource` 分档就错了**：`url` 档本就是外链，归一函数原样保留；分档反而会让「换档后旧值留在库里」 |
| 3 | `content.go:282` POST categories | `category.icon` | |
| 4 | `content.go:310` PUT categories | `category.icon` | 顺带把 `targetCompanyID(c)` 提成局部 `cid`，避免一处取一处算 |
| 5 | `content.go:460` POST services | `service.icon` | |
| 6 | `content.go:489` PUT services | `service.icon` | |
| 7 | `content.go:584` PUT home-layout | `home-layout.bgImage` | `*string`，nil 表示「本次不提交」，必须在解引用前判 |
| 7b | `content.go` PUT home-layout（0095） | `home-layout.cardBgImage` | 内置素材 `/api/assets/file/...` 只读直连不归一；空串清空；其余走归一 |
| 8 | `content.go:830` `bindProject` | `project.cover` | 函数签名加 `cfg`，POST/PUT 两个调用点都传 `cid` |
| 9 | `content.go:835` `bindProject` | `project.album` | 唯一的数组落点（`json:"-"` 的 JSON 字符串列） |
| 10 | `apply.go:78` POST `/api/apply/open` | `open-apply.avatar` | |
| 11 | `apply.go:160` PUT `/api/employee/me` | `card-modify.avatar` | 必须在 `json.Marshal(patch)` **之前**归一，否则归一的是一份拷贝 |
| 12 | `apply.go:374` 开通审批 | `employee.avatar` | 归一失败**置空** + WARN，不整单拒绝 |
| 13 | `apply.go:513` 名片修改审批 | `card-modify.avatar` | 归一失败**跳过该字段**（不写 `updates["avatar"]`）+ WARN |
| 14 | `apply.go:637` POST `/api/admin/employees` | `employee.avatar` | |
| 15 | `apply.go:690` PUT `/api/admin/employees/:id` | `employee.avatar` | 必填校验之后归一 |

> 上表 15 行对应 12 个业务语义点（第 2 行是 3 个字段的循环），与守门
> `TestResourceRefWriteSiteCounts` 的 `content.go {single:8, multi:1} / apply.go {single:6}` 精确对账。
> 数量变了就报红，逼人重新确认「新增的写入点接了没有」。

**第 12/13 行为什么不是「失败就报错」**：`model.ResolveResourceRef` 解析失败时**返回原值**
（不是空串，与直觉相反）。也就是说写进去什么脏值，出参就原样吐什么，`javascript:` 会进 `<img src>`。
所以这两处宁可置空 / 跳过也不能保留原值。普通表单则直接报错——用户就在页面上，可以改。

**四条分界**（详细论证见 `docs/tenant-storage-design.md` §3.1 的第五十九轮块）：

| 输入 | 处置 | 标记 |
| --- | --- | --- |
| 已带 `p/` / `t/<cid>/` 前缀 | 归一 + 校验归属 | `normalized` |
| `/uploads/...`、基址开头、签名 URL，且剥完**仍带前缀** | 归一 | `normalized` |
| 剥完**不带前缀**（第五十四轮前的老对象） | **原样保留**，P3 才搬 | `legacy-path` |
| 合法 `http(s)` 外域 URL | **原样保留** | `foreign-url` |
| 同源、路径不在基址下、且是 **`http://` 明文** | **原样保留**（历史第三方直链） | `foreign-url` |
| 同源却推不出键（`https`）/ `javascript:` / `data:` / 穿越 | 报错 | — |

> **2026-11-19 补的 http 例外**：线上客户的兜底直链是 `http://qiniu.../video-langhui.mp4`，
> 平台基址是 `https://qiniu.../aitel`（七牛 S3 的对象名带空间目录前缀）——host 相同、
> 路径不同、协议是 http。`42d08ee` 只放过「同 host + 同路径 + 仅协议不同」，这一种仍撞
> 同源守门，客户什么都没改、点保存就报「视频地址不合法」。http 明文不可能是本平台对象
> （平台公开基址一律 https），故按外链原样保留；`https` 的同源异常继续报错，语义不变。

**两个会让功能整体不可用的陷阱**（都写成了红测试）：

1. **老对象绝不能补前缀**。`/uploads/x.jpg` 剥完是 `x.jpg`，对象真的就在 `/uploads/x.jpg`。
   补成 `t/5/x.jpg` 不报错，但出参变成 `/uploads/t/5/x.jpg` —— 一个不存在的对象，端上立刻裂图。
2. **本地驱动返回的 `/uploads/t/5/x.jpg` 剥完就是完整键**。再走一次 `ObjectKeyFor` 会撞
   「双重加前缀」报错，那会让本地存储下**所有**表单保存全部失败。

**无回滚开关**：`STORAGE_REF_STRICT` 已删除（第九十二轮，线上无存量、不存在需要退回
第五十八轮行为的部署）。落库前归一无条件生效，旧 env 即使还在配置文件里也不再被读取。

**新增测试**（`handler/resourceref_test.go` 9 条 + `storage/ref_keep_test.go` 8 条）：

| 测试 | 钉住什么 |
| --- | --- |
| `TestResourceRefWriteNormalizesLocalPath` | PUT `/uploads/t/1/logo.png` → DB `t/1/logo.png` → GET 出参还原 |
| `TestResourceRefAlbumNormalized` | 三元素分别：租户键归一 / 外链原样 / 空保持空 |
| `TestResourceRefKeepsForeignURL` | `videoSource=url` 存外链原样；`upload` 档 `/uploads/t/1/v.mp4` 收敛 |
| `TestResourceRefRejectsForeignTenantKey` | `/uploads/t/9/stolen.png` → `code:1`，**整条请求放弃**（全名也不改） |
| `TestResourceRefRejectsUnsafeValue` | `javascript:alert(1)` → `code:1`，**连行都不建** |
| `TestResourceRefStrictOffRollsBack` | 开关关掉后库里退回 `/uploads/t/1/logo.png`，出参照样正确 |
| `TestResourceRefUploadThenSave` | 真实 multipart 上传 → 保存 → 库里带 `p/`/`t/` 前缀且不含 `/uploads/` → 出参与上传返回值一致 |

**反向验证六处**（每处只断开一个点，各自红在自己那一行）：

| 反向动作 | 报红的测试 |
| --- | --- |
| helper 直接返回原值（不归一） | `TestResourceRefWriteNormalizesLocalPath`（`库里必须是带归属前缀的裸键`） |
| env 开关写死成回滚 | 同上一条 |
| `checkedScope` 无脑放行 | `TestNormalizeOrKeepRejectsScopeMismatch` + `TestResourceRefRejectsForeignTenantKey`（报出 `logo:/uploads/t/9/stolen.png` 已写库） |
| 给历史对象硬加前缀 | `TestNormalizeOrKeepKeepsLegacyObjects` |
| 删掉 `content.go` 一个调用点 | `TestResourceRefWriteSiteCounts`（调用点数变了） |
| 从 `sanctioned` 移除 `resourceref.go` | `TestRefWiringGate`（报 `resourceref.go:72` 越界） |

**MySQL parity 的边界（写清楚，别当成证明）**：`TestAPIFlowMySQL` 16 个 flow 全绿，
但流里发的值是 `logo: "l.png"`、`bgImage: /uploads/library/...`、`avatar: http://x/a.png`
——按上面的分界分别落进「legacy-path」和「foreign-url」，**被原样保留**。
所以 MySQL parity 证明的是**无回归**，不是「归一生效」。归一的落库形态由 SQLite 侧的
端到端查库用例保证（`TestResourceRefWriteNormalizesLocalPath` 等真的 `db.First` 断言）。
这样分工是有意的：归一发生在任何 SQL 之前，列是 `VARCHAR` / `JSON`，不构成驱动相关差异；
在 MySQL 侧重复同一条断言只是把同一段逻辑再跑一遍，收益接近零而成本是多一套 MySQL 引导。

**仍未做**：严格裸键的云驱动验收（需 R1 的 `/uploads/`→桶 反代）、存量回填 P3、
`UploaderResolver` 按租户选桶（P2）、配置写接口与后台界面（P1 后半段）。

### 5.9 本地镜像回拉的归属校验（2026-11-21 / 第七十八轮）

本地镜像（`internal/mirror`）要按对象键里的归属前缀判断「这个键是不是这个租户的」，
因此 `TestRefWiringGate` 的 sanctioned 集合新增三个文件：

| 文件 | 为什么必须放行 | 它不做什么 |
| --- | --- | --- |
| `mirror/mirror.go` | 调 `storage.ParseRef` 校验归属（`checkOwner`），并调 `DeleteObject` 清理副本 | **不生成新键**，只校验与删除已有键 |
| `mirror/mirror_test.go` | 单测要构造真实键 | — |
| `handler/mirror_hook_test.go` | 端到端用例要构造真实键 | — |

**为什么必须校验**：键来自客户端（直传确认端点上报）。不校验的话，用 A 的凭据可以把
B 桶里的对象回拉到 A 的备份目录——两边都不报错，A 的备份盘里多出别人的素材。

**口径与谁一致**：`thumbEnsureHandler`、`signHandler`、`uploadCompanyID` 三处同一口径
（`ref.Scope` + `ref.CompanyID`）。不一致会出现「签名允许、镜像拒绝」这类自相矛盾的封锁，
管理员看到的是「上传成功但备份一直没有」，查不出原因。

**反向验证**：把 `checkOwner` 里的 `if ref.Scope != want || ref.CompanyID != cid` 改成 `if false`，
`TestCopyRejectsForeignTenantKey` 必红；还原后复绿。
