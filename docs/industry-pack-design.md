# 行业包支持方案（基于当前实现）

> 状态：规划稿，先定口径与分期，不包含代码实现。
>
> 结论先行：**行业包不是“管理后台风格模板里再加几套皮肤”，而是一个可版本化的交付单元。**
> 风格模板只是行业包引用的一层默认值；行业包还要管分类、字段、内容、流程、素材和看板。
>
> 端上（小程序）不认“行业包”这个概念，只认行业包落地后写进现有配置表的具体值。
> 这样行业包不会侵入运行时，也不会逼小程序每次加包都重新发版。

## 1. 当前实现盘点

### 1.1 已经具备的底座

| 能力 | 当前实现 | 对行业包的意义 |
|---|---|---|
| 小程序风格 | `backend/internal/mptemplate/mptemplate.go`：4 个布局风格 × 10 个品牌色系，全部编译内置、白名单校验 | 行业包可以直接引用 `styleId` / `brandColorId` 作为推荐外观，不需要新造一套皮肤 |
| 租户展示配置 | `model.HomeLayout` 已有 `StyleID`、`BrandColorID`、模块顺序、标题、显隐、背景、留资开关等 | 行业包的“外观 + 内容 + 流程开关”可落到现有列 |
| 业绩分类骨架 | `backend/internal/cattemplate/cattemplate.go`：目前只有一套默认 8 类 | 需要从“单一默认”升级为“按行业包取骨架”，但保留 `Default()` 兼容旧调用 |
| 开通企业 | `POST /api/admin/companies`：企业行 + 公司信息/简介/首页布局 + 分类 + 试用授权同一事务 | 行业包应接在这里，而不是单独做一个“套包”按钮 |
| 分类种子 | `seedCategoryTemplate` 目前是 best-effort，失败只记 WARN、不回滚 | 显式选择行业包时应改成 fail-closed；不选包的旧路径保持不变 |
| 素材库 | `backend/internal/assets/library/manifest.json`：1018 项，含 `icon 748 / cover 52 / logo 40 / avatar 24 / background 77 / poster 77`，每项有 `category`、`style`、`tags` | 行业包可以按标签推荐素材，不必复制图片、不必新增素材文件 |
| 后台开通 UI | `frontend/src/views/Companies.vue` 目前只有一个“复制分类模板（经典业绩 8 类）”勾选框 | 需要升级为“行业包选择 + 预览 + 自定义/不选包兜底” |
| 后台路由 | 现有平台管理路由没有行业包入口 | 新增平台侧入口，不塞进“小程序设置 → 风格模板”；现与行业看板合为「行业运营」一菜单两页签（见 §6.1） |

### 1.2 当前没有的

- `company` 表没有行业包字段。
- 没有行业包清单、版本、校验、预览、升级、diff。
- 没有行业专属字段模型；`Employee` / `CompanyInfo` 仍是固定列。
- 没有“按行业包推荐素材”的绑定关系。
- 没有行业看板维度；现有统计仍是通用维度。

### 1.3 一个关键边界

当前产品的字段是固定的，行业包不能一上来就承诺“任意行业字段自由配置”。  
所以第一期行业包只能覆盖：

- 外观：风格、品牌色
- 内容：业绩分类骨架、模块标题、默认文案
- 流程：现有开关（如访客留资、员工入口显隐）
- 素材：推荐标签/推荐素材
- 展示：现有首页模块顺序

**行业专属字段、动态表单、行业看板属于第二阶段，需要新增通用字段模型，不能靠改几个固定列硬塞。**

## 2. 目标与不变式

### 2.1 目标

1. 平台超管开通企业时可选行业包，选完即可得到一套可用的行业默认值。
2. 行业包有版本，升级不静默覆盖客户改过的内容。
3. 行业包不改变小程序运行时逻辑，不引入动态 WXML/WXSS。
4. 行业包可被平台/集成商复用，未来可扩展为合作伙伴包。
5. 不选行业包的旧开通路径完全兼容，现有客户零变化。

### 2.2 不变式

- **端上不认包**：小程序只读 `HomeLayout`、分类、公司信息、员工字段等落地数据，不读 `industryPackCode`。
- **包清单编译内置**：和小程序模板一样，包是代码/嵌入 JSON 的白名单，不允许后台自由上传 WXML/CSS。
- **开通时复制，不运行时继承**：包只提供默认值，复制成租户自己的数据；客户可改。
- **升级必须显式确认**：部署新版本不等于自动改客户数据；必须有“检查更新 → diff → 确认应用”。
- **包不能绕过授权**：包依赖的功能未授权时，开通前就拦住。
- **一个企业一个包**：不支持同一企业叠加多个包；需要组合时做新包，不在运行时拼接。

## 3. 数据模型

### 3.1 包清单：编译内置，JSON + Go 类型

建议新增叶子包：

```text
backend/internal/industrypack/
  industrypack.go        // 类型、加载、白名单、校验
  packs/
    engineering-electrical.json
    manufacturing-dealer.json
    retail-store.json
    education-training.json
    medical-health.json
    real-estate-agency.json
    auto-service.json
    life-service.json
    logistics-express.json      # 第三批（2026-12-17）
    it-tech.json
    energy-environment.json
    security-fire.json
```

`go:embed` 嵌入 JSON，服务启动时加载一次；清单只读，不在数据库里做包编辑器。

包结构建议：

```json
{
  "code": "engineering-electrical",
  "name": "工程机电",
  "version": "1.0.0",
  "status": "stable",
  "description": "住宅、公建、医疗教育、商业酒店、交通、生产制造、仓储物流、私宅",
  "appearance": {
    "styleId": "ink",
    "brandColorId": "brand-ocean"
  },
  "categories": [
    { "name": "居住住宅", "sort": 1, "iconAssetId": "icon-house" },
    { "name": "政务办公", "sort": 2, "iconAssetId": "icon-building-2" }
  ],
  "content": {
    "introTitle": "公司简介",
    "achievementTitle": "经典业绩",
    "serviceTitle": "业务服务"
  },
  "fields": [],
  "assets": {
    "iconKeywords": ["工程", "配电"]
  },
  "workflow": {
    "showLeadEntry": true,
    "leadPromiseDays": 3
  },
  "dashboard": {
    "dimensions": ["region", "projectType"],
    "cards": ["shareRate", "leadCount"]
  },
  "features": []
}
```

说明：

- 第一期 `fields` 可以为空；有值也只允许引用“已支持的字段键”，不能凭空造字段。
- `categories[].iconAssetId` 可选：分类默认封面图的素材引用，必须指向 `internal/assets` 内嵌素材库里真实存在且 `category=icon` 的素材（详见 §11.5）。
- `dashboard` 第一期只做展示预置，不改变统计接口；第二期再接维度。
- `features` 为未来的授权依赖预留（例如高级风格 `mp_template_advanced`）；当前 12 个内置包均不依赖它，内置 4 风格 + 10 配色全部基础可用（见 §11.8）。

### 3.2 租户绑定

新增迁移（编号从 `0080` 开始；`0079` 已被「首页模块级开关」占用）：

```sql
ALTER TABLE company
  ADD COLUMN industry_pack_code    VARCHAR(64) NOT NULL DEFAULT ''
    COMMENT '行业包编码：空=未使用行业包',
  ADD COLUMN industry_pack_version VARCHAR(16) NOT NULL DEFAULT ''
    COMMENT '开通时应用的行业包版本',
  ADD COLUMN industry_pack_applied_at DATETIME NULL
    COMMENT '行业包最近一次应用时间';
```

同步 `0001_init.sql`。注意：MySQL 的 `ALTER TABLE ADD COLUMN` 会把新列追加到表末，
`0001_init.sql` 里的列顺序必须与追加结果一致，否则
`TestCleanSchemaMatchesHistoryReplay` 会红。新增列放在 `company` 表末列。

> 已落地：`backend/migrations/history/0080_industry_pack_bind.sql`（2026-12-13，迭代 8）。
> 实现拆成三条独立 `ALTER TABLE`（与 0079 同款写法），与上面的合并写法结构等价；
> 三列的注释写得更长，是为了在 `SHOW CREATE TABLE` 里就能看出「这是记账、不是真值源」。
> 本轮只加列，不接线任何读写——`industry_pack_code` 目前恒为空串。
>
> 2026-12-15 补充：已接线首次绑定与换包入口（`POST .../industry-pack/bind`、`.../switch`），
> 写 `industry_pack_code` / `industry_pack_version` / `industry_pack_applied_at` 与基线快照；
> 换包只改 code 与配置，不删除已有分类与案例；默认停用旧包独有分类（只关 `enabled`，可恢复）。

### 3.3 升级 diff 与 override（第二阶段）

第一期不做升级，只记录版本。第二期再加：

```text
company_pack_overrides
  id
  company_id
  pack_code
  item_type      // category / content / appearance / field / asset
  item_key       // 如 category:居住住宅 / content:introTitle
  value_json
  created_at
  updated_at
  UNIQUE(company_id, item_type, item_key)
```

原则：

- 租户改过的项写 override。
- 升级时只对没有 override 的项应用新默认值。
- 有 override 的项列冲突，由管理员逐项确认。
- 不做“全量快照替换”；那会静默覆盖客户内容。

> 已落地（2026-12-15，最小升级闭环）：未建 `company_pack_overrides` 表，改用
> `company.industry_pack_snapshot`（迁移 0082）保存**上次应用后的有效默认值基线**
> （外观两轴、四个板块标题、留资入口/承诺天数、分类骨架名称与排序）。升级时逐项比
> 「现网值 == 基线」判断客户是否改过：未改过采用新默认，改过保留并回显 `kept`；
> 分类只补新版本新增名称（客户删除/改名的旧分类不复活，已存在分类的名称、排序、
> 启停一律不动）。企业列表与单企业接口共用 `outdated` 判据，平台后台点「可升级」
> 显式确认后调 `POST /api/admin/companies/{id}/industry-pack/upgrade`；缺快照/快照
> 损坏/版本不一致/同版本一律拒绝，事务任一步失败整体回滚并保留旧版本与旧配置。
>
> 2026-12-15 补充（首次绑定 / 换包）：未绑定企业走 `POST .../industry-pack/bind`，
> 以建企业缺省（外观 default、标题空串、留资入口开、不承诺、无分类）为基线——现网仍是
> 缺省的采用包默认，客户改过的保留；分类只补包里新增且不重名。已绑定企业换到另一个
> stable 包走 `POST .../industry-pack/switch`：基线仍是旧包快照，客户没改过的采用新包默认，
> **不删除已有分类与案例**，只补新包新增分类；请求体 `disableOldPackCategories` 默认 true，
> 换包时顺手把「仍启用且仍叫旧包独有名称」的分类 `enabled=false`（只停用不删、案例不变，
> 企业管理员可在「业绩分类」页重新启用；改名 / 自建 / 目标包同名分类不动），停用名称回显在
> `disabledCategories` 并写进审计 Detail；首次绑定与升级恒回显 `disabledCategories: []`。
> 两者都写基线快照与记账列，记审计 `company.pack_bind` / `company.pack_switch`，
> 缺/坏/版本不一致快照时拒绝并整体回滚（含停用动作）。
> 为了让换包链路实际可跑，随二进制补了第二个内置包 `manufacturing-dealer` v1.0.0（见 §11.2）。
>
> 2026-12-15 再补（冲突项逐项选择）：仍不建 `company_pack_overrides` 表。升级请求体可带
> `{"adoptFields":["achievementTitle", ...]}`，只允许本次计划 `kept` 里的 field（未知字段 /
> 非冲突字段 / 空字段名整单拒绝，code=1 不改任何数据、不记审计）；被选中的冲突项从 `kept`
> 挪到 `applied`，按新版本默认值落库（`styleId` / `brandColorId`（含 nil 风格默认色）/
> 各标题 / `showLeadEntry` / `leadPromiseDays`），仅冲突项被采用时同样递增 `config_version`；
> 审计 `company.pack_upgrade` Detail 增 `adoptFields`（实际采用的字段名数组）。不传 / 空数组 =
> 所有冲突项保留客户当前值（向后兼容旧调用）。校验与落库仍在同一事务里按最新计划执行：
> 预览之后客户又改过的字段已不在 `kept`，选中它会被拒绝而不是悄悄覆盖。

### 3.4 包版本保留策略

- 包清单按版本保留在代码里，已退役包不删除，只把 `status` 改为 `deprecated`。
- 已绑定旧版本的企业仍能读到自己开通时的数据（数据已复制，不依赖清单运行时）。
- 清单仅用于“预览 / diff / 新建”，不参与端上渲染。
- 可选增加 `company.industry_pack_snapshot TEXT` 保存开通时的包快照，便于审计和回滚；第一期可不加。

### 3.5 运行时启用 / 停用（后台管控，2026-12-18 落地）

包**内容**仍是编译内置的只读资产，后台不能新增 / 编辑 / 删除；但运营需要紧急把某个包从
「可用于开通」里摘下来（例如包里的默认封面素材临时下架、文案要撤回，而重新发版来不及），
所以增加一层只记录开关的数据库覆盖表：

| 项 | 口径 |
| --- | --- |
| 表 | `industry_pack_settings(code PK, enabled, updated_at, updated_by)`（0085） |
| 未配置覆盖行 | 跟随清单 `status`：`stable` 即可用。新包随二进制发版后天然可用，不需要补数据 |
| 显式停用 | `enabled=0`，拦截新开通 / 首次绑定 / 换包 / 升级到该包 |
| 显式启用 | `enabled=1`，仍要求清单 `status=stable`，退役包不能靠开关复活 |
| 已开通企业 | 完全不受影响：运行期读租户自己的行，开关只拦「把包套到企业上」的动作 |
| 读失败 | 一律报错，不回落成「全部启用」——否则开关只管界面不管实际开通 |

唯一判据 `packRuntimeEnabled` 在后端列表 / 详情与四处准入共用；`industrypack.status` 审计
记录谁在什么时候启停了哪个包。列表状态列只有三种文案：「可用于开通」（有效启用，无论
是默认跟随清单还是显式启用过）、「已停用」（后台关掉）、「已退役」（清单层下线，不给开关）。
「显式启用」与「跟随清单」业务上完全等价，不再拆成两种绿色标签让人猜差别；`runtimeOverride`
只作为后端诊断字段下发，端上不消费。授权依赖列已彻底移除；外观在包值全都相同时曾精简到展开区，
但 12 包按行业配置不同风格与配色后（见 §11.8），列表恢复「风格模板」一列，显示 mptemplate 下发的
中文风格名与配色名。展开区不再重复外观说明，只保留真正需要逐项核对的板块标题、流程、素材与分类骨架。

## 4. 能力分层与实施顺序

### P0：包清单 + 开通落地 + 只读后台

目标：先让“选包开通”成立，不碰动态字段。

范围：

- 新增 `industrypack` 包、JSON 清单、校验器。
- `company` 加 `industry_pack_code/version/applied_at`。
- `cattemplate` 从单一 `Default()` 扩展为 `ForPack(code)`，保留 `Default()`。
- `POST /api/admin/companies` 增加 `industryPackCode`。
- 开通事务内写：企业 → 公司信息/简介/首页布局（外观+文案）→ 分类骨架 → 包绑定 → 试用授权。
- 平台新增“行业包”只读列表/详情页。
- 开通企业弹窗增加“行业包”选择 + 预览；保留“不选包 / 自定义”路径。
- 企业列表显示包名/版本。

P0 不做的：

- 不做行业专属字段。
- 不做包升级。
- 不做包编辑器。
- 不做按包改统计接口。

### P1：推荐素材 + 包预览 + 版本提示

- 包里的 `assets.iconKeywords` 解析成**图标**推荐（素材弹窗顶部「本行业常用」一排）；
  后台包详情页同时展示这组关键词。
- 企业列表显示“有新版本”提示，但只读，不提供升级按钮。
- 后台行业包详情页展示：外观、分类、文案、素材、流程、依赖功能。
- 增加包使用统计：绑定企业数、最近开通时间。

**包详情预览补全（2026-12-17）**：行业包展开区原先只能看到分类小图标和封面/海报关键词，
现在多两块只读预览：① `recommendedAssets` 三组真实缩略图（icon/cover/poster，后端从本包
关键词解析，与企业素材选择器「本行业常用」同源，前端喂 `/api/assets/file/*`）；
②「查看内容大图」弹窗只放大**本包自己的**分类默认封面 + 三组推荐素材 + 外观/变体摘要。
早先曾用「风格模板」的整页实时示意图当大图，但那套模板烘焙了占位企业和占位封面，
看起来就是租户演示数据，回答不了「这个包到底装了什么」，已撤掉；整页观感仍以
「内容管理 → 风格模板」和真机验收为准。包仍不含任何具体封面/海报素材 ID，
缩略图是按关键词从内嵌素材库解析出的推荐，采用后才落进企业自己的存储。

**推荐分三组（2026-12-16 落地）**：素材库 1018 项里，行业标签长在 `icon` 上
（交通 / 安全 / 工程 / 运维 / 楼宇 / 仓储 / 物流 / 医疗 / 教育…，每类 4 个风格
变体）。`poster` / `cover` 是抽象构图（skyline / arcs / hex、立春 / 雨水…），
本身无行业语义。第一版按直觉写的 `posterTags` / `coverKeywords` 在旧词表上
全库 0 命中（`工程` / `施工` / `电力` 只出现在图标上），是两个永远空、且空得
静默的推荐位，当时从 schema 删除。

> 落地（2026-12-16）：给素材库封面 / 海报统一补了**通用行业词**
> （`gen_library.py` 的 `GENERIC_INDUSTRY_TAGS = 商务/企业/服务`，52 封面 + 77 海报全打），
> 抽象图任何行业都能用，区分度交给调性而非行业词。包 schema 重新加回
> `assets.coverKeywords` / `posterKeywords`，三组关键词各自**按分类**校验存在性
> （跨分类写标签仍直接报错，避免「校验过却查不到」）。推荐接口
> `GET /api/admin/assets/recommended` 从单组扩为 `groups`（icon/cover/poster），
> 顶层 `category/keywords/items` 保留为 icon 组兼容旧前端；素材弹窗按当前分类 tab
> 显示对应那组推荐，logo/头像/背景/全部仍不显示（无对应关键词）。
>
> 落地（2026-12-16，风格场景词）：通用词只能「任何行业都能用」，包与包之间的封面/
> 海报推荐仍一模一样，区分度没拉开。于是在通用词之外，按素材视觉调性再打一组
> **风格场景词**（`gen_library.py` 的 `STYLE_SCENE_TAGS`，同组只打在对应调性、词组
> 互不重叠，脚本内自检串味即 fail-fast）：`clean→专业/科技`、`nature→民生/健康`、
> `luxury→高端/尊贵`、`soft→生活/美学`、`vivid→营销/活力`。三个首发包据此各配一组：
> 零售门店 `生活/美学/营销/活力`（消费+促销气质）、制造业经销商 `专业/科技`（B2B 专业）、
> 工程机电封面 `专业/科技` + 海报 `民生/高端`（基建+高端项目）；于是「本行业常用」
> 真正按行业气质切换封面/海报风格。`coverKeywords`/`posterKeywords` 仍按**分类**校验
> 存在性（风格词已打进 manifest，校验通过且真实命中），当前包与 1.0.0 归档快照同步
> 更新（否则快照漂移守门红）。平台行业包详情页三组关键词都可见。
>
> 第二批扩展包（2026-12-16）同样按调性配风格词：教育培训封面专业/科技 + 海报营销/活力、
> 医疗健康 民生/健康、房产中介 高端/尊贵、汽车服务 营销/活力、生活服务 生活/美学。
> 全部内置包「封面+海报」命中集合两两不同由 `TestAllPacksRecommendDistinctStyles` 守门。

> 已落地（2026-12-15，P1 使用统计）：`GET /api/admin/industry-packs` 与 `.../{code}`
> 每项新增 `usage`：`boundCompanies`（绑定企业数，**含已停用企业**，未绑定企业不计入）、
> `outdatedCompanies`（其中停在旧版本、可升级数，复用 `packVersionOutdated` 同一判据，
> 不在 SQL 另写一份版本比较）、`lastAppliedAt`（该包企业最近一次应用时间，开通/升级都会
> 刷新，RFC3339，无绑定为 null）。统计在 Go 里按 `company` 记账三列聚合（不用 SQL
> `MAX(datetime)`，避免 SQLite/MySQL 返回类型差异）；读库失败回 500 并记日志、不回落成 0 家绑定。
> 行业包页新增「使用情况」列：绑定 N 家 / 可升级 M 家（仅 >0 显示警告标签）/ 最近应用 YYYY-MM-DD
> （未绑定显示「暂无企业绑定」）。守门：`TestIndustryPackUsageStats`（初始 null、停用计入、
> 未绑定不计、跨包不串数、详情与列表同构）与 `IndustryPacks.spec.ts` 使用情况列用例。

**P0-1 行业包海报化（2026-12-31 落地）**：12 个包新增 `poster`，
包含企业级四项默认值（`template` / `textColor` / `posterFont` / `customText`）与 3~5 条
`copywriting` 朋友圈文案模板（可含 `{{name}}` / `{{company}}` / `{{phone}}` 占位符），
背景关键词继续复用 `assets.posterKeywords`。package 校验钉死版式 / 配色 / 字体白名单、
标语 ≤30 字、文案 3~5 条且单条 ≤80 字（`validatePoster`）。开通选包时写入企业自己的
`PosterTemplate` 行；首次绑定 / 换包 / 升级并入既有基线比较：客户没改过采用包默认、
改过的进冲突列表保留，可用 `adoptFields` 的 `posterTemplate` / `posterTextColor` /
`posterFont` / `posterCustomText` 逐项采用；`Snapshot` 新增可选 `poster`（老快照缺键兼容，
按内置默认判断）；仅海报变化不递增 `home_layouts.config_version`。
后台「海报模板」页新增行业包推荐块（版式 / 字体 / 配色 / 默认标语 / 文案复制 + 一键套用，
仍需保存落库）；「我的行业包」、开通与绑包预览、平台行业包展开区同步只读展示。
员工个人标语、字体覆盖、拖动位移与当日日期样式不受影响（`mergePosterLayout` 原逻辑）。
守门：`TestAllPacksCarryPosterDefaults` / `TestValidatePoster` / `TestPackPoster*`，
以及 `PosterTemplate.spec.ts` 的套用与未绑定不渲染用例。

> **朋友圈文案入口（0109，2026-12-31 追加）**：文案不再只停留在后台只读展示——
> `poster_templates` 新增 `copywriting` 列（JSON 字符串数组），开通 / 绑定 / 换包 / 升级时
> 与海报四项一起从行业包复制进企业模板行；升级计划新增冲突字段 `posterCopywriting`
> （快照 `poster.copywriting` 记录基线，老快照缺键按未配置比较），可用 `adoptFields` 采用新包文案。
> 后台「海报模板」页可编辑 / 增删文案（最多 5 条、单条 ≤80 字、去重），`PUT /api/admin/poster-template`
> 支持 `copywriting`（不传保持原值、空数组清空）；「套用行业包默认」同时填入文案。
> 员工端 `GET/PUT /api/employee/poster-prefs` 新增下发 `copywriting`（企业文案，未配置回落系统
> 通用 3 条模板；公开快照 `/api/poster-prefs` 不下发）。小程序海报页底栏新增「朋友圈文案」入口
> （仅本人可编辑时显示），弹层列出已按当前员工姓名 / 公司 / 电话 / 职位替换占位符的文案，
> 点「一键复制」写剪贴板并提示去朋友圈粘贴发布（先经 `ensurePrivacy` 隐私授权）。
> 守门：`TestPosterCopywriting*` / `TestPackPosterCopywriting*`、`poster_copywriting.spec.ts`
> 与 `PosterTemplate.spec.ts` 文案编辑用例。

### P2：通用字段 + 动态表单 + 升级 diff（已落地 2026-12-16）

这是行业包真正拉开差距的一步，也是成本最高的一步。**不引入 `company_pack_overrides`**：
升级冲突靠基线快照 + 只读 preview 解决，少一张表、少一条容易半接线的链路。

- 新增 `company_field_defs`（字段定义）与 `company_field_values` / `employee_field_values`（值），迁移 0083。
- 字段类型白名单：文本 / 单选 / 多选 / 日期 / 数字；值是纯文本，不支持任意 HTML。
  类型、key、label、选项、值的校验统一走 `internal/customfield`，包解析与后台写入同一套规则。
- 包的 `fields` 是结构化清单（不再拒绝非空），**按 field_key 幂等补定义**：同名 key
  一律不覆盖，客户改过的 label / 选项 / 排序和已填的值都不会被包改版覆盖。
  只在制造业经销商包上验证（8 类字段里的 5 类用了 3 类），不一次性开放给所有包。
- 开通 / 首次绑包 / 换包 / 升级都会补字段；预览与结果新增 `addedFields`，审计同步记录。
- 管理端「小程序设置 → 自定义字段」页签管定义、按范围填值（原「企业内容」独立菜单
  已合并，旧路由重定向到 `?tab=custom-fields`）；小程序 `/api/card` 下发有值的字段，
  名片页按行渲染，端上兜空值 / 超长 / 未知类型。

### P3：行业看板 + 合作伙伴包

- ~~看板维度接字段值（区域、门店、代理级别）。~~ **已落地（2026-12-16）**，见下方落地注记。
- 包清单支持 `partner` 来源与签名校验；仍走白名单，不允许任意上传。（未做）
- 合作伙伴可提交包，平台审核后编译进版本。（未做）

> **行业看板落地注记（2026-12-16）**：口径为**平台跨企业**——平台超管按行业包 +
> 维度看多家启用企业的分布（如「一级经销商的分享率是否高于二级」），不是租户看自己。
> `GET /api/admin/stats/industry?packCode=&dimension=&from=&to=`，仅平台超管（企业管理员
> 403）。样本 = `status=enabled` 且 `industry_pack_code=packCode` 的企业，停用企业不计。
>
> - 维度来自 `company_field_values`：本包 `fields` 里的 company 级**单选/文本**字段；
>   多选（一个企业多值，分组会重复计数）、员工级字段都不许作维度。包校验器
>   `validateDashboard` 与接口参数校验同口径，`ValidDashboardCard` 导出白名单共用。
> - 卡片三种口径全量返回：`shareRate`=转发/访问×100、`posterRate`=海报保存/访问×100
>   （埋点经 `employees` 的 staff_id→company_id 桥接后按企业聚合）、`leadCount`=`leads`
>   按企业计数（自带 company_id，不碰 PII 列）。前端按包 `cards` 决定展示。
> - 无访问时比率回 0（不是除零 NaN）；未填字段的企业归「未填写」组并排最后。
> - **维度填写率（2026-12-17）**：看板价值取决于客户有没有填这个字段——一片「未填写」
>   不是业务没差异，而是字段没人填。出参另给 `filledCompanies` / `fillRate`（填了该字段的
>   企业数 / 百分比，样本 0 回 0），按「是否真的填了值」独立计数，**不从「未填写」展示组
>   反推**（客户填的字面值恰好叫「未填写」时，反推会把填了的算成没填）。前端顶部显示
>   填写率，低于 60% 标 warning 色并给引导（去「内容管理 → 自定义字段」补齐）；零样本
>   不提示（那是没客户，不是客户没填）。
> - 阶段 A 先补了三个包的维度字段（此前 `region`/`projectType`/`storeType` 在 fields 里
>   根本没有对应字段，照旧接只会得到三个静默空图）：工程机电补 region/projectType，
>   零售补 region/storeType，制造业补单选 region（`serviceRegion` 是多选，保留给名片展示）。
> - 前端看板页（数据视角）与行业包配置页同为独立组件，二者合到平台侧「行业运营」
>   一个菜单下的两个页签（`platform/industry?tab=dashboard` / `?tab=packs`，
>   沿用「小程序设置」多页签模式；旧独立路径重定向到对应页签）；维度切换即重查，
>   卡片按包声明顺序渲染。小程序零改动（端上不认包）。
> - 守门：`TestValidateDashboardDimensionNeedsRealField`、`TestEveryPackDimensionResolvesToField`、
>   `TestIndustryDashboardGroupsByCompanyField`（跨企业 staff_id 不串）、
>   `...ExcludesDisabledAndOtherPack`、`IndustryDashboard.spec.ts`；反向验证注入坏实现
>   （埋点不归企业 / 含停用企业 / 卡片不过滤）均变红后还原。

## 5. 开通流程（P0）

### 5.1 请求

`POST /api/admin/companies` 增加：

```json
{
  "name": "XX 机电工程有限公司",
  "shortName": "XX 机电",
  "industryPackCode": "engineering-electrical",
  "seedCategories": true,
  "adminUsername": "admin",
  "adminPassword": "..."
}
```

语义：

- `industryPackCode` 为空：走现有路径，完全兼容。
- `industryPackCode` 有值：包必须存在且校验通过，否则直接返回参数错误，不创建企业。
- 选了包时，`seedCategories` 不再决定分类：包自带分类，不能被关掉；`seedCategories=false` 仅对“不选包”的自定义路径生效。
- 包依赖的 `features` 未授权：开通前拒绝，并返回缺哪个功能。

### 5.2 事务顺序

```text
校验包（存在、版本、依赖功能、分类/素材/风格引用）
  → 创建 company
  → 创建 company_info / company_profile
  → 创建 home_layout（外观、标题、现有流程开关）
  → 按包复制 achievement_category
  → 写 company.industry_pack_code/version/applied_at
  → 创建试用授权
  → 提交
```

与现有逻辑的差别：

- 现有“三件套 + 分类”失败是 best-effort，不回滚。
- **显式选了行业包时，包应用失败必须回滚**：否则会出现“企业建了、包没套上、运营以为套上了”的静默失败。
- 不选包的旧路径保持现有 best-effort 行为，避免影响存量开通习惯。

### 5.3 审计

新增审计动作，例如：

- `ActionCompanyCreateWithPack`
- `ActionIndustryPackApply`
- `ActionIndustryPackUpgrade`

必须同步 `ACTION_LABELS` 中文名，否则 CI 的审计动作对账会红。

## 6. 后台 UI

### 6.1 新入口：平台管理 → 行业运营

不要塞进“小程序设置 → 风格模板”。风格模板是租户自己的外观设置，行业包是平台侧的开通资产，两者权限和生命周期不同。

行业包（配置视角）与行业看板（数据视角）合到**一个菜单入口、两个页签**，沿用「小程序设置」的多页签模式（2026-12-17）：仍是两个独立组件、各自加载数据，只是导航聚合，不让看板的日期/维度交互把配置页压重。旧路径 `platform/industry-packs` / `platform/industry-dashboard` 重定向到对应页签，不失效。

```text
平台管理
  ├─ 企业管理
  ├─ 行业运营        ← 新增（页签：行业包 / 行业看板）
  │    ├─ 行业包      ?tab=packs
  │    └─ 行业看板    ?tab=dashboard
  ├─ 存储与分发
  ├─ 系统设置
  └─ ...
```

行业包列表列：

- 包名 / code
- 版本 / 状态（stable / deprecated）
- 适用行业
- 包含：风格 / 分类数 / 字段数 / 推荐素材数
- 绑定企业数
- 操作：查看详情

详情页：

- 左：小程序首页预览（复用 `MpTheme` 的预览图机制，或首期只做静态说明）
- 右：外观、分类、文案、素材、流程、依赖功能
- 底部：版本历史（只读）

### 6.2 开通企业弹窗

把现在的“业绩分类”勾选框升级为：

```text
行业包
  [不选包 / 自定义]  [工程机电]  [制造业经销商]  [零售门店]
  ┌ 预览：风格 紧凑信息 · 海蓝；分类 8 类；推荐 12 张素材 ┐
  └ 说明：包只提供默认值，开通后可改；分类不可用时...     ┘

业绩分类
  [ ] 复制分类模板（仅“不选包”时可用）
```

关键点：

- 选包后分类预览要展示实际分类名，不要让运营猜。
- “不选包”必须保留，否则老客户/特殊行业没有出口。
- 包详情里显示依赖功能；未授权时禁选并说明原因。

### 6.3 企业列表

增加列/标签：

- 行业包：`工程机电 v1.0.0`
- 未使用包：`自定义`（列表显示 `—` + 「绑定行业包」入口）
- 有新版本：`可升级` 标签；已绑定行另有「换包」入口（仅平台超管，换包不删除已有分类与案例；
  弹窗可勾选「停用旧包独有分类」，默认开，停用只关 `enabled` 可恢复）；行业包列带写操作，
  手机宽度也不隐藏（表格横滚可达）
- 换包弹窗选完目标包先拉只读预览（`switch-preview`），展示「将更新 / 冲突项 / 新增分类」；
  冲突项默认「保留当前值」，可逐项切到「采用新包」，确认时作为 `adoptFields` 提交
- 换包后停用的旧分类在企业「业绩分类」页以灰名 +「已停用」标签显示，页顶提示已停用数量
  与可重新启用（换包旧分类与客户自己停用的分类同口径处理）
- 企业侧「小程序设置 → 我的行业包」只读页签：显示**当前企业**开通时套用的包与预设内容，
  不按登录身份分流（企业管理员固定本企业，平台超管按 `?companyId=` 看当前管理的企业），
  也不在页内提示平台身份；不提供换包 / 升级 / 编辑入口，包下线时给出警告、不编造包内容。
  旧独立菜单路径重定向到这个页签
- 行业包页每包展示「使用情况」列：绑定企业数（含停用）、可升级企业数、最近应用时间
- 有新版本点「可升级」先拉只读预览并打开「升级行业包」弹窗：分「将更新（采用新版本默认值）」
  「冲突项（客户已改，默认保留当前值；每项展示当前值与新版本默认值，并可逐项选「保留当前值 /
  采用新版本」）」「新增分类」「客户删改的分类（不复活）」展示，确认后把选「采用新版本」的字段
  作为 `adoptFields` 调升级接口；预览与实际升级共用后端同一套计划计算（`resolvePackUpgrade`）

## 7. API 与契约

建议新增：

> 2026-12-15 补充（升级预览 + 冲突项展示）：实际落地的路由名是
> `POST .../industry-pack/preview`（只读，不写库不记审计）与 `.../upgrade`（应用），
> 另加首次绑定 `.../bind` 与换包 `.../switch`。预览返回 `fromVersion / toVersion /
> applied / kept / addedCategories / keptCategories`，与 upgrade 共用 `resolvePackUpgrade`
> 做校验与计划计算。
>
> 2026-12-15 再补：`.../upgrade` 请求体接受 `{"adoptFields":[...]}`（可选，字段名须在本次
> 预览 `kept` 里；不传 / 空数组 = 全部保留客户当前值），弹窗冲突项逐项选择「保留当前值 /
> 采用新版本」已在 0.1 内落地，不再是 P2 遗留。
>
> 2026-12-16 收尾（两个半接线缺口，均已落地）：
> ① `.../switch` 不再把冲突静默全部保留——新增只读 `POST .../industry-pack/switch-preview`，
>    与写路径共用 `resolvePackSwitch` 算同一份计划；`.../switch` 请求体同样接受 `adoptFields`
>    （只认本次 `kept` 里的 field，非法字段整单拒绝、不写库不记审计），弹窗逐项选
>    「保留当前值 / 采用新包」，审计 `company.pack_switch` 的 Detail 记 `adoptFields`；
> ② 新增只读 `GET /api/admin/my-industry-pack`（前端「小程序设置 → 我的行业包」
>    只读页签；原「企业内容」独立菜单已合并，旧路由重定向到 `?tab=industry-pack`），
>    作用范围是当前企业：企业管理员从登录态取本企业、不收参数；平台超管按
>    `?companyId=` 看当前管理的企业（缺省回落 1）。两个身份共用同一页，不再按平台身份
>    拒绝或隐藏页签；企业侧视图不含 usage，包从二进制移除时 `pack=null` +
>    `offlinePack=true`，不编造包内容。
>
> 2026-12-16 再补「我的行业包」应用历史：`GET /api/admin/my-industry-pack/history`
> 只读返回本企业的四类包应用——按包开通 `company.create_with_pack`、手动绑定
> `company.pack_bind`、升级 `company.pack_upgrade`、换包 `company.pack_switch`。
> 数据直接读审计日志，不另建历史表；查询按 `target_type='company' AND target_id=本企业id`，
> **不能按 `company_id`**——那一列记的是操作者，平台超管代操作时为 0。按包开通的
> 版本写在 Detail 的 `industryPackVersion`（不是 `toVersion`），解析失败留空串由前端显示「—」。
> 作用范围与 `my-industry-pack` 完全同一套口径（企业管理员本企业，平台超管按
> `?companyId=`），两个身份共用同一页；前端只读展示最近 10 条，失败有可见提示，
> 不连带弄丢当前包信息。
>
> 2026-12-16 再补入口收敛：低频只读的「我的行业包」与低频可写的「自定义字段」都不做
> 一级菜单，统一并进「小程序设置」第四 / 第五页签，旧路由重定向并去掉 `meta.group`。
> 行业包页不再判断平台身份，也不再显示「请到平台管理查看」这类指路文案；只读接口的
> 错误提示由页面行内呈现且带 `__silent`，避免「后端文案 + 加载失败 + 全局网络异常」三重弹窗。
>
> 2026-12-17 再补分类默认封面：`POST .../upgrade`、`.../bind`、`.../switch` 的结果与
> `.../preview`、`.../switch-preview` 的预览均新增 `filledCategoryIcons`（已有同名分类原
> 封面为空、本次补上包默认封面的分类名数组，始终为数组）。行业包详情的 `categories[]`
> 新增可选 `iconAssetId`。详见 §11.5。

```text
GET  /api/admin/industry-packs              行业包列表（状态列接运行时开关）
GET  /api/admin/industry-packs/:code        行业包详情
POST /api/admin/industry-packs/:code/status 启用 / 停用行业包（只写覆盖行，已落地）
GET  /api/admin/companies/:id/industry-pack 企业当前包与版本
POST /api/admin/companies/:id/industry-pack/preview   升级预览（只读，已落地）
POST /api/admin/companies/:id/industry-pack/upgrade   应用升级（已落地）
POST /api/admin/companies/:id/industry-pack/bind      首次绑定（已落地）
POST /api/admin/companies/:id/industry-pack/switch-preview   换包预览（只读，已落地）
POST /api/admin/companies/:id/industry-pack/switch    换包（已落地）
GET  /api/admin/my-industry-pack            企业管理员看本企业包（只读，已落地）
GET  /api/admin/my-industry-pack/history    企业管理员看本企业包应用历史（只读，已落地）
GET  /api/admin/stats/industry              平台跨企业行业看板（已落地）
```

修改：

```text
POST /api/admin/companies  + industryPackCode
```

响应：

```json
{
  "code": 0,
  "data": {
    "id": 12,
    "name": "XX 机电工程有限公司",
    "industryPackCode": "engineering-electrical",
    "industryPackVersion": "1.0.0"
  }
}
```

契约：

- 所有新增/修改路由必须同步 `docs/openapi.yaml`。
- `scripts/check_openapi.py` 会做路由 ⊆ 契约的正向对账，漏写会红。
- 不把 `industryPackCode` 暴露到公开名片接口；访客只需要看到落地后的名片。
- 后台前端类型只在 `frontend/src/api/companies.ts` 增加真正消费的字段，不复制整包 JSON。

## 8. 小程序影响

### P0 / P1：零改动

- 外观写入 `HomeLayout.StyleID/BrandColorID`。
- 分类写入 `achievement_category`。
- 标题写入 `HomeLayout.IntroTitle` 等现有列。
- 流程开关写入现有 `ShowLeadEntry` / `LeadPromiseDays` 等列。
- 素材推荐只影响后台选择器，不改变小程序运行时。

因此 P0/P1 不需要小程序发版，也不需要新的公开接口。

### P2：动态字段才需要小程序配合（已落地 2026-12-16）

- `/api/card` 在根级新增 `fields` 数组，只下发有值的字段；旧后端不下发时端上按空数组处理。
- 名片页新增「补充信息」区块按行渲染；端上把多选数组拼成一行、截断超长值与超长名称、
  未知类型回落文本；字段数量上限 10，避免零散字段把整张名片撑破。
- 字段定义与值仍只在后台维护，小程序不读 `industryPackCode`，换包 / 升级不改变端上分支。
- 守门：`card_fields.spec.ts`（归一 + 接线）、`CustomFields.spec.ts`（按类型生成表单、
  员工值必须带 staffId）、后端 `field_test.go`（值归一化 / 整单拒绝 / 删除清值）。

> **存量字段回填（2026-12-16）**：包的 `fields` 只在开通 / 首绑 / 换包 / 升级时落到租户自己的
> `company_field_defs`，后来给包补的字段（行业看板维度等）不会自动出现在已开通企业里。
> 一次性命令 `go run ./cmd/packfieldbackfill plan --dsn DSN [--company N] [--json]` 只读盘点，
> `... apply --dsn DSN [--company N] [--dry-run] [--yes]` 按**当前包**补齐缺失定义；apply 重新
> 盘点、不消费 plan 文件，幂等可重跑。边界：只补定义不写任何值；同名 key 一律跳过，客户改过的
> label / 选项 / 排序不被覆盖；未绑定或包已不在当前版本的企业跳过并说明原因。每家一个事务，
> 写成败记 `company.pack_field_backfill` 系统审计（Detail 只记包 code / 版本 / 字段 key）。
> 守门：`pack_field_backfill_test.go`（幂等 / 不冲客户定义与值 / 跳过口径 / 系统审计）与
> `cmd/packfieldbackfill/main_test.go`（apply 必须显式 `--yes`，`--dry-run` 不受限）。

## 9. 版本与升级

### 9.1 版本规则

- 包 `version` 用 semver：`1.0.0`。
- 新增分类/字段/文案：minor。
- 修改已有默认值：minor 或 patch，但必须可 diff。
- 删除/重命名：major；旧版本清单保留，旧租户不受影响。

> **包版本历史落地（2026-12-16）**：每个已发布版本把当时的完整包 JSON 原样归档到
> `backend/internal/industrypack/packs/history/<code>--<version>.json`（当前版本也要留一份）。
> `industrypack.History` 从相邻两版的实际清单算出新增 / 修改 / 删除，**没有手写变更说明**——
> 说明会和真实包漂移，而本节要求每个版本可 diff。当前版本缺快照、快照与 `packs/<code>.json`
> 不一致、文件名版本与清单不符，一律报错，不回落成空历史。升版本流程固定为：
> 归档旧版 → 改当前 JSON 的 `version` 与内容（必要时再归档当前版）。
> 平台行业包页版本列提供只读「版本历史」弹窗；它与企业侧
> `/api/admin/my-industry-pack/history` 严格分开：后者读审计日志回答「这家企业何时绑 / 升 / 换」，
> 前者读归档快照回答「包本身改了什么」。
>
> 守门：`industrypack/history_test.go`（三方真实包初始基线、两版结构化 diff、快照漂移 /
> 版本倒挂 / 无内容变化三种边界；分类默认封面 `iconAssetId` 的新增 / 变更 / 移除同样进 diff）
> 与 `handler/industry_pack_version_history_test.go`
> （平台路由与 JSON 信封）；新接口进 `runAPIFlow`，OpenAPI 同步到 168 paths。

### 9.2 升级流程（P2）

```text
运营看到“可升级”
  → 打开 diff：新增/修改/删除/冲突
  → 冲突项显示“客户已改”
  → 选择“保留客户值 / 采用新默认”
  → 确认应用
  → 写 override / 更新 version / 审计
```

硬约束：

- 不做自动升级。
- 不做“静默补默认值”。
- 不做“部署新版本即改所有租户”。
- 升级失败不改变现网，保留旧版本与旧数据。

> 已落地（2026-12-15，最小闭环）：不使用 override 表，改为基线快照比较（见 §3.3
> 落地注记）；升级幂等（同版本再次调用直接参数错误）；不改分类名称/排序/启停，
> 只补新版本新增分类；成功后递增 `home_layouts.config_version` 并记审计
> `company.pack_upgrade`。逐项冲突选择（保留客户值 / 采用新默认）也已落地：
> `adoptFields` 白名单只认本次 `kept` 里的字段，非法字段整单拒绝。
>
> 2026-12-15 补充：升级前先调 `POST .../industry-pack/preview` 拉只读差异，
> 弹窗展示「将更新 / 冲突项（客户已改，默认保留当前值）/ 新增分类 / 客户删改的分类（不复活）」，
> 确认后才调 `.../upgrade`；预览与升级共用 `resolvePackUpgrade`，两边清单一致由
> `TestPreviewIndustryPackUpgradeKeepsPlanInSyncWithApply` 守门。
>
> 2026-12-15 再补（逐项冲突选择落地）：弹窗冲突项每行提供「保留当前值（默认）/ 采用新版本」
> 单选，确认升级时把选「采用新版本」的字段作为 `adoptFields` 提交；后端 `adoptConflicts`
> 只认本次计划 `kept` 里的字段（未知 / 非冲突 / 空字段名整单拒绝，不做半截采用），被采用的
> 项从 `kept` 挪到 `applied` 并按新默认值落库（含 `brandColorId` 采用 nil → 落库 NULL，
> 仅冲突项被采用时同样 `config_version + 1`），审计 Detail 记 `adoptFields`。守门：
> `TestUpgradeIndustryPackAdoptsChosenConflicts`（全选四类类型 + 审计 + config_version）、
> `TestUpgradeIndustryPackAdoptsPartialConflicts`（部分采用其余保留）、
> `TestUpgradeIndustryPackRejectsBadAdoptFields`（非法字段整单拒绝且拒绝后仍可正常升级）；
> 前端 `Companies.spec.ts` 钉住默认 `adoptFields=[]`、选「采用新版本」提交 `['achievementTitle']`、
> 关闭再打开选择复位。

## 10. 守门与验收

### 10.1 包清单校验

`industrypack_test.go` 至少覆盖：

- `code` 唯一、非空、只含小写字母/数字/连字符。
- `version` 合法 semver。
- `styleId` 在 `mptemplate` 中存在；`brandColorId` 合法。
- `categories` 非空、名称唯一、排序稳定。
- `assets.iconKeywords` 的每个标签在素材库**图标分类**里真实存在（按分类校验，不是全库并集：
  并集会让「把图标标签写进封面/海报」这种错配通过校验，而运行时一条都查不到）。
- `features` 在授权特性白名单中存在。
- `fields`（P2）只引用已注册字段类型与合法键。
- 每个包都能 materialize 成合法 `HomeLayout` + 分类清单。

### 10.2 后端测试

- 选包开通：分类、外观、标题、包绑定全部写对。
- 包 code 不存在：返回参数错误，不创建企业。
- 包依赖功能未授权：拒绝开通，错误信息可读。
- 包应用失败：企业回滚，不留下半套数据。
- 不选包：现有行为逐字不变（分类模板仍 best-effort）。
- `seedCategories=false` + 选包：分类仍按包写入；语义要在接口文档写清。
- 审计动作写入且中文名对账通过。

### 10.3 前端测试

- 开通弹窗：选包后预览更新；切回“不选包”后分类勾选框恢复。
- 未授权包禁选并显示原因。
- 企业列表显示包名/版本/“自定义”。
- 行业包页只读详情不报错；空列表有说明。

### 10.4 迁移与契约

- 新迁移编号 `0080`（`0079` 已用于「首页模块级开关与名片卡字段显隐」）；`0001_init.sql` 同步，列顺序与 MySQL `ALTER` 一致。
- `baseline_fidelity_test.go` 的历史增量数同步更新。
- `docs/openapi.yaml` 新增路由与字段。
- `ACTION_LABELS` 新增审计动作中文名。
- `model/migrations_guard_test.go` 的表名扫描不能被注释里的 `ALTER TABLE` 误伤。

### 10.5 反向验证

至少做三条：

1. 去掉包分类写入 → 开通测试红。
2. 包应用失败仍提交事务 → 回滚测试红。
3. 端上读取 `industryPackCode` 做分支 → 静态守门红（如果加这条约束）。

## 11. 建议的第一批包

### 11.1 工程机电（建议第一个）

理由（历史背景）：工程包立项时，`cattemplate` 的默认 8 类（居住住宅 / 政务办公 / 医院、学校 / 商业、酒店 / 公共交通 / 生产制造 / 仓储物流 / 私人住宅）正是工程机电项目的主要场景，和工程机电最接近，改造成本最低，能最快验证“包”的完整链路，所以工程包直接沿用了这 8 类。

> 现状（2026-12-17 起）：`cattemplate` 的默认 8 类已改为跨行业通用骨架（代表案例 / 核心业务 / 服务客户 / 团队实力 / 资质荣誉 / 合作品牌 / 服务网络 / 客户评价），服务「不选行业包」的新企业。工程机电包**保留**上述建筑场景 8 类不动，两处名单各自独立、不再要求一致（见 `pack_alignment_test.go`）。工程包的建筑分类与其封面素材绑定，不随通用模板变更。

- 外观：`ink` + `brand-ocean`
- 分类：沿用并微调现有 8 类
- 文案：公司简介 / 经典业绩 / 业务服务
- 素材标签：工程、设备、厂房、工地
- 流程：访客留资开、承诺 3 天

> 已落地（2026-12-15）：首发包 `categories` 与 `cattemplate.Default()` 逐项相同（8 类，名称 + 排序），由 `industrypack/pack_alignment_test.go` 的 `TestEngineeringPackCategoriesMatchTemplate` 守门；演示租户（朗汇机电）绑定该包（`demoseed.DemoIndustryPackCode`）并从包取分类骨架、补写绑定三列，素材选择器的「本行业常用图标」因此在演示租户可见。演示的 8 张分类图标、10 个案例锚点与版式特调不变。
>
> 2026-12-15 补充：包内容（文案 / 流程 / 素材 / 看板预置）随清单全量下发并在行业包页、开通预览展示；工程机电包给出与端上回落不同的文案（企业简介 / 工程业绩 / 业务范围 / 获取工程报价）与留资承诺 3 天，让「选包」与「不选包」首次产生可见差异（`TestEngineeringPackDiffersFromBuiltinDefaults` 守门）。外观仍保持 `default` 免费组合：非默认风格与品牌色系都需 `mp_template_advanced`，首发包不能把未授权租户挡在门外。

### 11.2 制造业经销商（第二个）

- 分类：经销商、工程项目、售后网点、设备维保
- 字段（P2）：所属区域、代理级别、服务半径、售后电话
- 素材标签：工厂、设备、交付、售后
- 看板（P3）：区域覆盖、经销商分享率

> 2026-12-15 已落地为第二个内置包 `manufacturing-dealer` v1.0.0：分类 4 条、文案
> 「企业简介 / 交付案例 / 产品与代理 / 获取经销报价」、留资承诺 2 天、推荐图标
> 工厂/设备/交付/售后、看板预置 region/dealerLevel 与 shareRate/leadCount；
> 外观保持 `default + null` 免费组合（`TestShippedPacksUseFreeCombo` 守门），
> 2026-12-16 补充：`fields` 已落地三条——`dealerLevel`（单选，企业）、
> `serviceRegion`（多选，企业）、`maintenanceDue`（日期，员工）；与看板维度 `dealerLevel`
> 对应。开通 / 绑包 / 换包 / 升级都按 key 幂等补定义，客户改名不会被包覆盖
> （`TestDealerPackFields`、`TestOpenCompanyWithPackMaterializesFields`、
> `TestPackFieldMaterializationKeepsCustomerEdits` 守门）。该包同时用于验证「换包」链路。

### 11.3 零售门店（第三个）

- 分类：门店、新品、活动、会员服务
- 字段（P2）：门店名称、商圈、店长、营业时间
- 素材标签：新品、促销、节日、门店活动
- 看板（P3）：门店分享排行、活动海报使用率

> 2026-12-15 已落地为第三个内置包 `retail-store` v1.0.0：分类 4 条（门店/新品/活动/
> 会员服务）、文案「品牌简介 / 门店与新品 / 门店服务 / 预约到店」、留资承诺 1 天、
> 推荐图标关键词 门店/零售/购物/活动（均为图标分类里实际存在的标签）、看板预置
> region/storeType 与 shareRate/posterRate；外观保持 `default + null` 免费组合，
> `fields` 仍为空（P2 字段验证集中在制造业经销商包，零售包不重复声明）。
> `TestRetailPackShape` 守门（分类名单与顺序、
> 标题与端上回落有差异、有推荐图标、承诺天数 > 0）。

商协会包放后面，因为它依赖会员名录/活动系统，不宜作为第一个验证包。

### 11.4 第二批扩展包（2026-12-16）

为覆盖更多行业场景，在三个首发包之外补充 5 个内置包（`packs/` 与 `packs/history/`
同步 1.0.0 快照），全部 `stable`、`default + null` 免费外观组合、`features: []`；
字段在开通 / 首绑 / 换包 / 升级时按 key 幂等物化，客户可改；分类 / 标题 / 字段 /
看板维度与卡片 / 素材关键词由 `TestExpandedPacksShape` 守门。

| 包 | code | 分类骨架 | 字段（默认 company 级） | 看板维度 / 卡片 | 素材关键词（icon / cover / poster） | 留资承诺 |
|---|---|---|---|---|---|---|
| 教育培训 | `education-training` | 课程体系 / 师资团队 / 学员风采 / 招生动态 | region 所在区域、courseType 课程类型、classMode 授课方式 | region+courseType / shareRate+leadCount | 教育/培训/校园/授课 · 专业/科技 · 营销/活力 | 1 天 |
| 医疗健康 | `medical-health` | 诊疗科室 / 专家团队 / 特色诊疗 / 康复案例 / 设备环境 | region 所在区域、department 主要科室、institutionType 机构类型 | region+department / shareRate+leadCount | 医疗/卫生/护理/检测 · 民生/健康 · 民生/健康 | 1 天 |
| 房产中介 | `real-estate-agency` | 二手房源 / 新房楼盘 / 租赁房源 / 成交案例 | region 所在区域、propertyType 主营类型、propertyArea 主营板块（text） | region+propertyType / shareRate+posterRate | 住宅/商铺/写字楼/签约 · 高端/尊贵 · 高端/尊贵 | 2 天 |
| 汽车服务 | `auto-service` | 整车销售 / 维修保养 / 美容改装 / 道路救援 / 客户案例 | region 所在区域、serviceType 主营服务、mainBrand 主营品牌（text） | region+serviceType / shareRate+leadCount | 汽车/车行/维修/保养 · 营销/活力 · 营销/活力 | 1 天 |
| 生活服务 | `life-service` | 家庭保洁 / 维修安装 / 清洗养护 / 搬家收纳 | region 所在区域、serviceType 主营服务、serviceMode 服务方式 | region+serviceType / shareRate+leadCount | 上门/保洁/维修/养护 · 生活/美学 · 生活/美学 | 1 天 |

> 文案（introTitle / achievementTitle / serviceTitle / leadEntryTitle）：教育培训
> 机构简介/教学成果/课程服务/预约试听；医疗健康 机构简介/特色项目/诊疗服务/预约咨询；
> 房产中介 门店简介/精选房源/置业服务/预约看房；汽车服务 门店简介/服务案例/汽车服务/预约服务；
> 生活服务 服务简介/服务案例/服务项目/预约上门。四类标题均与端上回落文案不同
> （`TestExpandedPacksShape` 守门）。看板卡片均沿用既有白名单
> （`shareRate`/`leadCount`/`posterRate`）。

### 11.5 分类默认封面素材（2026-12-17）

行业包可以为每条分类声明默认封面图，开通 / 绑包 / 换包 / 升级时自动复制成租户自己的图，
让新建分类开箱就有可用的业绩分类封面；全部可选、老包不声明也照常工作。

- **清单字段**：`Category.IconAssetID`（JSON `iconAssetId`，`omitempty`，可选）。校验
  `validateCategories`：非空时必须能在 `internal/assets` 内嵌素材库 `assets.Find` 找到，
  且素材分类必须为 `icon`（封面 / 海报素材不能冒充分类图标）；不存在或分类不符整包拒绝。
- **内置包**：12 个内置包（首批 3 + 第二批 5 + 第三批 4，见 §11.4 / §11.7）每条分类都声明
  真实 icon 素材并同步 `packs/history/*--1.0.0.json`；首批 8 包后又因模块变体全升到 1.1.0，
  各存 `...--1.1.0.json`（见 §11.6）；随后因默认封面优化全升到 1.2.0，各存 `...--1.2.0.json`
  （见下方 1.2.0 段）。第三批 4 包发布即成套，只留 1.0.0 一份快照。
  `TestEveryPackCategoryDeclaresDefaultIcon` 守门。
- **复制方式**：`packCategoryDefaultIcon` 复用 `adoptLibraryAsset`，取平台存储实例把素材
  写入 `p/library/<素材ID>.<ext>`（平台作用域，`ScopePlatform` / companyID=0），刷新 CDN 并
  返回与该键一致的 URL。与后台「素材采用」完全同键同 URL，不热链 `/api/assets/file/`。
  复制 / 存储解析 / CDN 刷新任一步失败都返回错误，由调用方事务整体回滚（fail-closed）。
- **写入规则**（`packCategoryDefaultIcon` / `applyPackCategoryIconFills`）：
  - 开通选包：新建的每条分类都写默认封面；
  - 首次绑定 / 换包 / 升级：本次新增分类（`addedCategories`）建行时带默认封面；
  - 已有同名分类：仅当现网 `icon = '' OR icon IS NULL` 时补，且同名行目标仅为空的行；
    客户设过 / 换过的封面绝不覆盖，客户自建分类不动；补上的分类名记
    `filledCategoryIcons`（按包内分类顺序）；
  - 换包：旧包独有分类（含空图）原样保留，只给目标包新增分类带默认封面；
  - 不选包的老路径不写图，模板分类仍保持空封面。
- **快照边界**：`BuildSnapshot` 仍只记分类 `Name / Sort`，不记 `iconAssetId`——默认图只是
  首次落地时的物料，不参与升级 diff，客户换过的图不会被当「未改默认」覆盖；旧快照兼容。
- **出参与审计**：`packUpgradePreview` / `packUpgradeOutcome`（返回 `IndustryPackApplyResult`
  形状）均含 `filledCategoryIcons`，始终数组不省略；升级 / 绑包 / 换包审计 Detail
  记 `filledCategoryIcons`。开通是全部新建分类，本就没有「补空图」名单，
  `company.create_with_pack` 审计只记包 code / 版本，不记 `filledCategoryIcons`。
- **存量企业回填**：默认封面是包发布后补声明的，同版本升级按设计拒绝、换包必须换包，
  已开通企业不会自动拿到这些图。补一条命令行回填（与字段回填同款）：
  `go run ./cmd/packiconbackfill plan --dsn DSN [--company N]` 只读盘点，
  `apply --dsn DSN [--company N] [--dry-run] [--yes]` 才写库（不带 `--yes` 拒绝执行）。
  只补「当前包声明了默认封面且企业同名分类 Icon 为空」的行；同名多行只要有一行有图就整名
  跳过；客户自建 / 旧包独有分类不动；未绑定或包已不在当前版本的企业跳过并说明。
  每家一个事务，写系统审计 `company.pack_icon_backfill`，Detail 记包 code / 版本 /
  **实际更新到的**分类名（SQL 条件更新影响 0 行则不记成功）。回填写出的 URL 与后台素材采用
  同键同路径；主存储 / CDN 档案不可用时直接失败，不悄悄降级到错误路径。用户可重跑，
  第二遍盘点为「已齐」且不写库。守门：`pack_icon_backfill_test.go` 与
  `cmd/packiconbackfill/main_test.go`（写库必须显式 `--yes`）。
- **前端**：`IndustryPackCategory` 增 `iconAssetId?: string`；`IndustryPackApplyResult` /
  `IndustryPackUpgradePreview` 增 `filledCategoryIcons: string[]`。升级与换包预览弹窗在
  名单非空时展示「补默认封面（原封面为空的已有分类，客户已设图不覆盖）」；应用成功提示
  含「补默认封面 N 个」。
- **1.2.0 默认封面优化（2026-12-17）**：1.1.0 的 38 个分类虽然都配了 clean 风格 icon，
  但 clean 变体内部有蓝 / 蓝紫 / 青绿多种主色，汽车服务、教育培训、医疗健康、零售门店
  包内明显混色；另有 3 处语义不贴切。按 §9.1「修改已有默认值 → minor」全部升到 1.2.0：
  - **语义修正**：生活服务「家庭保洁」`icon-trash-2` → `icon-spray-can-warm`（环卫清运 → 喷壶）；
    房产中介「租赁房源」`icon-bed-double` → `icon-lock-gold`（酒店客房 → 门锁/入住）；
    医疗健康「设备环境」`icon-building-2` → `icon-activity-soft`（泛楼宇 → 监护/运行）。
  - **包内统一配色族**：汽车服务与房产中介用 `-gold`，生活服务用 `-warm`，教育培训、
    医疗健康、零售门店用 `-soft`；工程机电（8 蓝）与制造业经销商（4 蓝紫）原本已统一，
    保持 clean 基础 id 不动。每包内部只允许同一后缀，不允许「部分换、部分留」。
  - **边界**：只改包清单声明；不回写已有企业图。客户换过的图仍不动，新开通 / 空图补齐
    才用新素材；已开企业想要统一新封面需走显式升级 + 采用，或 `packiconbackfill` 只补空图。
    工程机电、制造业经销商 1.2.0 仅版本号变更，无分类 diff。
  - **守门**：`TestShippedPackDefaultIconsOptimized` 逐分类钉住 38 条 id + 包内配色后缀 +
    素材存在且为 icon；`TestHistoryDiffIncludesOptimizedCategoryIcons` 钉住 6 包共 26 条封面 diff
    与 3 处语义修正文案。反向验证把家庭保洁改回 `icon-trash-2`，守门变红后还原。
- **版本历史**：`diffCategories` 把 `iconAssetId` 作为「分类默认封面」差异项纳入包版本历史，
  新增 / 变更 / 移除都显示素材 ID；平台包详情的历史弹窗按 `changes` 通用渲染，无需改前端。
  历史版本随外观继续演进：首批 8 包 1.0.0 → 1.1.0（预设/变体）→ 1.2.0（封面优化）
  → 1.3.0（行业外观）；第三批 4 包 1.0.0 → 1.1.0（行业外观，见 §11.8）。
  守门 `TestHistoryDiffIncludesDefaultCategoryIcons`（含两版都无图时不产生噪音变更）与
  `TestHistoryDiffIncludesOptimizedCategoryIcons`（1.2.0 封面 diff 与 26 条计数）。
- **守门测试**：后端 `TestOpenCompanyWithPackAdoptsDefaultCategoryIcons`（开通每条分类带图、
  URL 为 `p/library/` 复制路径且文件真实可取）、`TestOpenCompanyWithoutPackLeavesCategoryIconsEmpty`、
  `TestBindIndustryPackFillsOnlyEmptyCategoryIcons`（只补空图、保留客户图与自建分类）、
  `TestUpgradeIndustryPackFillsEmptyIconAndAddsNewCategoryIcon`（预览与结果一致、空图补、
  新分类带图）、`TestSwitchIndustryPackAddsIconsWithoutTouchingOldOnes`（换包不动旧包图）、
  `TestOpenCompanyRollsBackWhenCategoryIconCopyFails`（复制失败开通回滚）、
  `TestPackCategoryDefaultIconRejectsBadInputs`（坏素材 / 非 icon / 无存储均报错）、
  `industrypack` 校验用例、`TestEveryPackCategoryDeclaresDefaultIcon` 与
  `TestShippedPackDefaultIconsOptimized`（优化清单 / 配色族守住，版本随包升版同步）；前端 `Companies.spec.ts`
  覆盖换包 / 升级预览展示与成功文案计数。OpenAPI 已同步这些字段与描述。

### 11.6 风格预设 / 模块变体（2026-12-17，8 包全覆盖）

风格系统 v2 的 `stylePresetId + variants` 能力已接线多个迭代，但此前 8 个包都不声明，
「包能表达风格差异」只停留在代码层。先两包试点、后扩到全部 8 个内置包，每包一个
差异化版式组合（2026-12-17 全覆盖）：

| 包 | 版本 | 预设 | 模块变体 | 复用族 / 意图 |
|---|---|---|---|---|
| 零售门店 `retail-store` | 1.0.0 → **1.1.0** | `compat-default` | `achievements=grid`、`services=icon-grid` | ink · 密集卡片 + 紧凑图标墙 |
| 医疗健康 `medical-health` | 1.0.0 → **1.1.0** | `compat-default` | `hero=sidebar`、`achievements=featured` | teal · 左侧色块 + 阴影大卡 |
| 工程机电 `engineering-electrical` | 1.0.0 → **1.1.0** | `compat-default` | `hero=badge`、`profile=split` | ink · 工牌单栏 + 两栏简介 |
| 制造业经销商 `manufacturing-dealer` | 1.0.0 → **1.1.0** | `compat-default` | `profile=cover`、`services=list` | warm · 居中大封面 + 放宽列表 |
| 教育培训 `education-training` | 1.0.0 → **1.1.0** | `compat-default` | `profile=compact`、`services=cards` | teal · 左图右文 + 阴影服务卡 |
| 房产中介 `real-estate-agency` | 1.0.0 → **1.1.0** | `compat-default` | `hero=portrait`、`achievements=horizontal` | warm · 竖版居中 + 单列横向 |
| 汽车服务 `auto-service` | 1.0.0 → **1.1.0** | `compat-default` | `profile=compact`、`achievements=featured` | teal · 左图右文 + 阴影大卡 |
| 生活服务 `life-service` | 1.0.0 → **1.1.0** | `compat-default` | `hero=badge`、`services=icon-grid` | ink · 工牌单栏 + 紧凑图标墙 |

- 预设体系目前只有 4 个兼容预设（Variants 为空），所以 `compat-default` 表达的是
  「沿用标准均衡基线」；真正的版式差异来自包在 `appearance.variants` 里的模块覆盖。
  每个取值都在 `stylepreset` 白名单内，复用已真机验收过的 `.wc-style-*` 版式，
  **不新造 CSS、不改色值**；当时的 `styleId=default` + `brandColorId=null` 免费组合
  已于同日解除收费限制后升级为按行业配置（见 §11.8），但版式差异仍只来自 `appearance.variants`。
- **包内同族、包间两两不同**：每个包的非 default 变体复用同一个现有风格族
  （ink/warm/teal，见 `stylepreset` 的 `reuse` 映射），版式才协调；8 个组合互不重复，
  使「让行业包有差异」落到实处。`lead` 只有 default，不承载版式差异。
- 按 §9.1「修改已有默认值 → minor」升到 1.1.0：1.0.0 快照原样归档为
  `packs/history/<code>--1.0.0.json`，新清单另存 `...--1.1.0.json`。老企业不会因为
  部署新二进制被静默改版式，仍走显式预览 + 升级；包版本历史能看到
  「风格预设 / 模块变体」的真实 diff。**随后 1.2.0 只动分类默认封面（见 §11.5），
  模块变体与预设不变**，历史里变体 diff 仍在 1.1.0 那条。
- 守门：`TestShippedPackVariantPilot`（全 8 包的精确有效组合 + 包间组合不重复 +
  包内同族 + 白名单合法，任一包漏配/错配/多配都变红）、
  `TestPilotPacksVariantDiffInHistory`（8 包 1.0.0 → 1.1.0 的历史 diff 含预设与变体；
  该测试改读 1.1.0 条目；当前版已升到 1.3.0）。
  业务实体键守门新增**按路径**的窄例外：只有 `appearance.variants` 下、且是真实模块 id
  的模块键（achievements / services / hero / profile）才放行，其它位置出现同名键照旧判红。
- **未闭环**：`.mv-*` 的真机观感验收仍需发小程序版（见 `docs/real-device-acceptance.md`
  T61+）；本环境只保证数据链路、白名单与静态样式对账，不等于视觉验收通过。

### 11.7 第三批扩展包：物流 / IT / 能源 / 安防（2026-12-17）

在自有行业包覆盖上再补 4 个内置包，发布时均 `stable`、`default + null` 免费外观组合（后于 1.1.0 按行业配置外观，见 §11.8）、
`features: []`，与首批 8 包的行业零重叠。这一批是**全新发布**，从 `1.0.0` 起：
因默认封面与模块变体在发布时已成套配好，1.0.0 之后只追加了 1.1.0 行业外观这一版，
`packs/history/<code>--1.0.0.json` 一份快照即到位（与当前清单逐字节一致）。
模块变体同样在发布时声明，包内同族、12 包两两不同。

| 包 | code | 分类骨架 | 字段（默认 company 级单选） | 看板维度 / 卡片 | 默认封面配色族 | 素材关键词（icon / cover / poster） | 模块变体（复用族） |
|---|---|---|---|---|---|---|---|
| 物流快递 | `logistics-express` | 仓储配送 / 干线运输 / 冷链冷藏 / 集装箱货运 / 装卸搬运 | region 所在区域、logisticsType 主营物流、serviceScope 服务范围 | region+logisticsType / shareRate+leadCount | `-gold` | 物流/配送/仓储/冷链 · 科技/光影流动 · 简约清晰 | hero=badge + achievements=grid（ink） |
| IT科技 | `it-tech` | 软件研发 / 芯片半导体 / 数据服务 / 机房运维 / 智能网络 | region 所在区域、techDomain 技术领域、serviceMode 服务模式 | region+techDomain / shareRate+leadCount | `-soft` | 科技/数据/网络/智能 · 科技/skyline · 科技 | hero=sidebar + services=cards（teal） |
| 能源环保 | `energy-environment` | 电力工程 / 光伏太阳能 / 风力发电 / 水务水利 / 环保节能 | region 所在区域、energyType 主营能源、projectScale 项目规模 | region+energyType / shareRate+leadCount | `-warm` | 能源/电力/环保/光伏 · 温暖自然 · 柔美清新 | hero=portrait + services=list（warm） |
| 安防消防 | `security-fire` | 视频监控 / 消防设备 / 应急警报 / 门禁锁护 / 安防保障 | region 所在区域、securityType 主营安防、serviceScene 服务场景 | region+securityType / shareRate+leadCount | `-soft` | 安防/消防/监控/防护 · 高端/专业 · 高端 | profile=split + achievements=grid（ink） |

> 文案（introTitle / achievementTitle / serviceTitle / leadEntryTitle）：物流快递
> 物流服务/运输案例/主营业务/立即寄件；IT科技 技术实力/项目案例/技术能力/预约演示；
> 能源环保 绿色能源/工程业绩/业务领域/项目咨询；安防消防 安全防护/工程案例/防护方案/预约勘察。
> 四类标题均与端上回落不同。

- **推荐素材区分度**：四包的封面+海报关键词命中集合与首批 8 包两两不同，
  `TestAllPacksRecommendDistinctStyles` 遍历全部 12 包守住「按行业配风格词 → 推荐位不空且拉开差异」。
- **守门**：`TestThirdBatchPacksShape`（分类 / 字段 / 看板 / 素材关键词 / 默认封面配色族 /
  模块变体 / 标题 / 留资逐项钉死）；`TestShippedPackDefaultIconsOptimized` 与
  `TestShippedPackVariantPilot` 的版本断言改为**逐包**（随外观升版同步到 1.3.0 / 1.1.0），清单都扩到 12 包；
  `TestHistoryEmbeddedBaseline` 版本快照数按包区分（老包三版 / 新包一版）。
  新增包自动继承「维度落字段 / 标签存在性 / 免费组合 / 无演示租户字样 / 分类默认封面」等通用守门。


### 11.8 内置模板免费化与 12 包行业外观（2026-12-17）

**收费口径**：`internal/mptemplate` 中 4 款布局风格与 10 款品牌配色全部 `Advanced=false`，
内置组合一律基础可用：不置灰、不因授权回落 `default`、不再要求 `mp_template_advanced`。
`Template.Advanced`、授权 gate 与包出参里的 `advancedAppearance` 只作为**未来增值模板**的通用机制保留，
对当前内置款恒为 false；未知 id 仍由 `IsValidCombo` 拒绝，不靠收费 gate 兜底。

**按行业落地**：内置 4 风格 + 10 配色已经够用，差异改由行业包声明 `appearance.styleId`、
`stylePresetId`、`brandColorId` 与 `bgGradientStrength` 表达。映射如下（`stylePresetId` 与 `styleId` 必须同族）：

| 包 | 版本 | styleId | stylePresetId | brandColorId | 主色浓度 |
|---|---|---|---|---|---|
| 汽车服务 `auto-service` | 1.3.0 → **1.4.0** | `teal` | `compat-teal` | `brand-amber` | 90 |
| 教育培训 `education-training` | 1.3.0 → **1.4.0** | `teal` | `compat-teal` | `brand-violet` | 85 |
| 医疗健康 `medical-health` | 1.3.0 → **1.4.0** | `teal` | `compat-teal` | `brand-forest` | 90 |
| 工程机电 `engineering-electrical` | 1.3.0 → **1.4.0** | `ink` | `compat-ink` | `brand-indigo` | 100 |
| 物流快递 `logistics-express` | 1.1.0 → **1.2.0** | `ink` | `compat-ink` | `brand-ocean` | 95 |
| 安防消防 `security-fire` | 1.1.0 → **1.2.0** | `ink` | `compat-ink` | `brand-scarlet` | 100 |
| 生活服务 `life-service` | 1.3.0 → **1.4.0** | `ink` | `compat-ink` | `brand-coral` | 90 |
| 零售门店 `retail-store` | 1.3.0 → **1.4.0** | `ink` | `compat-ink` | `brand-magenta` | 95 |
| IT科技 `it-tech` | 1.1.0 → **1.2.0** | `teal` | `compat-teal` | `brand-royal` | 95 |
| 能源环保 `energy-environment` | 1.1.0 → **1.2.0** | `warm` | `compat-warm` | `brand-forest` | 80 |
| 制造业经销商 `manufacturing-dealer` | 1.3.0 → **1.4.0** | `warm` | `compat-warm` | `brand-crimson` | 85 |
| 房产中介 `real-estate-agency` | 1.3.0 → **1.4.0** | `warm` | `compat-warm` | `brand-ocean` | 80 |

- **模块变体不变**：`appearance.variants` 与 §11.6 完全一致；预设只从 `compat-default`
  换成同族 `compat-*`，仍不含 Variants，视觉差异仍由模块覆盖表达。
- **主色浓度**：`appearance.bgGradientStrength` 取 0~100（100=原色），与
  `HomeLayout.bgGradientStrength` 同一列，只在无背景图时生效。密集 / 专业族接近原色
  （90~100），亲和族更柔和（80~85）；不声明时按端上缺省 100。开通 / 首绑 / 换包 /
  升级都按「客户没改过才采用」写入；老快照缺这一项时按缺省 100 判断，客户自己调过的值保留。
- **后台展示**：列表「风格模板」列左侧色块取 `mptemplate.PreviewPrimary`（指定品牌色取品牌色，
  否则风格默认色），文字为「中文风格名 / 中文配色名 · 浓度%」；展示名与色值都由后端下发，
  端上只回落 id，不另抄一份名称/色值表。展开区不再重复外观说明。
- **版本历史可追溯**：首批 8 包归档到 1.4.0（五版），第三批 4 包归档到 1.2.0（三版）。
  当前版 diff 是「主色浓度」，上一版是「外观风格 / 风格预设 / 品牌色」；老企业仍走显式
  预览 + 升级，客户改过的风格 / 配色 / 浓度保留，需 `adoptFields` 才采用新包默认。
- **守门**：`TestCrossProductComboAndAdvanced` 禁止任何内置款恢复 `Advanced=true`；
  `TestShippedPackAppearanceMapping` 与 `wantAppearance` 逐包钉住版本 / 风格 / 预设 / 配色 / 浓度；
  `TestHistoryDiffIncludesAppearanceChange` 钉住历史 diff；`TestPackUpgradeBgGradientStrength`
  钉住未改项采用、已改项保留与老快照兼容；`docs/openapi.yaml` 同步展示名、色块与浓度字段。
- **未闭环**：`.mv-*` 与新的整页风格 / 配色组合仍需真机观感验收
  （`docs/real-device-acceptance.md` T61+）。

## 12. 需要先拍板的四件事

1. **行业包必须选吗？**  
   建议不强制：保留“不选包 / 自定义”，否则特殊行业没有出口。

2. **开通后能不能换包？**  
   建议第一期不允许换包，只允许同包升级；换包是数据迁移项目，不是一次 PUT。

3. **自定义字段现在做还是 P2 做？**  
   已在 P2 做，结论仍是「不硬塞固定列」：三张独立表 + 类型白名单，行业包只补定义不改值。

4. **包清单放代码还是数据库？**  
   建议代码/嵌入 JSON，数据库只存租户绑定。后台不做包编辑器，避免动态模板带来注入与版本失控。

## 13. 最小可交付定义（P0 完成标准）

- 平台能看见两个内置行业包。
- 开通企业能选包，选完分类/外观/标题正确。
- 不选包的旧流程完全不变。
- 企业列表能看到包名和版本。
- 包校验、开通回滚、审计、OpenAPI、迁移 parity 全部有测试。
- 小程序不需要发版。

## 14. 风格系统演进：从 4 套模板到模块变体库

### 14.1 结论

**当前 4 套风格确实不足以承载未来几十个行业的差异化呈现，但不应该靠“一个行业一套整页模板”来补。**

现在 `mptemplate` 的本质是：

- 4 个整页布局族（default / ink / warm / teal）
- 每个风格对首页 4 个模块写一套 CSS
- 10 个品牌色叠加
- 加一款模板 = 改 `app.wxss` + 重新发小程序

这套做法的优点是稳定、可控、预览一致；缺点是**组合维度太少**：

- 只能换“整页性格”，不能单独换“名片卡用竖版、业绩用横滑、服务用列表”
- 行业差异往往只在 1–2 个模块，却要复制整套风格
- 行业包想表达“工程行业要项目资质、零售要门店活动”，风格层没有载体
- 每加一个行业预设就多一套 CSS + 预览图，数量线性膨胀

所以方向不是把 4 套变成 40 套，而是把“整页模板”拆成“令牌 + 模块变体 + 预设组合”。

> **第 0 期落地注记（2026-12-16）**：先落「合同层」，端上零改动、现有 44 组风格观感逐字不变。
> `backend/internal/stylepreset/` 定义模块变体枚举（hero/profile/achievements/services/lead）、
> 变体白名单与 4 个兼容预设（compat-default/ink/warm/teal，靠 `legacyStyleId` 映射旧风格，
> `variants` 为空 = 沿用旧版式）；全是纯数据 + 校验，不碰数据库、不改公开接口。
> `GET /api/admin/mp-style-presets` 只读下发变体枚举与预设清单，`data.enabled` 恒 false；
> 管理端行业包页做只读展示并标「规划中、暂不可选」，不提供选择/保存——避免接口变摆设，
> 又不制造「以为现在能选」的误导。守门：`stylepreset` 包白名单/兼容映射测试 +
> handler 只读测试 + runAPIFlow 三方 parity；反向验证（兼容映射漏一项 / enabled=true）均变红后还原。
>
> **第 1 期落地注记（2026-12-16）**：只落「读/下发管道 + 端上解析」，**不落视觉规则**，
> 端上 44 组风格观感逐字不变。迁移 `0084` 给 `home_layouts` 加 `layout_variants TEXT NOT NULL
> DEFAULT ''`（空串=沿用 style_id 兼容版式）；`stylepreset.ParseVariantMap` 是空/脏值统一回落
> 空 map 的唯一解析口，写库侧（第 2 期）与读库侧共用；公开 `GET /api/home-layout` 与后台 GET
> 下发已解析组合（`layoutVariants` 对象），后台 PUT 本期不接该字段。端上 `utils/theme.ts` 加
> `VARIANTS` 白名单 + `variantClass()`，首页把 `mv-hero--sidebar` 这类 class 挂到根节点并写入
> data，但 `app.wxss` 本期**刻意没有** `.mv-*` 规则——挂了也不改变视觉，是「端上先行、视觉后补」。
> 守门：`stylepreset` 解析单测 + 两条 GET 的管道测试（空/合法/脏/PUT 不冲掉）+ 端上白名单与
> Go 源码逐项对账 + 「app.wxss 无 .mv-*」零突变断言；反向验证（解析去掉白名单校验 /
> 端上白名单改一项 / app.wxss 注入 .mv-* / GET 漏解析）均变红后还原。
>
> **第 2 期落地注记（2026-12-16）**：视觉来自**复用现有 4 套风格的模块版式**，不是自创版式。
> 项目里没有变体设计稿，所以把 `.wc-style-<style>` 在对应模块的声明逐字复制成 `.mv-<module>--<variant>`
> （只换选择器前缀），不写 `--wc-*` token；颜色仍由 `styleId + brandColorId` 两轴决定。
> 白名单据此收敛为「有现成视觉」的变体：hero=badge/portrait/sidebar、profile=split/cover/compact、
> achievements=grid/horizontal/featured、services=icon-grid/list/cards，lead 只有 default
> （4 套风格在留资入口没有差异化 CSS）。`default` 不生成 class，语义为「该模块沿用全局 styleId」。
> 后台「风格模板」页签新增第 4 步逐模块选择；PUT `/api/admin/home-layout` 本期接受
> `layoutVariants`，按白名单校验，空对象清空覆盖，非法组合整单拒绝且不写库。
>
> 行业包侧：`Appearance` 新增 `stylePresetId` + `variants`（预设打底、覆盖项盖在上面），
> 合并口只有 `EffectiveVariants` 一处。开通首装 `applyPackLayout` 与快照 `BuildSnapshot`
> 共用这份有效值；升级 / 换包把变体当作一项参与基线快照比较，客户没改过才套用目标包，
> 改过的保留并可用 `adoptFields` 逐项改成采用新包。包清单接口同步下发两个字段。
> **首发包观感逐字不变的历史口径已被 1.1.0 取代**：2026-12-17 先两包试点、后扩到
> 全部 8 个内置包，每包一组差异化模块变体（都升到 1.1.0，1.0.0 快照原样留档），见 §11.6。
> 同日又因默认封面语义与包内配色统一全升到 1.2.0（只改 `iconAssetId`，模块变体不变），见 §11.5；
> 最后因内置模板全部免费化、按行业落地风格与配色升到 1.3.0 / 1.1.0，见 §11.8。
> 所有变体复用已真机验收的 `.wc-style-*` 版式，不新造 CSS / 不改色值。
> 守门：变体↔复用风格映射对账、`.mv-*` 声明与 `.wc-style-*` 逐字相等、PUT 白名单与空值口径、
> 包校验、开通库值与快照同源、升级计划变体比较。以上反向验证（注入坏实现）均变红后还原。
>
> **仍需外部闭环 / 后续期**：
> - `.mv-*` 的真机验收必须发小程序版，本环境无法闭环（见 `docs/real-device-acceptance.md` T61+）；
>   静态预览图仍按两轴出图，模块变体不叉乘出图。
> - 设计令牌（tokens）层仍未引入：不并存第二套色值真值，避免预设写一套色、WXSS 另一套色的漂移。
>
> 注意与 `mptemplate` 的边界：那个包答「整页布局族 + 品牌色系」，是**当前真正驱动小程序**的存储真值；
> `stylepreset` 答「每模块用哪个变体 + 一组令牌」，是**第 1 期才落地**的目标模型，二者不合并。

### 14.2 目标模型

```text
Design Tokens
  color / typography / spacing / density / radius / imagery

Module Variants
  hero-card:    standard | badge | portrait | sidebar | minimal
  profile:      stacked | split | cover | compact
  achievements: grid | horizontal | featured | list
  services:     grid | icon-grid | list | cards
  lead-cta:     inline | floating | bottom
  poster-entry: banner | card | hidden

Style Preset
  id + name + tokens + variants{hero, profile, achievements, services, ...}

Industry Pack
  stylePresetId + allowed variant overrides + content schema
```

关键变化：

- **Style Preset 不再等于一段 CSS**，而是一组“变体 ID + 令牌值”的数据。
- 端上渲染的是 `mv-hero--sidebar`、`mv-profile--split` 这样的**模块变体类**，不是 `.wc-style-ink .mp-card-area` 这种整页选择器。
- 新增行业预设通常只加一份 JSON，不加 CSS；只有新增“变体”才改代码、发版。
- 行业包可以指定 `stylePresetId`，也可以在允许范围内覆盖单个模块变体。

### 14.3 当前 4 套风格怎么处理

不要删除、不要改名、不要改视觉。把它们降级为 **兼容预设**：

```text
default  → 预设组合 A（现有视觉逐字不变）
ink      → 预设组合 B
warm     → 预设组合 C
teal     → 预设组合 D
```

做法：

1. 保留 `style_id` 的四个旧值，存量租户零变化。
2. 新增 `HomeLayout.layout_variants`（JSON，空 = 按旧 `style_id` 的兼容组合渲染）。
3. 旧 `wc-style-*` CSS 继续保留一个过渡期；新渲染路径优先读 `layout_variants`。
4. 新行业预设用新 id，例如 `industry-engineering`，只写组合 JSON，不写整页 CSS。
5. 迁移完成后再评估是否删除旧 `wc-style-*` 规则；不在第一期删。

这样既不动存量，又给行业包留出组合空间。

### 14.4 模块变体的边界

变体不是自由 CSS，而是**代码里实现好的有限枚举**：

- 每个模块最多 4–5 个变体，不开放任意 HTML/CSS。
- 变体只改结构、列数、对齐、密度、圆角、图片比例，不改变数据含义。
- 变体不能隐藏必填信息，不能把姓名/电话/二维码藏掉。
- 每个变体必须有后台预览、小程序快照测试、深浅色对比度测试。
- 新增变体 = 改代码 + 发版；这是刻意成本，不是限制。

按“5 个模块 × 4 个变体”估算，已经能组合出几十种行业表达，而不是几十套整页 CSS。实际数量以设计稿和真机验收为准，不在这里拍死。

### 14.5 数据与接口

`HomeLayout` 增加：

```sql
layout_variants TEXT NULL
  COMMENT '模块变体 JSON；空=按 style_id 的兼容组合渲染'
```

示例：

```json
{
  "hero": "sidebar",
  "profile": "split",
  "achievements": "horizontal",
  "services": "icon-grid",
  "lead": "inline"
}
```

接口：

- `GET /api/admin/mp-style-presets`：预设列表（旧 4 套 + 行业预设）。
- `PUT /api/employee/...` / 现有 `MpTheme` 保存：仍先只提交 `styleId/brandColorId`。
- 第二期再开放 `layoutVariants` 的单模块选择，不能第一期就让后台改任意 JSON。
- 小程序公开配置接口下发**已解析的变体 ID**，不下发“行业包”。

### 14.6 预览系统的影响

当前 `scripts/gen_theme_previews.py` 按“风格 × 色系”生成静态预览图。  
如果变成“几十个行业预设 × 10 色”，静态图数量会线性膨胀，构建和仓库都会变重。

建议：

- P1 先保留静态预览，只给“预设默认组合”出图，不给每个变体叉乘出图。
- 后台的“自定义模块变体”用**实时 HTML 预览**（同一套 token + variant CSS），不生成新 PNG。
- 静态图只作为预设封面；用户改动变体后，预览走实时渲染。
- 预览守门从“图片像素快照”改成“组合 JSON + CSS 类存在性 + 关键布局断言”。

> **实时预览落地（2026-12-16）**：`scripts/gen_theme_previews.py` 除静态出图外，还导出
> `frontend/src/assets/theme-previews/live-preview.json`（与静态图共用同一份 HTML 模板骨架）
> 与 `frontend/public/theme-previews/assets/`（15 个通用素材），并提供 `--live-only` 只导资源、
> `--check` 校验一致性。变体 CSS 从 `app.wxss` 的 `.mv-*` 原文转 px 导出，不另写第二套版式。
> 前端 `utils/themeLivePreview.ts` 在 iframe 里用同一套 token / 布局 / 变体规则拼 HTML：
> token 与布局读 `manifest`（`comboTokens` / `layouts`），变体规则读导出物，运行时只替换 6 个哨兵标记。
> 「风格模板」页预览区加「静态封面 / 实时变体」两档，选了非 default 变体自动切实时、切回 default
> 自动回封面，可手动切换对比。守门：`theme.spec.ts` 逐字对账导出 CSS 与 `app.wxss`、`--check`
> 判资源漂移、`themeLivePreview.spec.ts` 钉纯函数（标记替换干净 / 变体 class 稳定 / 无变体零突变）、
> `MpTheme.spec.ts` 钉两档切换与保存口径。仍是**同规则复刻示意，不是真机截图**，真机观感以 T61–T66 验收为准。

### 14.7 分期位置

建议把风格系统 v2 放在：

```text
P0 行业包内容/开通
  → P1 推荐素材/版本提示
  → P1.5 风格系统 v2（模块变体库 + 预设组合）
  → P2 通用字段 + 动态表单 + 升级 diff
  → P3 行业看板 + 合作伙伴包
```

原因：

- P0 先用现有 4 套风格验证“包能不能开通”，不把两件事绑死。
- P1.5 解决“行业包想表达但风格层没有载体”的问题。
- P2 的字段/表单是另一条独立轴，不应该和风格系统一起改。

### 14.8 一句话

**当前 4 套风格不是终局，但也不该被 40 套整页模板替代；正确方向是“少量模块变体 + 组合预设 + 行业包绑定”，让行业差异落在组合层，而不是 CSS 数量上。**
