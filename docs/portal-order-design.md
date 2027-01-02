# 路径 B 设计：企业门户页板块顺序可配

> 状态：设计稿（待评审开工） · 基线：2027-01-02 · 对应代码：提交 `aa2c35b4` / 体验版 1.0.156
>
> 解决的问题：门户页中间内容板块顺序目前写死在 `company-card.wxml`（`cc-profile → cc-honors → cc-showcase → cc-staff`），客户提出「案例放证书前」「员工墙靠前」时无解。本设计只让**这一层顺序可配**，不新增第二套布局骨架、不做拖拽画布。

## 1. 目标与边界

**目标**：让企业按自己的业务重心决定门户页中间板块的先后顺序，同时保持身份识别与留资转化锚点稳定。

**参与排序的 4 个板块**（与现有显隐开关一一对应）：

| key | 板块 | 现有显隐开关 |
|---|---|---|
| `intro` | 企业视频与简介 | `portalFace.showIntro` |
| `honors` | 资质荣誉 | `portalFace.showHonors` |
| `showcase` | 精选案例与服务 | `portalFace.showShowcase` |
| `staff` | 员工名片墙 | `showTeamWall` |

**固定不参与排序的 3 块**：
1. `cc-face-banner`（门户页头图，若有）与 `cc-hero`（LOGO + 企业全称 + 一句话介绍 + 联系电话/地址）——始终在首屏，是访客识别企业的锚点；
2. `cc-lead-entry`（底部留资卡片）——始终在页尾，与员工名片页同构，用户已明确要求单行默认样式；
3. 各板块内部的子结构（如 `cc-showcase` 内精选项目与业务服务的先后）不在本期范围内。

**隐藏板块行为**：显隐只控制是否渲染，不改写顺序数组。隐藏后不占位，重新打开时回到原定位置，避免「关一下再开顺序就乱了」。

**缺省零突变**：没有 `portal_order` 值或值为空串时，4 块顺序与当前完全一致，存量企业、行业包企业、平台版所有企业升级前后逐字一致。

## 2. 数据模型与接口契约

### 2.1 数据库（新增迁移 `0126_portal_order.sql`）

沿用 `0125_portal_face.sql` 写法：

```sql
ALTER TABLE home_layouts
  ADD COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→showcase→staff）';
```

同时更新 `backend/migrations/0001_init.sql` 干净基线（若该基线维护全部列），并跑 `gen_migrations_clean_schema.py --check`。

`HomeLayout` 模型加一行：

```go
PortalOrder string `gorm:"column:portal_order;size:128;default:''" json:"portalOrder"`
```

列按 `company_id` 唯一行隔离，与 `portal_hero` 等门面字段同表同粒度，不新开表。

### 2.2 缺省与白名单校验（新增 `model/portal_order.go`）

```go
const (
  DefaultPortalBlockIntro    = "intro"
  DefaultPortalBlockHonors   = "honors"
  DefaultPortalBlockShowcase = "showcase"
  DefaultPortalBlockStaff    = "staff"
)

var DefaultPortalBlocks = []string{
  DefaultPortalBlockIntro, DefaultPortalBlockHonors,
  DefaultPortalBlockShowcase, DefaultPortalBlockStaff,
}

// NormalizePortalOrder 校验门户页板块顺序：
// 空串 = 恢复默认；否则必须恰好是四个合法 key 各出现一次的全排列。
// 非法输入返回 error，调用方整单拒绝，绝不静默回落。
func NormalizePortalOrder(raw string) (string, error)
```

校验规则（写入侧）：
- `""` 或纯空白 → 返回 `""`（恢复默认）；
- JSON 解析失败 → 拒绝；
- 长度 ≠ 4、含重复 key、含未知 key → 拒绝，返回 `code=1, msg="门户页板块顺序不合法，请重新选择"`；
- 合法排列 → 规范化为紧凑 JSON 字符串（如 `["showcase","honors","intro","staff"]`）落库；恰好等于默认顺序时也可存默认串，读侧等价。

读侧 `model.DefaultPortalFace()` 增加 `"blocks": append([]string(nil), DefaultPortalBlocks...)`，保证无布局行时公开接口也有明确顺序。

### 2.3 `PUT /api/admin/home-layout`（指针语义，零副作用）

在 `backend/internal/handler/content.go` 的匿名 `req` 结构中新增：

```go
PortalOrder *[]string `json:"portalOrder"`
```

- `nil` = 本次不提交，**绝不写 `portal_order` 列**（与其它页签保存互不冲掉）；
- `[]`（空数组）或 `[""]` = 显式恢复默认（存 `""`）；
- 4 项合法排列 = 归一化后落库；非法整单拒绝，不写任何其它字段。

在「新建行」与「更新行」两处分支同步落 `portal_order`，并在日志的 `portalFaceTouched` 中加入 `req.PortalOrder != nil`，与 0125 门面七项保持同一审计口径。

### 2.4 读侧下发

- `GET /api/admin/home-layout`：在 `portalHero / portalShow*` 同一响应段下发 `portalOrder`（`[]string`，无行时返回默认四键）。
- `GET /api/team` → `portalFace`：在 `handler.go` 的 `portalFace = gin.H{...}` 与 `model.DefaultPortalFace()` 两处增加 `"blocks"`（有序 `[]string`）。**不复用 `portalFace` 之外的顶层 `order` 字段**，避免与员工名片页 `order` 混淆。
- `docs/openapi.yaml`：同步两处 schema（公开 `portalFace.blocks`、后台 `portalOrder`），保持 `check_openapi.py` 全绿。

## 3. 后台交互设计

**入口**：「小程序设置 → 企业门户页」→「企业门户页形象」内新增「板块顺序」分组，紧接「展示内容」之后（管理员先决定显示哪些，再决定怎么排）。由 `PortalFaceConfig.vue` 的 `load / save / dirty / canSave` 统一托管，仍只提交本组件持有的维度（原七项 + `portalOrder` 一项 = 八项），不冲掉「访客留资」「内容与展示」「外观风格」的配置。

**控件**：
1. **三套预设**（单选卡片，一点即填入顺序）：
   - `默认顺序`：企业视频与简介 → 资质荣誉 → 精选案例与服务 → 员工名片墙
   - `案例优先`：精选案例与服务 → 资质荣誉 → 企业视频与简介 → 员工名片墙
   - `团队优先`：员工名片墙 → 精选案例与服务 → 资质荣誉 → 企业视频与简介
2. **自定义微调**：四行有序列表，每行一个「上移 / 下移」按钮；手动调整后预设自动切到「自定义」；提供「恢复默认」按钮（提交空数组）。
3. **实时首屏示意**：`PortalFaceConfig.vue` 的 `.face-preview` 从静态四项标签改为**按当前顺序渲染四个板块标签**，与真机同序；已隐藏的板块在示意中灰度显示「已隐藏」但不占位顺序位置。这是硬要求——上一轮「加头图丢全称」的教训就是后台预览与真机口径不一致。

**面向用户的说明（不出现字段名、内部编号）**：
> 决定企业门户页上「企业视频与简介」「资质荣誉」「精选案例与服务」「员工名片墙」这四块的上下顺序；企业身份信息始终在首屏，底部留资卡片始终在页尾，不参与排序。隐藏的板块不占位，重新显示时回到原来的位置。

**提交 payload 精确边界**：`{ portalHero, portalHeroMask, portalHeadline, portalShowContact, portalShowIntro, portalShowHonors, portalShowShowcase, portalOrder }`，多一个新键即视为越界，由单测守门。

## 4. 小程序渲染方案

### 4.1 数据映射（`company-card.ts`）

在 `portalFace` 中与 `hero / headline / show*` 一并映射：

```ts
const blocks = normalizePortalBlocks(pf.blocks) // 白名单过滤 + 去重 + 补齐缺省四键
const portalFace = {
  ...
  blocks,
}
```

`normalizePortalBlocks` 放在 `miniprogram/utils/portalBlocks.ts` 供端上与单测复用：输入任意数组/非法值都返回合法四键排列（缺省 `intro, honors, showcase, staff`），保证端上永不因脏数据崩溃或漏板块。

### 4.2 WXML 按序调用（不用 flex `order`）

**不采用 CSS `order`**：`cc-page` 是普通文档流，改成 flex column 会影响外边距、滚动与部分渲染引擎兼容，风险高于收益。

**采用 WXML `<template>` 拆分 + 按序调用**：
1. 把当前 `company-card.wxml` 的 `cc-profile`、`cc-honors`、`cc-showcase`、`cc-staff` 四段分别抽成同文件内四个 `<template name="cc-block-intro">` 等模板，各自保留原有 `wx:if` 显隐条件与全部内部事件绑定；
2. 主模板在 `cc-hero` 之后、`cc-lead-entry` 之前插入一段有序循环：

```xml
<block wx:for="{{portalFace.blocks}}" wx:key="*this">
  <template is="cc-block-{{item}}" data="{{...}}"/>
</block>
```

3. 每个 `<template>` 的 `data` 显式传入其依赖的页面数据（如 `company / introText / showVideo / video / honors / featured / services / staff / total` 等），避免模板作用域漏变量。

**为什么这样改**：
- 顺序完全由 `portalFace.blocks` 数据驱动，四块内容只维护一份，不会出现「四个顺序 × 四份模板」的组合爆炸；
- 身份卡与底部留资卡片仍在主模板固定位置，天然不参与排序；
- `<template is="{{动态名}}">` 是微信小程序原生能力，不依赖渲染引擎差异。

**风险与对策**：模板 `data` 传参较多，容易漏字段；实施时逐块对照现有 `wx:if` 与 `bindtap` 清单，并在 `company_card.spec.ts` 增加「四块模板均存在且主模板按 `portalFace.blocks` 循环调用」的源码守门 + 真机逐块点击验证。

### 4.3 样式

四块原有 `.cc-profile / .cc-honors / .cc-showcase / .cc-staff` 类名与样式全部保留，仅把容器迁进 template；`company-card.wxss` 不新增布局样式，避免改变卡片间距与圆角语汇。

## 5. 守门与验收矩阵

| 层 | 新增/调整守门 | 关键判据 |
|---|---|---|
| 迁移 | `gen_migrations_clean_schema.py --check` | 0126 与干净基线一致 |
| 模型 | `portal_order_test.go` | 默认四键、合法全排列、空串回落、非法（重复/缺项/未知/坏 JSON）拒绝 |
| 后台接口 | `portal_face_test.go` 扩展或新增 `portal_order_test.go` | 缺省零突变；局部保存（只提交 `portalHero` / `styleId`）不冲掉 `portalOrder`；非法整单拒绝；跨企业隔离；公开 `/api/team.portalFace.blocks` 与后台一致 |
| 契约 | `check_openapi.py` | 后台 `portalOrder` 与公开 `portalFace.blocks` 全部入约 |
| 后台前端 | `PortalFaceConfig.spec.ts`、`MpSettings.spec.ts` | 三预设 + 上下移 + 恢复默认；dirty 与精确八项 payload；预览标签顺序与 `portalFace.blocks` 同序；不提交访客留资/外观/内容页字段 |
| 小程序 | `company_card.spec.ts` | 四块模板存在、主模板按 `portalFace.blocks` 循环、身份卡与留资卡片固定在循环外；`normalizePortalBlocks` 白名单与缺省守门 |
| 真机 | `docs/real-device-acceptance.md` 新增 `T80`（T22 已被「公司简介展示」占用） | 三预设 + 一次自定义顺序真机冷启动核对板块上下顺序；隐藏任意一块后其余块不占位且顺序不变；身份卡始终首屏、留资卡片始终页尾；点各块内链接与证书大图正常；切租户不串 |

## 6. 实施顺序与发版清单

1. **后端**：迁移 `0126` + `model/portal_order.go` + `HomeLayout` 字段 + `content.go` 读写/校验/审计 + `handler.go` 公开下发 + `openapi.yaml` + 后端单测；跑 `go vet ./...`、`go build ./...`、`TZ=UTC go test ./...`、`check_openapi.py`。
2. **后台前端**：`api/content.ts` 类型 + `PortalFaceConfig.vue` 顺序控件与同序预览 + `PortalFaceConfig.spec.ts`、`MpSettings.spec.ts`；跑全量 Vitest、`eslint`、`vue-tsc`、`vite build --emptyOutDir=false`、`check_audit_labels.mjs`。
3. **小程序**：`utils/portalBlocks.ts` + `company-card.ts` 映射 + `company-card.wxml` 模板拆分与按序调用 + `company_card.spec.ts`；跑 `build_mp_package.py --check/--all`。
4. **三端同发**：后端部署 → 后台前端按正式站点参数发 `wecard`（`DEPLOY_PATH=/www/wwwroot/wecard.ziyuanxingqiu.cn/frontend`、`DEPLOY_URL=https://wecard.ziyuanxingqiu.cn`）→ `stamp_mp_version.sh` → `build_mp_package.py --all` → `PROFILES=platform,langhui sync_mp_packages.sh` → `upload_mp_release.sh --version <新版本> --cid 101,0` → 点「刷新缓存」→ 真机 `T80` 与建议一清单 B4 巡检 → 文档入 `commercial-readiness.md`。

## 7. 明确不做

- 不让头图、身份卡、底部留资卡片参与排序；
- 不做自由拖拽画布与按行业复制多套骨架；
- 本期不改行业包 JSON（行业包可后续单独决定是否给 `portalOrder` 初始建议，属另一个决策）；
- 不动员工名片页 `order` 与 `layoutVariants`，两页顺序维度各自独立。
