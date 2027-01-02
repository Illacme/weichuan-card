# 路径 B 设计：企业门户页板块顺序可配

> 状态：已落地（含 0127 五单元纠正、0128 联系方式 / 标题粒度补齐与 0130 业绩分类双方案终态） · 基线：2027-01-02 · 对应迁移：`0126_portal_order.sql` + `0127_portal_showcase_split.sql` + `0128_portal_contact_and_titles.sql` + `0130_portal_category_nav.sql`
>
> 解决的问题：门户页中间内容板块顺序原先写死在 `company-card.wxml`，客户提出「案例放证书前」「员工墙靠前」「业务服务放在精选案例前」时无解。本设计只让**这一层顺序可配**，不新增第二套布局骨架、不做拖拽画布。
>
> **0127 纠正记录**：0126 初版按四键 `intro / honors / showcase / staff` 落地，沿用旧 `cc-showcase` 容器与 `portal_show_showcase` 单开关，导致「精选项目」与「业务服务」两张独立白卡被迫混在一起排序、一起显隐。0127 将其拆成 `projects / services` 两个独立排序单元与两颗独立开关，兼容列 `portal_show_showcase` 保留并等于两者相与，0126 四键旧顺序在读侧原位展开，已配过顺序的存量企业不丢顺序。
>
> **0128 粒度补齐记录**：用户指出「联系电话与企业地址也应该分别控制是否显示」，并要求对齐员工页「内容与展示」的灵活性。0128 把身份卡里的电话 / 地址拆成 `portal_show_tel / portal_show_address` 两颗独立开关（兼容列 `portal_show_contact = 两者相与`），并给 `honors / projects / services / staff` 四块各补一组「标题显示开关 + 自定义名称（≤32 字）」；隐藏标题只收标题、内容照常显示，留空回落默认名（资质荣誉 / 精选案例 / 业务服务 / 员工名片墙）。同时把后台预览从标签条升级为与真机同源的 375px 手机画布预览引擎 `portalLivePreview.ts`，消除「预览一套、真机另一套」。
>
> **0130 业绩分类双方案记录**：用户问「门户页只有精选案例没有业绩分类列表吗」，确认门户页首页原先只取 `/api/achievements.featured` 前 3 条、丢弃 `categories`，分类浏览收在二级列表页。经确认双方案一起落地：方案 1 `portal_show_project_categories`（精选案例白卡内分类胶囊，按分类就地切换前 3 条），方案 2 `portal_show_categories`（新增第 6 个可排序单元 `categories` 独立业绩分类导航 + 标题配置）。两项均**默认关闭**，五键旧顺序读侧末尾补 `categories`，存量企业可见顺序与内容逐字零突变。

## 1. 目标与边界

**目标**：让企业按自己的业务重心决定门户页中间板块的先后顺序，同时保持身份识别与留资转化锚点稳定。

**参与排序的 6 个单元**（与可见内容一一对应；`categories` 默认关闭）：

| key | 板块 | 显隐开关 | 呈现 |
|---|---|---|---|
| `intro` | 企业视频与简介 | `portalFace.showIntro` | 独立白卡区（视频 + 简介） |
| `honors` | 资质荣誉 | `portalFace.showHonors` | 独立证书墙 |
| `projects` | 精选案例 | `portalFace.showProjects` | 独立白卡 |
| `services` | 业务服务 | `portalFace.showServices` | 独立白卡 |
| `staff` | 员工名片墙 | `showTeamWall` | 独立员工墙 |
| `categories` | 业绩分类导航 | `portalFace.showCategories`（默认 false） | 独立分类白卡，点分类进二级列表 |

**固定不参与排序的 3 块**：
1. `cc-face-banner`（门户页头图，若有）与 `cc-hero`（LOGO + 企业全称 + 一句话介绍 + 联系电话/地址）——始终在首屏，是访客识别企业的锚点；
2. `cc-lead-entry`（底部留资卡片）——始终在页尾，与员工名片页同构，用户已明确要求单行默认样式；
3. 各单元内部的子结构不在本期范围内。

**隐藏板块行为**：显隐只控制是否渲染，不改写顺序数组。隐藏后不占位，重新打开时回到原定位置，避免「关一下再开顺序就乱了」。精选案例与业务服务的显隐互不影响；仅在旧版小程序兼容列语义下 `portal_show_showcase = showProjects && showServices`。

**缺省零突变**：没有 `portal_order` 值或值为空串时，6 块顺序中前 5 块与升级前逐字一致（旧版 `showcase` 原位对应 `projects → services`），第 6 块 `categories` 默认关闭不渲染；存量企业、行业包企业、平台版所有企业升级前后逐字一致。

## 2. 数据模型与接口契约

### 2.1 数据库

`0126_portal_order.sql`：

```sql
ALTER TABLE home_layouts
  ADD COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认';
```

`0127_portal_showcase_split.sql`：

```sql
ALTER TABLE home_layouts
  ADD COLUMN portal_show_projects TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例，默认 1',
  ADD COLUMN portal_show_services TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业务服务，默认 1',
  MODIFY COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→projects→services→staff）';

UPDATE home_layouts
  SET portal_show_projects = portal_show_showcase,
      portal_show_services = portal_show_showcase;

UPDATE home_layouts
  SET portal_order = REPLACE(portal_order, '"showcase"', '"projects","services"')
  WHERE portal_order <> '' AND portal_order LIKE '%"showcase"%';
```

同时重生成 `backend/migrations/0001_init.sql` 干净基线（664 个列/索引项），并跑 `gen_migrations_clean_schema.py --check`。

`HomeLayout` 模型增加 `PortalOrder string`、`PortalShowProjects bool`、`PortalShowServices bool`，列按 `company_id` 唯一行隔离，与 `portal_hero` 等门面字段同表同粒度，不新开表。

### 2.2 缺省与白名单校验（`model/portal_order.go`）

```go
const (
  PortalBlockIntro    = "intro"
  PortalBlockHonors   = "honors"
  PortalBlockProjects = "projects"
  PortalBlockServices = "services"
  PortalBlockStaff    = "staff"
)

var DefaultPortalBlocks = []string{
  PortalBlockIntro, PortalBlockHonors,
  PortalBlockProjects, PortalBlockServices, PortalBlockStaff,
}
```

- `NormalizePortalOrder(raw string) (string, error)`（写入侧）：`""` / 纯空白 → 存 `""` 恢复默认；否则必须是 5 个合法 key 各出现一次的全排列，规范化为紧凑 JSON 落库；重复 / 缺项 / 未知 key / 坏 JSON 一律返回 `ErrInvalidPortalOrder`，调用方整单拒绝、不静默回落。
- `ResolvePortalBlocks(raw string) []string`（读侧）：空串 / 坏 JSON / 非合法排列回落默认六键；**兼容 0126 四键旧值**：其余三键 + 一个 `"showcase"` 时原位展开为 `"projects","services"` 并末尾补 `"categories"`；**兼容 0127 五键旧值**：末尾补 `"categories"`，不丢已选顺序。

`model.DefaultPortalFace()` 增加 `"showProjects": true`、`"showServices": true`、`"blocks": append([]string(nil), DefaultPortalBlocks...)`，保证无布局行时公开接口也有明确顺序与显隐。

### 2.3 `PUT /api/admin/home-layout`（指针语义，零副作用）

在 `backend/internal/handler/content.go` 的匿名 `req` 结构中新增：

```go
PortalShowProjects *bool    `json:"portalShowProjects"`
PortalShowServices *bool    `json:"portalShowServices"`
PortalOrder        *[]string `json:"portalOrder"`
```

- `nil` = 本次不提交，**绝不写对应列**（与其它页签保存互不冲掉）；
- `portalOrder` 为 `[]`（空数组）= 显式恢复默认（存 `""`）；5 项合法排列 = 归一化后落库；非法整单拒绝，不写任何其它字段；
- 只提交旧 `portalShowShowcase` 而未提交两颗新开关时，两颗新开关同步跟随旧值；提交任一新开关时按各自值落库，兼容列 `portal_show_showcase` 恒写成 `portalShowProjects && portalShowServices`；
- 新建行与更新行两处分支同步落字段，并在审计 `portalFaceTouched` 中纳入新字段，与 0125 门面保持同一口径。

### 2.4 读侧下发

- `GET /api/admin/home-layout`：下发 `portalShowProjects / portalShowServices`、兼容 `portalShowShowcase = projects && services` 与 `portalOrder`（无行时返回默认六键）。
- `GET /api/team` → `portalFace`：在 `handler.go` 的 `portalFace = gin.H{...}` 与 `model.DefaultPortalFace()` 两处增加 `"showProjects" / "showServices" / "blocks"`。**不复用 `portalFace` 之外的顶层 `order` 字段**，避免与员工名片页 `order` 混淆。
- `docs/openapi.yaml`：公开与后台两处 schema 全部入约，保持 `check_openapi.py` 全绿。

## 3. 后台交互设计

**入口**：「小程序设置 → 企业门户页」→「企业门户页形象」内「展示内容」与「板块顺序」分组，由 `PortalFaceConfig.vue` 的 `load / save / dirty / canSave` 统一托管，仍只提交本组件持有的维度（原七项拆出两颗新开关 + `portalOrder` = 九项），不冲掉「访客留资」「内容与展示」「外观风格」的配置。

**控件**：
1. **展示内容**：联系电话与企业地址 / 企业视频与简介 / 资质荣誉 / **精选案例** / **业务服务** 五项独立开关（五项默认全开），隐藏只影响门户页呈现，不删资料、不影响员工名片页。
2. **三套预设**（一点即填入顺序）：
   - `默认顺序`：企业视频与简介 → 资质荣誉 → 精选案例 → 业务服务 → 员工名片墙
   - `案例优先`：精选案例 → 资质荣誉 → 企业视频与简介 → 业务服务 → 员工名片墙
   - `团队优先`：员工名片墙 → 精选案例 → 业务服务 → 资质荣誉 → 企业视频与简介
3. **自定义微调**：五行有序列表，每行「上移 / 下移」；手动调整后预设自动切到「自定义」；提供「恢复默认」按钮。
4. **实时首屏示意**：`.face-preview` 按 `form.portalOrder` 同序渲染五个板块标签，已隐藏的标「已隐藏」但不挪位。这是硬要求——「加头图丢全称」「案例服务混排」两次教训都源于后台预览与真机口径不一致。

**面向用户的说明（不出现字段名、内部编号）**：
> 决定企业门户页上「企业视频与简介」「资质荣誉」「精选案例」「业务服务」「员工名片墙」「业绩分类导航」这六块的上下顺序；精选案例与业务服务各自独立，可分别排序与显示。企业身份信息始终在首屏，底部留资卡片始终在页尾，不参与排序。隐藏的板块不占位，重新显示时回到原来的位置。业绩分类导航默认关闭，员工名片墙的显示开关在下方「访客留资」区。

**提交 payload 精确边界**：`{ portalHero, portalHeroMask, portalHeadline, portalShowContact, portalShowIntro, portalShowHonors, portalShowProjects, portalShowServices, portalOrder }`，多一个或少一个键即视为越界，由单测守门。

## 4. 小程序渲染方案

### 4.1 数据映射（`company-card.ts`）

```ts
const portalFace = {
  ...
  showProjects: pf.showProjects !== undefined ? pf.showProjects !== false : pf.showShowcase !== false,
  showServices: pf.showServices !== undefined ? pf.showServices !== false : pf.showShowcase !== false,
  blocks: normalizePortalBlocks(pf.blocks),
}
```

`normalizePortalBlocks` 放在 `miniprogram/utils/portalBlocks.ts`：合法六键全排列原样返回；兼容 0127 五键旧值（末尾补 `categories`）与 0126 四键旧值（`showcase` 原位展开成 `projects, services` 后补 `categories`）；其余脏值回落默认六键，保证端上永不因脏数据崩溃或漏板块。

### 4.2 WXML 按序调用（不用 flex `order`）

**不采用 CSS `order`**：`cc-page` 是普通文档流，改成 flex column 会影响外边距、滚动与部分渲染引擎兼容，风险高于收益。

**采用 WXML `<template>` 拆分 + 按序调用**：
1. `company-card.wxml` 把中间内容拆成五个模板：`cc-block-intro`、`cc-block-honors`、`cc-block-projects`、`cc-block-services`、`cc-block-staff`。原 `cc-block-showcase` 容器删除，精选项目与业务服务各自成为独立白卡模板，保留原有内部事件绑定（证书大图、项目详情、服务详情、员工名片）；
2. 主模板在 `cc-hero` 之后、`cc-lead-entry` 之前插入有序循环：

```xml
<block wx:for="{{portalFace.blocks}}" wx:key="*this">
  <template is="cc-block-{{item}}" data="{{...}}"/>
</block>
```

3. 每个 `<template>` 的 `data` 显式传入其依赖的页面数据，避免模板作用域漏变量。

**为什么这样改**：顺序完全由 `portalFace.blocks` 数据驱动，六块内容只维护一份，不会出现「多顺序 × 多份模板」的组合爆炸；身份卡与底部留资卡片仍在主模板固定位置，天然不参与排序；`<template is="{{动态名}}">` 是微信小程序原生能力，不依赖渲染引擎差异。

### 4.3 样式

`.cc-showcase` 拆为 `.cc-projects, .cc-services { margin-top: 20rpx; }`，内部 `.cc-block` 白卡样式、圆角、阴影与间距保持原样；每块独立出现时仍有等价的上下留白，隐藏任一块不会破坏其余块的间距。

### 4.4 0128：联系方式拆分与四块标题粒度

`0128_portal_contact_and_titles.sql` 给 `home_layouts` 增 10 列：

```sql
portal_show_tel / portal_show_address           -- 默认 1，回填 portal_show_contact
portal_show_honors_title / portal_honors_title
portal_show_projects_title / portal_projects_title
portal_show_services_title / portal_services_title
portal_show_staff_title / portal_staff_title    -- 显示开关默认 1、名称默认空串（回落默认名）
```

- 兼容纪律：公开 `/api/team.portalFace` 与后台 GET 同时下发旧 `showContact = showTel && showAddress`；只提交旧 `portalShowContact` 且未提交两颗新开关时，新两列同步跟随旧值；`portalFaceTouched` 审计纳入新字段；后台保存精确 19 项、不提交兼容列。
- 标题口径：与员工页一致——隐藏只收标题、内容照常显示；留空回落默认名，最多 32 个 Unicode 字符；`honors / services` 隐藏标题时连 `.cc-block-head` 头节点一起收起，后台预览与真机同判定不留空白。
- 预览同源：后台 `PortalFaceConfig.vue` 用 `portalLivePreview.ts` 构建 375px `iframe srcdoc` 手机画布，复用主题与品牌配色，按 `blocks` 数据顺序渲染，头图只加不替、电话/地址独立显隐、标题动态、留资话术与真机逐字一致；用户文本转义、非法图片地址拦截。

### 4.5 0130：业绩分类双方案

`0130_portal_category_nav.sql` 给 `home_layouts` 增 4 列（两项能力默认关闭、标题默认显示）：

```sql
portal_show_project_categories TINYINT(1) NOT NULL DEFAULT 0  -- 方案 1：精选案例卡内分类胶囊
portal_show_categories         TINYINT(1) NOT NULL DEFAULT 0  -- 方案 2：独立可排序业绩分类导航
portal_show_categories_title   TINYINT(1) NOT NULL DEFAULT 1  -- 分类导航标题显隐
portal_categories_title        VARCHAR(32) NOT NULL DEFAULT '' -- 自定义标题，空串=「业绩分类」
```

- 数据源复用：两方案共用 `/api/achievements.categories`（不多发首屏请求）；方案 1 点分类按需请求 `/api/projects?categoryId=<id>` 取前 3 条就地替换精选案例行，点「全部」回到缓存的精选案例；空分类时白卡保留胶囊与空态提示，访客仍可切回「全部」。方案 2 点分类直达 `/pages/project/list/list?categoryId=<id>&from=company`；「查看全部」也带当前 `featuredCategoryId`。
- 顺序兼容：`DefaultPortalBlocks` 与写入侧白名单升为六键全排列；读侧把 0126 四键展开 `showcase`、0127 五键末尾补 `categories`；后台三套预设与顺序列表同步六键，保存精确 23 项。
- 术语与空态：独立导航默认标题「业绩分类」，隐藏标题连 `.cc-block-head` 一起收起；预览里分类名用示例名示意结构，真机以实际 `categories` 为准。

## 5. 守门与验收矩阵

| 层 | 新增/调整守门 | 关键判据 |
|---|---|---|
| 迁移 | `gen_migrations_clean_schema.py --check` | 0126 + 0127 + 0128 + 0130 与干净基线一致（678 项，125 个历史迁移） |
| 模型 | `portal_order_test.go` | 默认六键、合法全排列、空串回落、非法（重复/缺项/未知/坏 JSON）拒绝、0126 四键与 0127 五键旧值兼容展开 |
| 后台接口 | `portal_order_test.go` | 缺省零突变；两颗新开关独立生效且兼容列相与；只提交旧 `portalShowShowcase` 时同步回填两颗；局部保存不冲掉 `portalOrder`；非法整单拒绝；跨企业隔离；公开 `/api/team.portalFace` 与后台一致 |
| 契约 | `check_openapi.py` | 后台 `portalOrder / portalShowProjects / portalShowServices` 与公开 `portalFace.blocks / showProjects / showServices` 全部入约 |
| 后台前端 | `PortalFaceConfig.spec.ts`、`MpSettings.spec.ts`、`portalBlocks.spec.ts` | 三预设 + 上下移 + 恢复默认；两开关独立不联动；dirty 与精确九项 payload；预览标签与 `portalFace.blocks` 同序同显隐；0126 四键旧值归一 |
| 小程序 | `company_card.spec.ts` | 六块模板存在、无旧 `cc-block-showcase`、主模板按 `portalFace.blocks` 循环、身份卡与留资卡片固定在循环外；两颗独立开关与兼容回落；双方案分类胶囊与导航交互；四键 / 五键旧值展开 |
| 后台预览 | `portalLivePreview.spec.ts`（6 例） | 375px 手机画布按 `blocks` 同序同显隐；头图只加不替；电话 / 地址独立且兼容旧 `showContact`；隐藏标题连头节点收起；留资话术逐字一致；文本转义与非法 URL 拦截 |
| 小程序 | `company_card.spec.ts` 0128 例 | `showTel / showAddress` 两条联系行独立；四块动态标题与默认名 / 隐藏 / 32 字截断；预览与真机头节点一致；术语「精选案例」无「精选项目」 |
| 真机 | `docs/real-device-acceptance.md` 的 `T80` / `T81`（T22 已被「公司简介展示」占用） | 三预设 + 自定义顺序（含案例与服务互调）+ 分别单独隐藏真机核对；电话 / 地址各自独立隐藏；四块标题隐藏与改名；身份卡始终首屏、留资卡片始终页尾；点各块内链接与证书大图正常；切租户不串 |

## 6. 实施顺序与发版清单

1. **后端**：迁移 `0126` + `0127` + `model/portal_order.go` + `HomeLayout` 字段 + `content.go` 读写/校验/审计 + `handler.go` 公开下发 + `openapi.yaml` + 后端单测；跑 `go vet ./...`、`go build ./...`、`TZ=UTC go test ./...`、`check_openapi.py`。
2. **后台前端**：`api/content.ts` 类型 + `utils/portalBlocks.ts` + `PortalFaceConfig.vue` 独立开关与顺序控件、同序预览 + 三个 spec；跑全量 Vitest、`eslint`、`vue-tsc`、`vite build --emptyOutDir=false`、`check_audit_labels.mjs`。
3. **小程序**：`utils/portalBlocks.ts` + `company-card.ts` 映射 + `company-card.wxml/wxss` 五模板拆分与按序调用 + `company_card.spec.ts`；跑 `build_mp_package.py --check/--all`。
4. **三端同发**：后端部署 0127 → 后台前端按正式站点参数发 `wecard`（`DEPLOY_PATH=/www/wwwroot/wecard.ziyuanxingqiu.cn/frontend`、`DEPLOY_URL=https://wecard.ziyuanxingqiu.cn`）→ `stamp_mp_version.sh` → `build_mp_package.py --all` → `PROFILES=platform,langhui sync_mp_packages.sh` → `upload_mp_release.sh --version <新版本> --cid 101,0` → 点「刷新缓存」→ 真机 `T80` 与建议一清单 B4 巡检 → 文档入 `commercial-readiness.md`。

## 7. 明确不做

- 不让头图、身份卡、底部留资卡片参与排序；
- 不做自由拖拽画布与按行业复制多套骨架；
- 本期不改行业包 JSON（行业包可后续单独决定是否给 `portalOrder` 初始建议，属另一个决策）；
- 不动员工名片页 `order` 与 `layoutVariants`，两页顺序维度各自独立。
