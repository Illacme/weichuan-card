# 多租户自有存储 · 详细设计（第一阶段）

> **界面术语对照（2026-11-22 定）**：后台界面已把「存储档案」改称 **「文件存储」**，
> 把「分发档案」改称 **「CDN 分发」**。本文历史轮次里出现的「档案」是当时的用词；
> 读当前口径（§0.x）与界面时，一律按上面对照理解。代码标识（`storage_profiles`、
> `storageProfileId`、`/api/admin/storage-profiles`）不变，只是用户看到的中文名变了。
>
> **当前口径补充（2026-11-22）**：本地私有文件流 `/api/storage/file` 与
> `/api/employee/storage/file` 按对象键归属读盘：`t/<cid>/…` 只能读自己的、
> `p/…` 登录用户可读、历史裸键只放平台超管；调用方的企业 ID 只取鉴权上下文，
> 不认 query 的 `companyId`。`delivery_profiles.path_prefix` 是僵尸字段
> （唯一消费它的 `Resolver.PublicURL` 无生产调用方），已由迁移 0061 下线。
>
> **状态：部分实施。** 本文原为设计稿（2026-11-13 首版只做代码事实核查），
> 后续多轮已按 §4 分期推进，当前进度：
>
> | 已落地 | 轮次 / 落点 |
> | --- | --- |
> | 出参侧资源引用解析（9 条公开 GET + signHandler + 后台 R11–R15） | 第五十三、五十七轮 |
> | R1 按租户前缀反代可行性验证（36 项断言） | 第五十五轮，`tools/nginx-check/` |
> | nginx snippet 生成器（`nginxsnippet` + `cmd/nginx-snippets`） | 第五十六轮 |
> | 写入侧落带前缀裸键（W1–W7） | 第五十六轮 |
> | 迁移 0044 建 `tenant_storage_configs` + 模型进 `model.All()` | 第五十八轮 |
> | 生成器接真实配置表（`--dsn`，含对账同一来源） | 第五十八轮 |
>
> | **2026-11-13 当时尚未落地**（下表四项均已在后续轮次闭环，仅作历史记录） | 当时影响 |
> | --- | --- |
> | 配置写接口 + 后台界面（掩码 / 自检 / 审计，仅平台超管） | 目前表能读不能写：生产上只能手工 SQL 插入 |
> | 写入侧 `NormalizeRef` 收敛（③，必须一个 env 能回滚） | 落库形态仍是三种混存 |
> | `UploaderResolver` + 5 处注入（P2） | 上传仍走平台那一套存储，`--dsn` 生成的 snippet 暂无实际流量 |
> | 存量回填 P3 | 老数据仍是绝对 URL / `/uploads/` 形态 |
>
> **现状订正（2026-11-16）**：上表「尚未落地」与 §3.6 的「没有 re-key」都是首版设计当时的口径。配置写接口 / 后台界面、写入侧归一、`UploaderResolver` 注入、存量回填 P3 均已落地。
>
> **第七十五轮（2026-11-20）**：`tenant_storage_configs` 与 `server tenant-storage-rekey` 已随旧模型一并删除（产品未商用，不留兼容层）。文件存储凭据按产品决策明文入库、仅回显掩码，因此「业务 PII 必须在首次写入前定死密钥」的约束不变；这一层不做 re-key。下文凡提到旧表 / `TENANT_STORAGE_ROUTE` / `--source` 的段落均为历史记录，现行口径以 §0.1 为准。
>
> 文中所有文件路径、标识符与行号都来自对仓库的实读，不引用印象。
>
> 关联决策：`docs/commercial-readiness.md` 第五十二轮。方向由用户明确选定为
> **多租户各自用自己的存储（数据主权 / 产品能力）**，架构分叉由用户明确选定为
> **平台域名统一入口 + 按租户回源，客户自有域名留作未来可选开关**，
> 权限模型由用户明确拍板为 **只有平台超管代填，企业管理员不给这条权限**（见 §1.1）。

---

## 0.1 存储配置只剩一套模型（2026-11-20 定稿）

**唯一真值源**：`storage_profiles` + `delivery_profiles` + `storage_bindings`（迁移 0054）。
`storage_bindings.tenant_id = 0` 是全局默认，企业行覆盖它。运行时解析在
`internal/storageprofile`——`Resolver` 同时实现 `storage.Resolver`。

历史上并存过的另外两套配置已在第七十五轮收敛：

| 曾经的层 | 落点 | 结局 |
| --- | --- | --- |
| ① 平台级平铺 | 原为 `sys_setting` 的 `storage_*`，迁移 0059 后为 `storage_profiles` 的 `platform_primary` 系统自带配置 | **配置已搬进文件存储**：连接信息（驱动 / 端点 / 桶 / 凭据 / 基址 / 公开读）现在只有 `storage_profiles` 一处真值源；`sys_setting` 只保留 `platform_storage_profile_id` 指针与 `upload_dir` / `mirror_dir` 等部署期目录事实。启动期按该配置构造 `Resolver.SetPlatform`，服务 `p/` 平台对象与未单独指定存储的企业 |
| ② 按企业一套 | `tenant_storage_configs`（迁移 0044） | **已删除**：模型、handler、rekey 子命令、repository、前端弹窗、`TENANT_STORAGE_ROUTE` 开关、生成器 `--source=legacy` 全部移除；迁移 `0055` DROP 该表 |
| ③ 文件存储 / CDN 分发 + 绑定 | `storage_profiles` / `delivery_profiles` / `storage_bindings` | **唯一模型**：上传路由、出参 origin、配额判定、nginx snippet 生成、一键迁移全部只读这一套 |

### 为什么平台自身实例仍要单独存在

平台自己也需要一个桶，这不是历史包袱：

- 有一类对象键前缀写死了平台（`p/library/...` 素材采用、`p/wxacode/...` 小程序码），
  它们的 URL 由平台 nginx 的 `/uploads/` 回退段托管。键前缀与实例必须同源，
  写进客户桶会「字节在客户桶、URL 是平台域名」→ 取图 404。
- 它是**启动期一次**构造的进程级实例，运行期零查询；而 ② 是每个上传一次必查的
  表（`company_id` 上的一次必然落空）。删 ② 才是性能收益，删平台实例只有风险。
- 私有部署靠 `STORAGE_*` / `MINIO_*` / `OSS_*` 起服务的语义保留，但只作为
  **首次播种**：文件存储一旦生成，管理员在「文件存储」页改的连接信息才是真值源，重新启动
  不会再被环境变量或历史 `sys_setting` 覆盖（迁移 0059，见 §0.3）。

#### UI 命名：叫「主存储」，不叫「平台兜底」（2026-11-22 定）

这组配置的分组标签与所在标签页统一叫 **「主存储（启动配置）」**，不用「平台兜底」——后者会让管理员以为它是「出了事才用的备用配置」，从而忽略它其实是平台对象（`p/`）与无绑定企业的**唯一主落点**。「兜底」一词只留给真正退位的那一层：内置档案 `tenant_fallback`（界面「应急存储」），它才是云坏掉时的退路。

迁移 0059 后这个标签页只管**部署期目录事实**（`upload_dir` / `mirror_dir` / 总闸 / CDN / 配额）和指向配置的指针；驱动、桶、凭据、基址、公开读已统一到「存储与分发 → 文件存储」里的 `platform_primary` 行，见 §0.3。名字没变，职责收窄了——别再按旧口径去系统设置里找连接信息。

三者语义在界面上必须说得出来：① 是**平台自己那份连接信息 + 启动期目录**（可 local 可云，连接信息在文件存储、目录在启动配置）；② 「应急存储」是 `upload_dir` 那块可被绑定的本地退路盘——① 选 local 时两者是**同一块盘的两个名字**；③ 「备份存储」是 `mirror_dir` 的私有备份副本，只进不出、不可绑定。系统自带配置的详情与悬停提示必须点明目录继承自哪配置项（`upload_dir` / `mirror_dir`）且改后需重启，否则管理员会回到文件存储里找根本不存在的目录输入框。守门见 `Settings.spec.ts`、`StorageProfiles.spec.ts`、`StorageSettingsPanel.spec.ts` 的对应断言。

### 删除 ② 的直接收益

- 每个上传少一次「必然落空」的 `tenant_storage_configs` 查询（绝大多数企业没配过）；
- 少一层 `DynamicResolver → uploadroute.Resolver` 的链式判定，`storageprofile.Resolver`
  直接实现 `storage.Resolver`；
- 判定标准从两套并一套：以前「配额按旧表判、origin 按档案判」会得出自相矛盾的结论。

### 运行期性能（同轮优化）

- 档案快照的指纹检查从 **6 条聚合查询合并成 1 条**（`Resolver.fingerprint`）。
- 加了 `defaultFingerprintTTL = 700ms` 的节流：稳态下每个进程每秒最多查 1 次库。
  跨进程变更最多晚 TTL 生效（与既有「秒级最终一致」一致）；**本进程**写入时
  handler 调 `Touch()` 立即重载，所以「保存后立刻刷新」看到的永远是新值。
- 解析结果按快照缓存（`Snapshot.resolved`），同一请求里 `OriginFor` 与 `OwnerOf`
  各调一次时不再重复做版本运算。

### 改判定前必读

「谁在写对象」是这一层的唯一分叉依据，不是「谁配了域名」：

- `OriginFor(cid)` 回答出参该用哪个 origin，并回报 `handled`；
- `Diagnose(cid)` 是同一判定的诊断版（带原因），只服务 `/api/public/settings`；
  该接口无需登录，所以 reason 只用固定分类文案，原始域名与底层错误只进服务端日志；
- `OwnerOf(cid)` 回答配额与后台状态该不该按「自有桶」处理；
- `NginxTarget(cid, sp)` 给生成器用，与上传侧共用同一套 driver / endpoint /
  bucket / host_header 口径（含 scheme 剥离）。

**新功能一律只进档案这一层。**

---

## 0.2 本地镜像：两套不可删的本地落点（2026-11-21 定稿）

> 本节只讲**目录落点**。第三套内置档案 `platform_primary` 装的是平台连接信息，
> 不是一块新的本地盘，见 §0.3。别把「三套 builtin」误读成「三块本地目录」。

存储模型收敛到一套之后，还剩一个真实缺口：**云桶里只有一份字节**。桶被误删、
欠费清空、AK 泄露被人删对象，都意味着图片 / 视频永久消失，而数据库里只剩一堆键。

定稿的口径是「云仍是唯一主出参与写入目标，本地只做备份副本」：

| 落点 | 档案 | 目录 | 服务谁 |
| --- | --- | --- | --- |
| 租户退路 | `builtin` + `purpose=tenant_fallback` | `cfg.UploadDir`（系统设置「服务器上传目录」） | 没有绑定档案的企业；也是「云配置坏了还能上传」的退路 |
| 备份存储 | `builtin` + `purpose=platform_mirror` | `cfg.MirrorDir`（`MIRROR_DIR` / 系统设置「备份存储目录」） | 所有云对象的异步备份副本；**不参与任何读取与出参** |

两套都 `builtin=1`：不可删除、驱动不可改、目录不可单独编辑（跟随各自的配置项，
启动时 `EnsureBuiltinMirror` / `EnsureBuiltinLocal` 强制同步）。

### 为什么镜像不能放 `uploads/` 下

`r.Static("/uploads", cfg.UploadDir)` 是免鉴权静态服务。私有桶对象一旦回拉到
`uploads/` 里，任何人拿到键就能直连读——绕过签名与租户隔离。因此镜像必须是独立目录
（compose 里独立卷 `mirror_data`），只有运维与备份脚本能碰。

### 触发点与边界

- **后端见过字节的路径**：multipart 上传、素材采用、小程序码、下架占位图
  → 写入成功后 `scheduleMirror(cid, key)`，`safego.Run` 异步执行，失败只留痕 + 审计。
- **预签名直传**：后端从头到尾没见过字节，靠客户端上传成功后调
  `POST /api/admin/upload/thumb` 补缩略图时顺带触发回拉。前端不调该接口就**没有镜像**——
  这是已知边界，不是 bug。
- **源在本地盘**：`Copy` 直接返回（本地就是副本，再复制一份只会让磁盘翻倍）。
- **删除双清**：`POST /api/admin/storage/object/delete` 先清镜像、再删主对象；
  镜像清不掉整体中止，不留「主对象已删、备份还在」的半清状态。
- **开关**：平台总闸 `sys_setting.local_mirror_enabled`（即时生效）+ 企业列
  `company.local_mirror_enabled`（默认 0，逐家打开），两级相与。平台对象（`p/`）只受总闸。

### 出参不动（用户 2026-11-21 决策）

镜像只是备份，URL 仍指向云桶 / CDN。这意味着「切回本地」不是改一个开关就能完成：
需要另行把出参 origin 指到本地并确认副本完整。当前不做，写在这里是为了避免
把「有备份」误读成「可随时切回」。

## 0.3 主存储档案化（迁移 0059）

上一轮把平台连接信息留在 `sys_setting`，与档案页形成两套界面、两套校验、两套自检：
管理员在档案里把桶配好并自检通过，平台那份实例却可能还在用旧值，取图 404 而两边日志都没有错。
迁移 0059 把这件事一次切到位：**连接信息只有 `storage_profiles` 一处真值源**。

三套内置档案的分工现在是：

| 用途 | 装什么 | 谁能改 |
| --- | --- | --- |
| `platform_primary` | 平台自身连接信息：驱动 / 端点 / 桶 / 区域 / AK/SK / 基址 / HTTPS / 公开读；目录字段只是 `upload_dir` 的镜像 | 平台超管在档案页改，**保存即生效**（Resolver 按 version 现建平台实例，无需重启）；可复用档案自检。目录字段仍跟随 `upload_dir`，改目录需重启 |
| `tenant_fallback` | `upload_dir` 那块本地退路盘 | 只改展示名；驱动锁 local，目录跟随 `upload_dir` |
| `platform_mirror` | `mirror_dir` 那块私有备份盘 | 只改展示名；驱动锁 local，目录跟随 `mirror_dir` |

`sys_setting` 不再登记 `storage_driver` / `storage_endpoint` / `storage_bucket` /
`storage_access_key` / `storage_secret_key` / `storage_use_ssl` / `storage_region` /
`storage_public` / `upload_base_url`。只保留：

- `upload_dir` / `mirror_dir`：部署期目录事实，改后重启，由 `EnsureBuiltinLocal` /
  `EnsureBuiltinMirror` / `EnsureBuiltinPlatformPrimary` 单向同步到档案；
- `local_mirror_enabled`：镜像总闸；
- `platform_storage_profile_id`：由启动逻辑自动写入的指针，只用于排障时确认「平台实例用哪一套」，
  不需要也不应该手工改。

首次启动时 `EnsureBuiltinPlatformPrimary` 用当时的 `cfg`（环境变量 + 历史 `sys_setting`
overlay）播种一条 `builtin=true, purpose=platform_primary` 的档案。档案一旦存在，后续启动
**只读不覆盖**管理员改过的连接信息；环境变量不再是第二真值源，只是老部署的一次性播种入口。

注意：`storage_*` / `cdn_*` 这批旧 key 已从设置 registry 删除（`settings_test.go` 守门），
但**没有写迁移去物理删除库里已存在的行**——它们只是不再被读取。0059 迁移注释里
「档案一旦存在就由启动逻辑清理掉」是当时的计划，并未实现；不要据此以为库里已经没有
这些行，也不要把它当第二真值源恢复。

启动链固定为：migrate → `setting.Init` → `cfg.OverlayFromSettings` →
`ValidateMirrorDirs` → `EnsureBuiltinLocal` / `EnsureBuiltinMirror` /
`EnsureBuiltinPlatformPrimary` → `ApplyPlatformConfig` → `BuildPlatformUploader` →
`profiles.SetPlatform`。平台实例在启动期作为兜底构造，运行期由 `storageprofile.Resolver`
按 `platform_primary` 内置档案的 `version` **现建并整份原子替换**：改连接信息（驱动 /
桶 / 凭据 / 基址 / 公开读）保存即生效，无需重启；构造失败时保留上一份完整实例（上传器
与基址 / 公开读同份），避免「写在新桶、归一却用新基址」脱钩，同时避免每个请求都切实例。
目录类 `upload_dir` / `mirror_dir` 仍绑在静态路由与备份目录上，改完必须重启。

安全边界：`platform_primary` 不可删除、不可绑定给租户、不可作为迁移源或目标
（`validateBindingTargets` / `builtinProfileInvolved` 双守门）；前端绑定与迁移下拉同步过滤
`platform_primary` 与 `platform_mirror`。自检复用 `POST /api/admin/storage-profiles/:id/check`，
与真实上传共用 `buildUploader` 的构造口径，不需要第二套探测代码。回填工具
`cmd/storage-backfill` 也优先读这条档案，避免仍连到旧桶。

界面口径（第八十轮）：技术上正确不等于管理员看得懂。档案化之后
「主存储（启动配置）」标签只做三件事——顶部摘要卡先用一句话回答
**「图片 / 视频 / 小程序码存哪」**（本地盘给实际目录，云上给驱动 + 桶 + 端点 + 基址），
常用区只留 `upload_dir` / `mirror_dir` / `local_mirror_enabled` 三项，
CDN、配额与上传限制、临时链接时效折叠进「高级设置（通常不用改）」，
`?focus=<key>` 命中高级区时自动展开。`platform_storage_profile_id` 属于内部机制，
界面上不出现、也不能改：它由启动逻辑自动写入，暴露出来只会让管理员以为「这也要我填」。
`SettingRow` 的 `compact` 模式负责隐藏 key 文本、类型 tag 与运维徽标，
重启提示从「每行一个徽标」收敛为保存后一条常驻告警——信息没少，只是不再挡路。

## 0.4 平台自身 CDN 也收进分发档案（迁移 0060）

0059 只搬了**存储**连接信息，CDN 那组 `cdn_enabled` / `cdn_provider` /
`cdn_access_key_id` / `cdn_access_key_secret` / `cdn_resource_id` / `cdn_endpoint`
仍留在 `sys_setting`。它们与 `delivery_profiles` 的 provider / access_key / secret_key /
resource_id / endpoint 是**字段级重复**：同一家 CDN 的同一份凭据要填两遍，
改了一处另一处不动，两边都不报错——覆盖了图、边缘仍是旧的。迁移 0060 按同一纪律收口。

现在「谁的覆盖写用谁的凭据」只有三条：

| 对象 | 刷新凭据来自 | 生效时机 |
| --- | --- | --- |
| `/uploads/p/`（平台对象：素材采用、小程序码重生成） | `delivery_profiles` 里 `builtin=1, purpose=platform_primary` 的内置行 | 按该档案 version 现建刷新器，**保存即生效** |
| `/uploads/t/<cid>/`，该企业绑了分发档案 | 绑定的那套分发档案 | 逐请求解析，免重启 |
| `/uploads/t/<cid>/`，该企业没绑 | 同上，落到平台内置行（`Resolve` 继承全局 / 无绑定即平台） | 同第一行 |

`sys_setting` 只留 `platform_delivery_profile_id` 指针；**`cdn_enabled` 已取消**——
「不刷新」由厂商 `none` 表达，两个开关并存只会让人猜「关了开关但厂商还在，到底刷不刷」。
那六个 `cdn_*` 仅作为首次生成内置行时的种子（老部署在界面填过的凭据不能凭空丢失），
生成后立刻清理，运行期不再有第二处真值源。

**平台分发档案不承载域名**：平台对象的出参域名唯一真值源是
`storage_profiles` 里 `platform_primary` 的 `base_url`（`OriginFor` 对 `cid<=0`
直接回平台入口）。让分发档案也存一份域名，就会出现「存储档案改了基址、分发档案
还指着旧域名」的第二真值源，正是这一轮要消灭的东西。因此该行的 `domain` 允许为空、
界面上也不显示这一栏。

### 顺带修掉的串味：`p/` 不再借全局绑定

`TenantFromURLs` 只认 `/uploads/t/<cid>/`，平台对象返回 `0`，而 `Resolve(0)` 读的是
**「全局默认绑定」那一行**（`tenant_id=0`）。于是「给无绑定企业配的默认分发档案」
会顺带决定平台对象的刷新凭据：配错了，p/ 对象的覆盖写就报错或用别家账号刷，
而平台自己那份配置从头到尾没被读过。0060 起 `DynamicCDN.Refresh` 先按 URL 分两批：
`/uploads/p/` 一律用平台刷新器，其余才走绑定解析；混批时各走各的，任一边失败都浮出来
（仍然**不静默回退**——这是第七十六轮定下的纪律）。

### 边界

- 内置行不可删除（要停刷新请把厂商改成「不刷新」）、不可绑定给企业
  （`validateBindingTargets` 拒绝；前端绑定下拉同步过滤）；
- 驱动与凭据可改、可自检，复用 `POST /api/admin/delivery-profiles/:id/check`；
- 启动链在 0059 之后多两步：`EnsureBuiltinPlatformDelivery` → `ApplyPlatformDeliveryConfig`，
  刷新器随后由该档案构造；凭据不全只记一行日志、不启用刷新，绝不让服务起不来；
- 界面：CDN 刷新页与「主存储」面板都只读这份档案，凭据输入框只存在于
  「分发档案」标签；面板顶部的 CDN 状态与「改 CDN 刷新凭据」直达入口取代了原来的五个输入框。

## 0.5 产品化包装：从管理员视角重述这套模型（2026-11-22）

> 本节描述的「三张状态卡 + 全量外链」默认视图已被 §0.6 收敛为极简视图，保留下来的
> 事实源、字段说明与官方链接仍然有效；差异见 §0.6。

**问题**：0054–0060 把模型收拾对了，但页面仍在展示实现结构——三层关系挤在顶部一段导语里，
「默认就是本地配置」这个最重要的事实没被突出；接云的完整顺序、每个配置项去哪取值、
七家对象存储和五家 CDN 的控制台地址，全靠管理员自己搜索。用户原话：
「这个页面怎么还是这样复杂呢，管理员都完全搞不懂了啊」。

**做法（纯界面与文档，不改运行时语义）**：

- 模块默认页签改为新增的 `StorageOverview.vue`：三张状态卡直接回答
  「文件存在哪 / 访客怎么读到 / 谁在用这套」，再给三层架构图、三句话设计说明、
  五步配置流程（每步一键跳到对应页签）、全部第三方平台官方入口和名词解释。
- 新建 `frontend/src/utils/storageGuides.ts` 作为用户侧**唯一事实源**：架构叙事、默认事实、
  菜单 / 页签说明、配置项四段说明（功能 / 值来源 / 规则 / 坑）、以及每家平台的
  控制台 / 密钥 / 文档链接。表单按当前驱动或厂商自动显示对应那一家的入口，
  不再在页面里散落术语解释。
- 配置项说明复用既有 `FieldHelp` 组件（四段染色），每个输入框旁挂一个「?」；
  表格空状态给出明确下一步；侧栏菜单用原生 `title` 补一句人话说明。
- 面向管理员的完整手册落在 [`docs/storage-user-guide.md`](storage-user-guide.md)：
  默认配置、架构图、五步流程、菜单与配置项说明表、第三方地址总表、常见问题。

**链接口径**：只放厂商官方域名，逐个核对可达性（Cloudflare dash 对脚本返回 403、
浏览器正常）。CloudFront 文档用 `docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/`
（不是 `docs.aws.amazon.com/cloudfront/...`，后者 404）。S3 兼容厂商的服务地址只给示例，
明确标注以控制台显示为准、不带 `https://`。

**守门**：`storageGuides.spec.ts` 按平台逐个校验 label / 适用场景 / 凭据取法 / 官方链接数量与域名，
默认项（本地盘、不启用 CDN）必须**没有**外链；`StorageOverview.spec.ts` 守状态卡、三层架构、
五步跳转与所有外链的 `_blank` + `noopener`；`StorageProfiles.spec.ts` 守弹窗按驱动/厂商换链接、
字段帮助真渲染、空状态文案；`CdnRefresh.spec.ts` 的缺口断言收窄到「还缺…」那一段，
避免厂商说明里出现 AccessKey 就误红。

## 0.6 第二次收敛：把总览收回一屏，菜单改叫「存储与分发」（2026-11-22）

**问题**：§0.5 做的是**叠加**不是简化。总览首页默认铺开 39 个官方链接、五步长流程、
术语表和 S3 端点表，等于把一本手册摊在门口；用户原话：「你这是简化了吗，我怎么看着越来越复杂了呢」。
和上一轮「管理员都看不懂」是同一个病：**把「写全」当成「讲清楚」**。

**做法**：

- **总览默认视图只剩三样**：一句状态结论（`文件存在服务器本地磁盘，CDN 未启用`）、
  一张三层小图（访客 → CDN 可选 → 存储必有）、一个动作按钮（默认本地时是「我要接入云平台」，
  已接云时是「管理存储档案」）。流程、官方地址、名词解释全部收进默认折叠的「展开帮助」，
  由用户自己决定要不要读。
- **页签说明压成一行淡灰字**：信息保留，但不再每页挂一条蓝色横幅。
- **档案弹窗里的厂商小抄默认收起**：折叠条只显示厂商名 + 「不知道这几项去哪拿？」，
  点开才给适用场景、密钥取法与官方链接；「凭据明文入库」从大色块告警降级为表单脚注。
- **菜单与全仓文案统一改名**：`文件存储与分发` → **`存储与分发`**（菜单、路由 `meta.title`、
  页面标题、设置页指路、CDN 刷新页提示、后端日志与设置项说明、README 与三份运维文档，
  共 49 处 / 18 个文件）。理由：名字里的「文件」只是对象之一（还有视频、小程序码），
  且 0059/0060 之后这个模块已经包含分发与绑定，「文件」二字既窄又长。

**守门（防止再次膨胀）**：`StorageOverview.spec.ts` 断言默认视图 **`a[href]` 数量为 0**、
`.ov-step` 为 0、`.ov-help` 整块不渲染、动作按钮只有一个；点开帮助后才校验 20+ 外链与
`_blank` + `noopener`。`StorageProfiles.spec.ts` 断言两个弹窗的厂商小抄
`aria-expanded=false` 且默认 `a[href]` 为 0，点开才出现官方入口。

**教训**：面向用户的「完整」应该是**可展开的完整**，不是默认铺满。信息量不变而默认可见量下降，
才算简化；只加不删就是复杂度搬运。

## 0.7 第三个入口收进模块：CDN 缓存刷新成页签（2026-11-23）

**问题**：侧栏平台管理组里，`CDN 刷新` 排在父模块 `存储与分发` 前面，而它的配置凭据
又只在后者的「CDN 分发」页签里——用户在这两个入口之间来回跳，还得自己判断
「配厂商」和「清缓存」是不是一回事。备份入口也被挤到最后一位。

**做法（纯前端 + 文档，不动后端与运行时语义）**：

- `CdnRefresh.vue` 嵌入 `StorageProfiles.vue` 成为第七个页签 `CDN 缓存刷新`，
  紧挨「CDN 分发」；组件不再 `router.push`，改为上抛 `goto-settings`，
  由宿主切到 `delivery` 页签。原因：页签状态只在 setup 里按 URL 初始化一次，
  同页不同 query 的 `router.push` 不会触发切页。
- 旧路由 `/platform/cdn-refresh` 保留为重定向到 `/platform/storage-profiles?tab=refresh`，
  去掉 `group` 让它不再出现在侧栏，保留 `platformOnly` 守卫防止绕过权限。
- 页签顺序调整为 **迁移任务 → 绑定关系**，与五步引导「④ 先搬、⑤ 后切」一致；
  `主存储（启动配置）` 页签缩短为 `平台自身配置`（它实际还管配额、上传限制与
  CDN 状态，原名太窄）。改名只改 `label`，`name="platform"` 不变，`?tab=` 深链不失效。

  > **2026-12-11 再改：`平台自身配置` → `服务器与上传`。** 上一次缩短解决了
  > 「原名太窄」，却引入了新歧义——「平台自身」被读成「平台给所有企业的默认配置」，
  > 而真正的全局默认在「绑定关系」页签（`storage_bindings.tenant_id=0` 那条）。
  > 这个误解在实际使用中真的发生过。新名点明「服务器」，且
  > `TAB_GUIDES.platform.desc` 末尾主动写「这不是所有企业的默认配置——全局默认在
  > 绑定关系页签」，把纠正前置到用户读到名字的同时。`name="platform"` 仍不变。
  > 守门：`storageGuides.spec.ts` 断言标题为「服务器与上传」、描述含消歧句。
- 侧栏顺序改为 企业管理 → 存储与分发 → 备份与恢复 → 系统设置 → 账号管理 → 操作日志；
  备份页首屏补一句「恢复走 `scripts/restore.sh`，不在这里一键完成」。
- 界面术语全部统一为 `文件存储` / `CDN 分发`（含空格），并把守门从 `frontend/src`
  扩展到 README、用户指南与上线清单——上一轮改名后这两份文档仍指旧名，说明只守代码不守文档
  等于没守。

**守门**：路由重定向、页签顺序、嵌入组件存在、侧栏不再含旧入口、文档旧术语均新增断言；
CdnRefresh 的「去设置」守门从断言 router 跳转改为断言 `goto-settings` 事件。

## 0.8 逐页可用性收口（2026-11-23）

**问题**：菜单改名与入口合并之后，页签内部仍有四处妨碍操作的地方：
手动清缓存夹在「CDN 分发」与「迁移任务」之间，把五步配置流程切断；
文件存储表把 AK 掩码、版本等排障列和业务列平铺在一起，却看不出「谁在用这套」；
迁移表单五个控件挤成一行；绑定页一段告警把三条规则糊在一起。

**做法（纯前端 + 文档，不动后端与运行时语义）**：

- 页签重排为 **总览 → 文件存储 → CDN 分发 → 迁移任务 → 绑定关系 → CDN 缓存刷新 → 服务器与上传**（末项 2026-12-11 由「平台自身配置」改名，见 §0.7 注记）：
  前五个正好是总览「展开帮助」里的五步流程，运维动作放到流程之后。
- 文件存储 / CDN 分发表在名称后加「使用中」标签（全局默认 / N 家企业），
  读的是**已保存**绑定而非表单草稿；AK 掩码与版本列收进「更多列」，默认不渲染。
- 迁移表单改为卡片三栏 + 独立提示行 + 操作行，补空任务表引导；
  绑定页告警压成三句；「生效来源」把后端枚举翻成中文语义。
- 嵌入页签的 CDN 刷新页收掉重复的大标题（`compact`），顶部告警也压成一句。

**守门**：新增页签相对顺序、技术列默认隐藏 + 按钮切换、使用中标签读已保存绑定、
迁移卡片与空状态、来源中文映射、紧凑模式无重复标题等断言。

## 0. 解决什么，不解决什么

**解决**：让每个企业能把图片 / 视频物理存到自己的对象存储账号里，凭据由平台安全保管，
配置错只影响本租户，随时能切回平台默认、存量能搬回来。

**验收判据不看首屏毫秒数**，改看四件事：

| 判据 | 含义 |
| --- | --- |
| 可移植性 | 新上传对象真的落在指定桶；库里不再写死某个域名的完整 URL |
| 租户隔离 | A 租户配置错不影响 B；对象键不互串；平台本地盘不接租户文件 |
| 凭据安全 | 密钥不回显、不进审计、加密落库；密钥策略在写第一条配置前定死 |
| 迁移可逆 | 搬过去能搬回来，且搬迁过程有 dry-run、有记录、有 rollback |

**明确不纳入第一阶段**：

- 性能优化（多域名分流、按文件类型 / 图片子集选平台、同步到多个 CDN）；
- 客户自有域名（端上域名一变，小程序合法域名就要逐个登记）；
- 私有桶限时签名接入统一入口（第一阶段按公开读桶试点，见 R1；第八十七轮已落地：出参不变，读侧由后端按 key 归属现签后 302）；
- 小程序包内 `.js/.wxml/.wxss/.json` 与管理后台 `/assets/`、`/theme-previews/`
  —— 前者必须随包、不允许远程加载，后者是 Vite/nginx 本地产物，都不在
  `storage.Uploader` 抽象范围内。

---

## 1. 已确认的架构决策

```
端上（小程序 / 浏览器）
    │  https://weichuan.ziyuanxingqiu.cn/uploads/t/<cid>/<name>
    ▼
平台统一入口（nginx / CDN，域名不变）
    │  按 t/<cid>/ 前缀回源
    ▼
各租户自己的对象存储桶
```

**为什么选它**：`docs/deploy-runbook.md`、`docs/real-device-acceptance.md`、
`docs/launch-checklist.md` 里微信三类合法域名（request / uploadFile / downloadFile）
当前都只登记 `https://weichuan.ziyuanxingqiu.cn`。端上域名不变 ⇒ 小程序零改动、
零重新登记、零发版。代价是字节链路仍经过平台接入层；这是为「端上不动」付的钱，
不是性能优化。

路径里带 `t/<cid>/` 还有一个顺带好处：缓存键天然按租户隔离，不会串号。

### 1.1 权限模型（用户 2026-11-13 拍板：平台超管代填）

> 用户原话：「平台超管代填，这种权限肯定不能放给企业管理员的」。

**结论**：存储档案（`storage_profiles` / `delivery_profiles` / `storage_bindings`）的
**新增 / 修改 / 删除 / 启停 / 连通性自检 / 切回平台默认 / 触发搬迁**，
全部只允许平台超级管理员操作；企业管理员连配置读接口都不给，更不给写接口。
理由不只是「权限收敛」，而是这条配置里装的是**客户的云凭据**：企业管理员一旦能改，
就能把自己企业的对象写到任意桶、把别人的桶指到自己账号下，且平台无法从业务侧察觉。
与 R2「静默失败」同源，属于必须在入口就堵死的越权面。

落地口径（全部是仓库里已有的现成机制，不新造轮子）：

| 层 | 做法 | 实读证据 |
| --- | --- | --- |
| 后端中间件 | 新配置路由一律挂 `middleware.PlatformAdminMiddleware(db)`，**不要沿用** `AuthMiddleware(db, "admin")` —— 后者只校验登录 + `role=admin`，企业管理员照样能过 | `backend/internal/middleware/auth.go:81-94`（`companyId != 0` → `code=403 仅平台超级管理员可操作`）、`handler/companies.go:144-149` |
| 后端既有样板 | 租户级微信凭据已是同一口径，照抄即可 | `handler/company_wx.go:31` `plat := middleware.PlatformAdminMiddleware(db)` |
| 前端路由 | 新页面挂 `meta: { platformOnly: true }`，守卫把非超管重定向 | `frontend/src/router/index.ts:121,129,138,146,153,161` 与 `:196` |
| 前端菜单 | 菜单组按 `platformOnly` 过滤，企业管理员看不到入口 | `frontend/src/layout/AdminLayout.vue:376,394`；身份来自 `store/auth.ts:19` 的 `isPlatform` |
| 双保险 | 前端隐藏只是体验，**后端必须独立拦截**；不能因为菜单藏了就省掉中间件 | `router/index.ts:182-183` 注释已写明这个口径 |

三条附加约束：

1. **前端不回显凭据给任何非超管**：企业管理员侧最多显示一句「存储由平台托管」的状态文案，
   不给 endpoint / bucket / 掩码 / 自检按钮。凭据只写不读、提交才覆盖，沿用
   `CompanyWXApp`（`model/models.go:463-499`）口径。
2. **审计要能还原「谁替谁改的」**：动作记录必须带上操作者（平台超管）与目标 `company_id`；
   企业管理员拿着接口地址硬调，应拿到 403 且不产生任何配置变更（见 §5 验收第 8 条）。
3. **运营流程**：客户提供凭据 → 平台超管在「企业管理」选中目标租户填写 → 连通性自检 →
   启用 → 审计留痕 → 企业管理员只看到状态。第一阶段不做「客户自助填凭据」的开关，
   将来若要开放，须单独评审密钥归属与解约清理，不能顺手把 `platformOnly` 摘掉。

> 注意：`RegisterStorage`（`handler/storage.go:20-34`）现有的预签名 / 签名 / CDN 刷新 / 私有文件
> 路由全部是 `AuthMiddleware(db, "admin")`，企业管理员可调用。**本轮不改这些既有路由**；
> 但新增的租户存储配置接口绝不能照抄这个写法，否则权限模型从第一天就是漏的。
> P1 实现时应加一条源码级守门：配置路由的中间件必须是 `PlatformAdminMiddleware`。

---

## 2. 现状盘点（逐条带证据）

> 下表是 2026-11-13 首版逐行读码留下的**历史快照**，行号与当时的实现对应。
> 其中「单实例 / `newUploaderWithFallback` / `cfg.StorageDriver` 直接构造」在迁移 0059
> 后已改为「按 `platform_primary` 档案构造」，现行启动链以 §0.3 与 `cmd/server/main.go`
> 为准；保留表格只为解释当时为什么做出这些设计选择。

| 主题 | 事实 | 证据 |
| --- | --- | --- |
| 存储抽象 | `Uploader` 只有两个方法 `Save` / `SaveBytes`；另有可选能力接口 `Presigner`、`Signer`、`CDNRefresher` | `backend/internal/storage/storage.go:16-21`、`capabilities.go` |
| 实现 | `LocalUploader` / `MinioUploader`（`s3` 共用）/ `OssUploader`；CDN 刷新六家（aliyun / tencent / edgeone / qiniu / cloudflare / cloudfront） | `storage.go:25`、`minio.go:21`、`oss.go:19`、`cdn.go:11-23` |
| **单实例** | 启动时构造**一个** `up`，注入 5 处 `Register*`；`r.Static("/uploads", cfg.UploadDir)` 本地托管 | `backend/cmd/server/main.go:362-394` |
| **静默降级** | `newUploaderWithFallback` 构造失败时降级本地盘，理由是「改错可自愈」 | `main.go:525-541` |
| URL 形态双轨 | local 返 `/uploads/<name>`；云驱动返 `<BaseURL>/<key>` | `storage.go:106`、`minio.go:84`、`oss.go:84` |
| **URL 落库** | `avatar` / `logo` / `cover` / `bgImage` / `videoUrl` / `videoBackupUrl` / `album` 等业务字段直接存字符串；`media_check.url`、`object_key` 另有一份 | `backend/internal/model/models.go:17,76,155,197,267,341`、`media_check.go:27-31` |
| 老坑 | README 明说改 `upload_base_url` **只影响新上传，已入库完整 URL 不自动更新** | `backend/README.md:280` |
| 端上契约 | 小程序 `assetUrl`：绝对地址原样返回，相对路径拼 `baseUrl()`；管理端 `thumbnailURL` 按 URL 末位插 `_thumb` | `miniprogram/utils/request.ts:31-35`、`frontend/src/utils/thumb.spec.ts:6-15` |
| 从 URL 反推 key | `signHandler` 按 `cfg.UploadBaseURL` 前缀 TrimPrefix；`mediachk.ObjectKey` 同构；推不出就拒绝 | `backend/internal/handler/storage.go:135-147`、`internal/mediachk/mediachk.go:159-176` |
| 平台级资源 | 素材采用 `library/<id>.<ext>`、小程序码 `wxacode/<staffID>.jpg`、违规下架覆盖 `row.ObjectKey` —— 都走同一个 `up` | `handler/assets.go:155`、`wechat.go:254-255`、`media_check.go:459-460` |
| 租户计量 | `storage_usage` 已按 `company_id` 累计；`cid<=0` = 平台自身，不计量不拦 | `migrations/0032_storage_usage.sql`、`handler/storage_quota.go:74-78` |
| 匿名上传 | `uploadCompanyID` 取 `PostForm("companyId")`，**不校验企业是否存在 / 是否有效** | `storage_quota.go:163-174` |
| 配额 | `checkStorageQuota` 按 `storage_usage.bytes` 拦新上传 | `storage_quota.go:74-95` |
| 能力探测 | `capabilityHandler` 按**全局** `cfg.StorageDriver` 判 `videoUpload` | `storage.go:93-117` |
| 凭据加密现成件 | `pii` 包有 `Encrypt/Decrypt/IsEncrypted/SetKey/Reload/UsingPlaceholderKey`；`v1:` 前缀、AES-256-GCM、`base64.StdEncoding`、密钥 `PII_ENC_KEY` | `internal/pii/pii.go:32,36,90-109` |
| 租户级配置样板 | `CompanyWXApp` 按 `company_id` 唯一；`AppSecret` / `UploadKey` 是 `json:"-"`，只写不读、接口只回掩码 | `model/models.go:463-499` |
| 迁移基线 | 最新为 `0043_drop_template_id.sql`；迁移只建表、不许 `INSERT INTO`；模型必须进 `model.All()` | `backend/migrations/`、`model/all.go:12-27` |

---

## 3. 核心设计

### 3.1 资源引用去 URL 化（P0 地基）

现状是三种形态混在业务字段里：绝对 URL（云驱动）、`/uploads/...`（local）、以及
`media_check.object_key` 里那份从 URL 反推出的裸键。改 `upload_base_url` 只影响新上传，
正是这个结构造成的。

引入统一引用：

```go
type Scope string

const (
    ScopePlatform Scope = "platform" // 平台自有对象，company_id = 0
    ScopeTenant   Scope = "tenant"   // 归属某个企业
)

type Ref struct {
    ObjectKey string
    Scope     Scope
    CompanyID int64
}
```

统一对象键布局：

- 平台对象：`p/<原有相对路径>`，例如 `p/library/cat-1.png`、`p/wxacode/42.jpg`
- 租户对象：`t/<companyID>/<rand>.<ext>`，缩略图 `t/<companyID>/<rand>_thumb.<ext>`

**不一次性回填全库**。业务字段继续存字符串，但：

1. **写入侧**：上传 / 采用 / 小程序码 / 预签名一律只写 `objectKey`，不再写完整 URL；
2. **读取侧**：所有出参序列化前统一过 `storage.Resolve(ref) (string, error)`，兼容三种历史形态：
   - `http(s)://...`（旧绝对 URL）→ 原样返回，保证存量不裂图；
   - `/uploads/...`（旧相对）→ 按平台统一入口拼；
   - 裸 `objectKey`（新写入）→ 按 `Scope` + `CompanyID` 解析到对应基址。

这样零回填即可升级，P3 搬迁时把前两类批量改写成第三类即可；
`signHandler` 与 `mediachk.ObjectKey` 那段「从 URL 反推 key」的脆弱逻辑随之退休
（改为直接对 `objectKey` 签名 / 覆盖）。

`Resolve` 必须覆盖 **P1 那五条带可选边缘缓存的公开只读接口**（默认关闭），否则会出现
「列表页是绝对旧 URL、名片页是新解析 URL」的双轨。

> ✅ **出参侧范围订正（2026-11-13 实装）**：上面「五条缓存接口」是**不够的**。
> 边界清单 §0 实读发现：下发资源 URL 的公开 GET 共有 **9 条**，带 60s 边缘缓存的只有 5 条，
> 漏掉 `/api/company`(logo)、`/api/team`(avatar)、`/api/projects/:id`(cover+album)、
> `/api/services/:id`(内嵌 `BizService`)。照「五条」接会漏一半出参。
> **正确口径：所有出参序列化点都要过，缓存只是其中一层的时序约束。**
> 该出参侧已在第五十三轮实际接好（9 条 GET + `signHandler` 全部过 `model/refs.go`），
> 对现行数据零行为变更。
>
> ✅ **后台出参补齐（2026-11-13 / 第五十七轮）**：上面「所有出参序列化点」在第五十三轮
> 只落实了**公开**那 9 条，后台 R11–R15 五组出口（`content.go` 的 company-info /
> company-profile / categories / services / `projectToMap`、`apply.go` 的 `/api/employee/me`
> 与员工导出）当时未接。本轮补齐——裂图在后台更难被发现（公开页正常时，运营只会怀疑前端）。
> 落地纪律：**只解析「本次请求不会再写库」的值**，PUT/POST 先落库再对副本解析，
> 否则会把 `/uploads/...` 写回库、把裸键形态静默退回历史形态。
> `album` 是 `json:"-"` 的 JSON 数组字符串，只能在两处展开点手工调
> `model.ResolveResourceRefs`，故新增 `TestAlbumExpansionSitesResolved` 盯住展开点数量与解析调用。
>
> ✅ **写入侧实装（2026-11-13 / 第五十四轮，本地驱动安全版）**：W1 上传 / W2 素材 /
> W3 小程序码 / W5 预签名已改为**对象落带归属前缀的键**（`t/<cid>/...` / `p/...`）；
> `Uploader.Save` 接口由 `Save(fh)` 改为 `Save(fh, key)`，键由 `ObjectKeyFor` 生成。
> **但库里仍写驱动返回的 URL**（本地驱动即相对 `/uploads/<key>`），因此端上契约、前端、
> 出参侧零改动（`ResolveRef` 对 `/uploads/` 原样保留）。**严格裸键**（库里只写 `t/<cid>/x`）
> 依赖 nginx `/uploads/`→桶 反代（R1），属云驱动阶段。W4/W6 因 `mediachk` 已把 URL 反推成裸键、
> 且单桶下复用同一键，无需改动。
>
> ✅ **写入侧收敛（2026-11-13 / 第五十九轮）**：上面「库里仍写驱动返回的 URL」这句**本轮已改**。
> 真正把 URL 送进业务字段的不是那 4 个上传点，而是 **12 个业务表单写入点**
> （`content.go` 8 处单值 + 1 处数组、`apply.go` 6 处单值），它们收的都是前端回填的字符串。
> 本轮在这 12 处落库前统一过 `storage.NormalizeOrKeep`，把落库形态从「三种混存」收敛到裸键。
>
> **归一函数为什么叫 `NormalizeOrKeep` 而不是 `NormalizeRef`**：`NormalizeRef` 是**严格**的
> （推不出键就报错），但业务字段里合法存在外链（`video_url` 的 `url` 那一档、租户自建 CDN 的老图）。
> 严格模式会让「填个 B 站链接」直接保存失败。四条分界：
>
> | 输入形态 | 处置 | 标记 |
> | --- | --- | --- |
> | 已带 `p/` / `t/<cid>/` 前缀 | 归一，校验 scope 归属 | `ref-normalized` |
> | `/uploads/...` / 基址开头的 URL / 签名 URL | **必须先判「剥出来是否仍带前缀」**：带前缀（本地驱动返回的 `/uploads/t/5/x.jpg` 剥完就是完整键）→ 归一；不带前缀（第五十四轮前的老对象，键就是 `x.jpg`，对象真的在 `/uploads/x.jpg`）→ **原样保留** | `ref-normalized` / `ref-legacy-path` |
> | 合法 `http(s)://` 外链（host ≠ 平台基址） | 原样保留 | `ref-foreign-url` |
> | 同源却推不出键 / `javascript:` / `data:` / 路径穿越 | **报错**，不放行 | — |
>
> 两个会让功能整体不可用的陷阱，都写成了红测试：
> ① 老对象**绝不能补前缀**（补了指向不存在的键，端上立刻 404，而写库那一刻毫无异常）；
> ② 本地驱动的 `/uploads/t/5/x.jpg` 剥完**本身就是完整键**，再套一次 `ObjectKeyFor` 会撞「双重加前缀」
> 而报错——那会让本地存储下**所有**表单保存全部失败。
>
> **scope 校验有意宽松**：平台对象（`p/...`）出现在租户字段里是**允许**的。真实链路是访客在小程序
> 申请页上传头像时未登录，请求没带 `companyId` → 落在 `p/` 下（`handler.uploadCompanyID`），
> 而申请单的 `company_id` 是某租户。真正要拒的是反过来：A 租户的键（`t/9/`）写进 B 租户字段。
>
> **两处审批侧不是「失败就报错」**：`ResolveResourceRef` 解析失败时**返回原值**（不是空串，
> 与直觉相反），意味着宽松放行脏值会被原样出参，`javascript:` 会进 `<img src>`。
> 故开通审批归一失败 → **置空**（审核是人工动作，不为一张脏头像让整单批不了），
> 名片修改审批失败 → **跳过该字段**。两处都打 WARN，不静默。
>
> **无回滚开关**：`STORAGE_REF_STRICT` 已删除（线上无存量，不存在需要退回第五十八轮
> 原样落库行为的部署）。落库前归一无条件生效，配置里残留的旧 env 不再被读取。

> ✅ **P0a 落地订正（2026-11-13）**：上面草稿里写的 `storage.Resolve(ref) (string, error)`
> 只是骨架示意，实际落地的 `backend/internal/storage/ref.go` 是一组**吃库里原始字符串**
> 的纯函数，签名如下（P0a 阶段不接任何 handler，线上行为零变化）：
>
> | API | 职责 |
> | --- | --- |
> | `ObjectKeyFor(scope, companyID, rel)` | 生成 `p/...` / `t/<cid>/...`；拒绝双重前缀与路径穿越 |
> | `ParseRef(raw) (Ref, error)` | 从新键前缀还原 `Scope` / `CompanyID`；历史形态返回 `ErrLegacyRef` |
> | `IsNormalizedRef(raw) bool` | 是否已归一化 |
> | `NormalizeRef(raw, baseURL, scope, companyID) (Ref, error)` | 写入侧：剥 URL / `/uploads/` 前缀并套归属；幂等；跨租户改绑报 `ErrScopeMismatch` |
> | `ResolveRef(raw, origin) (string, error)` | 读取侧：三形态 → 端上 URL；`origin` 必须是**纯 origin**（不含路径） |
>
> 为什么不是「先 Parse 成 Ref 再 Resolve」：出参侧拿到的本来就是三种历史形态混在一起的字符串，
> 多一层对象转换只会给「漏兼容」制造空间。将来接 `UploaderResolver` / 客户自有域名时，
> 在 `ResolveRef` 外包一层「按租户选 origin」即可，端上契约不变。
>
> 三条额外钉子：① 存量绝对 URL **原样返回**（含 `?v=` 缓存戳），改了老数据立刻裂图；
> ② 空值返回空串且无错误（`avatar` / `logo` / `videoUrl` 常为空，出参侧不能整条报错）；
> ③ `data:` / `javascript:` / 路径穿越 / 带 `?` 的业务字段一律显式报错，绝不静默改写。
> `legacyRel` 与 `mediachk.ObjectKey` 同构且**先判 `/uploads/` 相对路径**——反过来会把
> `/uploads/x.jpg` 推成 `uploads/x.jpg`（多一层目录），下架覆盖写错位置。
>
> **守门名对账**：§4 表里草稿写的 `TestResolveKeepsLegacyAbsoluteURL` /
> `TestLegacyUploadsRelativeURL`，实际落地为 `TestResolveRefKeepsLegacyAbsoluteURL` /
> `TestResolveRefLegacyUploadsRelativeURL`（`backend/internal/storage/ref_test.go`）。
> 另有 `TestRefWiringGate`（在 `ref_p0a_guard_test.go`，原 `TestP0aRefIsNotWiredIntoProduction`）
> 钉住「写入侧 API 不许出 `storage` 包、出参侧解析只允许在 sanctioned 文件」——
> **P0b 开始接线时它必然变红，那是有意信号**：先交付边界清单、把它升级成三集合对账守门，
> 不许直接删掉。第五十三轮实装出参侧时已把它升级为 `TestRefWiringGate`（三集合：
> 写入侧 API 越界 / `storage.ResolveRef` 仅限 `model/refs.go` / `model.ResolveResourceRef` 仅限
> sanctioned 出参侧文件）。反向验证已做两组：改坏绝对 URL 分支必红、在 handler 包插一行真实
> `storage.NormalizeRef` 调用必红（守门定位到 `handler/storage.go`）；还原后文件 sha256 零漂移、全包复绿。

### 3.2 `tenant_storage_configs`（迁移 0044）——**历史，第七十五轮已删除**

> 本节起至 §3.3 末尾是第五十八～七十四轮的建表与演进记录，**代码已不存在**：
> 模型 / repository / handler / rekey 子命令全部移除，迁移 `0055` 已 `DROP TABLE`。
> 现行模型见 §0.1 与 `backend/README.md` 的「租户自有对象桶（迁移 0054，存储档案）」一节。
> 保留本节只为解释
> 「`host_header` 为什么必须由人填」「凭据为什么只写不读」这些**结论性约束仍然成立**，
> 以及避免后来人重走一遍已经踩过的坑。

字段草案（**只建表，不写任何业务数据 / 演示配置**）：

| 列 | 说明 |
| --- | --- |
| `id` / `company_id` | 主键；`company_id` 唯一索引 |
| `driver` | `local` / `minio` / `oss` / `s3`，与现有枚举一致 |
| `endpoint` / `bucket` / `region` / `use_ssl` | 与 `config.OverlayFromSettings` 现有字段一一对应 |
| `access_key_enc` / `secret_key_enc` | 密文列；模型上 `json:"-"`，只写不读 |
| `key_id` | 密钥版本标识，首版为将来换钥匙留口子；第七十一轮已落地为当前 `PII_ENC_KEY` 的稳定指纹 |
| `public_base_url` | 第一阶段**留空**（= 走平台统一入口）；客户自有域名开关启用时才填 |
| `public_read` | 桶是否公开读；第一阶段试点要求为 true |
| `enabled` / `status` / `last_checked_at` / `last_error` | 开关 / 连通性自检结果 / 脱敏错误摘要 |
| `created_at` / `updated_at` | 时间戳 |

四条硬约束：

- 迁移写 **MySQL 8.0 裸 DDL**，不得出现 `DROP/ADD COLUMN IF EXISTS`（0043 线上 1064 事故的钉子，见 `migrate/apply_test.go` 的 `TestMigrationsUseMySQL8DDL`）；
- 新增模型必须进 `model.All()`，否则 devserver 与 `handler_test.go` 运行期 `no such table`；
- 配置由后台界面写入，**不放在 `sys_setting`**——`sys_setting` 是全局单值，没有租户维度；
- **只有平台超管可写**（§1.1）：配置界面挂 `platformOnly`，接口挂 `PlatformAdminMiddleware`；
  企业管理员侧不暴露写接口、菜单隐藏、连读接口都不给。表里的密文列 `json:"-"`，
  模型上永远不参与序列化。

#### ✅ 已落地（2026-11-13 / 第五十八轮）

迁移 `backend/migrations/0044_tenant_storage_configs.sql` 已建表，模型
`backend/internal/model/tenant_storage.go` 已进 `model.All()`。与上面草案的差异只有一处：

**多了 `host_header` 列**（草案里没有）。理由是 R1 真桶实测（第五十五轮）：只给
`proxy_ssl_verify` + CA + `ssl_name` 而漏掉 `proxy_ssl_server_name` + `proxy_ssl_name`，
请求被桶以 **421** 拒绝。而这个 Host 的取值**逐厂商不同**——MinIO 走 path-style、
OSS/S3 走 virtual-hosted-style，桶名拼在 endpoint 前面还是后面不是一条通用规则。
所以给一列让超管照控制台抄，胜过写一段「智能推断」。

实际执行的三条口径：

1. `public_base_url` / `public_read` / `key_id` 三列**建了但当前无人消费**（第五十八轮
   的当时口径）。它们是为「客户自有域名」与「密钥轮换」留的位置，写进表比下一轮再动表便宜；
   但也意味着后台若有界面，这三项现在不该出现在表单上（填了不生效比不填更坏）。
   > ⚠️ **订正（第六十八轮）**：「无人消费」后来被证伪了一半——`uploadroute.DBLoader`
   > 从第六十轮起就在读 `PublicBaseURL` 并拿它覆盖 `Config.BaseURL`（一处架构错接，
   > 会让写入侧归一失败、库里退回绝对 URL，已修）。`public_base_url` / `public_read`
   > 现已接入配置面与运行时硬消费；`key_id` 仍未消费。详见 §4 末尾第六十八轮章节。
2. 凭据列 `access_key_enc` / `secret_key_enc` 走 `pii.Encrypt` 密文（与 0024 的
   `company_wx_app.app_secret` 明文策略**不同**：那次靠「读取只回掩码」就够了，
   本表的凭据要参与真实 S3 签名，漏一次明文就随报错带出去）。
3. **本轮没有写接口**。配置表目前只能靠手工 SQL 写入，接口与后台界面是下一轮的事。
   这点必须写明：否则看到「表存在、生成器能读」会以为功能可用。
   `access_key_enc` 这一列现在**没有任何代码在写**，`pii.Encrypt` 的调用点落地时才补。

#### ✅ 第六十三轮订正：`host_header` 不只是 SNI，它还决定路径风格

真桶实测（`tools/s3-e2e/`，versitygw 1.11 + POSIX 后端）推翻了第五十五轮桩装置留下的一个假设：
桩用「nginx 静态目录当桶」时，桶根就是目录根，于是「只剥 `/uploads/`」看起来是通的；
换成真 S3 服务端后，`GET /t/7/x.png` 回来的是一句

```
400 InvalidBucketName   <BucketName>t</BucketName>
```

S3 把路径第一段当成了桶名。现在的判定（`nginxsnippet.Target.PathStyle`）：

| `host_header` | 形态 | 生成的 rewrite |
| --- | --- | --- |
| 留空 / 等于 endpoint | 路径风格（自建 MinIO 单 IP 最常见） | `/uploads/(.*)$ → /<bucket>/$1` |
| 以 `<bucket>.` 开头 | 虚拟主机风格（AWS S3 / COS 控制台给的域名） | `/uploads/(.*)$ → /$1` |
| 其它取值 | **生成失败**（判断不出风格；猜错=该企业全站裂图且无任何报错） | — |

桶名进 path 不违反「键布局只在 Go 侧」：桶名是这条配置自己的属性（同段 `proxy_pass`
就指向它），`t/<cid>/` 仍然只由 `ObjectKeyFor` 定义。守门：
`TestRenderBucketAppearsExactlyOnce`（两种形态）+ `TestRewriteKeepsObjectKeyIntact`（跨包契约）
+ `tools/s3-e2e`（真桶取字节）。

守门清单（全部已做反向验证：改坏必红、还原后 sha256 零漂移）：

| 守门 | 位置 | 盯什么 |
| --- | --- | --- |
| `TestMigrationsUseMySQL8DDL` / `TestMigrationsCarryNoBusinessData` / `TestManifestMatchesMigrationsDir` | `internal/migrate/` | 0044 不许混入 MariaDB 方言与业务数据；清单登记 |
| `TestMigrationsTableNamesMatchModels` | `internal/model/` | 模型表名与迁移表名双向一致 |
| `TestListStorageTargetsMapsAllRows` | `internal/repository/storage_config_test.go` | 逐字段映射；**不过滤** `enabled=false` / `driver=local`，判定只归 `NeedsSnippet` |
| `TestListStorageTargetsMissingTableIsRecognizable` | 同上 | 表缺失是 `errors.Is(ErrStorageConfigMissing)`，不是一句混在一起的 `Error 1146` |
| `TestListStorageTargetsEmptyIsSuccess` | 同上 | 空表 = 正常成功。与上一条互为反面，两者都返回 `len==0`，唯一区别是 err |
| `TestListStorageTargetsNeverSelectsCredentials` | 同上 | `storageTargetCols` 静态断言 + gorm `DryRun` 双保险：凭据列绝不进 SELECT |
| `TestResolveTargetsRequiresExplicitSource` / `...RejectsBothSources` | `cmd/nginx-snippets/main_test.go` | `--dsn` / `--targets` 必须且只能给一个 |
| `TestRenderRefusesToWipeExistingSnippet` | 同上 | 零 location 覆盖非空目标文件默认拒绝，要清空必须 `--allow-empty` |
| `TestWriteFileAtomic` | 同上 | 权限 0644（`CreateTemp` 是 0600）+ 临时文件不残留 |
| `TestMySQLMigrations`（表清单新增 `tenant_storage_configs`） | `internal/handler/handler_test.go` | 0044 在真实 MySQL 8.0 上必须建出这张表 |

MySQL 实跑记录（2026-11-13，本地 `mysql:8.0.46` 容器）：
- 0044 连跑两次退出码均为 0、只有密码 warning，`SHOW CREATE TABLE` 得到 19 列 + 唯一索引 +
  `utf8mb4`，注释全部保留；
- `TEST_MYSQL_DSN` 跑 `TestMySQLMigrations` 与 `TestAPIFlowMySQL`（完整 parity，含全部业务
  flow）全绿；
- 生成器对真库（4 行：minio 启用 / oss 启用 / local / s3 停用）实跑，产出 2 段 location，
  `check --dsn` 对账一致；三种失败现场（表不存在 / 库不存在 / 端口不通）的错误文案互不相同，
  且**全部不落盘**。

一个不值得复制的坑：0044 的注释里原本有一句「（`CREATE TABLE IF NOT EXISTS` 在 MySQL 8.0
合法）」，被 `TestMigrationsTableNamesMatchModels` 扫成一张**叫 `IF` 的幽灵表**并报红——
那个正则不剥注释。注释改写成「建表语句自带 `IF NOT EXISTS`」才过。

#### ✅ 第六十四轮：P3 拆成两半，先交「只读的计划层」

搬迁由「复制对象 + 改库 + 台账」三步组成，对象存储与 MySQL **不在同一个事务里**，失败必然要能续跑和回滚。在不知道分布的情况下开跑，等于把不可回滚的操作压在一次运行上。所以 P3 拆两半，本轮只交前半：

| 层 | 交付 | 能不能改数据 |
| --- | --- | --- |
| 计划（本轮） | `storage.PlanNormalize` + `internal/refmigrate` + `cmd/storage-backfill plan` | **不能**：不 UPDATE、不 INSERT、不访问对象存储 |
| 执行（下一轮） | 按计划复制对象 → 改库 → 台账 → `--force` / `--rollback` | 能，且必须先有幂等与回滚测试 |

三条不能省的约束：

1. **执行器消费计划 JSON，不许自己再扫库**（`--out` 产出的那份）。否则「计划看到的」与「执行改的」会分叉，而这种分叉在两边各自的单测里都看不出来。
2. **`PlanNormalize` 与写入侧 `NormalizeOrKeep` 同源**：写入侧的「能不能原样留」与搬迁计划的「搬完该是什么」共用同一套判定（`ParseRef → legacyRel → ObjectKeyFor`），不各写一份。分叉的症状是「迁移脚本搬过去的键，写入侧又不认」。用**差分守门**钉住（同一批 13 个输入喂两个函数逐条比对语义），而不是各写一份期望值。
3. **对象按「源键 → 目标键」去重**：同一张图可能被多个字段引用（实测 `shared-logo.png` 被 3 个字段引用、`media_check` 的 `url` 与 `object_key` 指向同一对象），复制只做一次，改库仍逐条。

7 种归类，每一种处置都不同（压成一个 bool 就丢信息）：

| 归类 | 含义 | 执行器该做什么 |
| --- | --- | --- |
| `empty` | 空值 | 不进计划（单值列 SQL 层排除、数组空槽跳过） |
| `tenant-ready` | 已是 `t/<cid>/` | 库不用改；对象在不在桶里另查（要联网） |
| `platform` | `p/` 平台对象（访客未登录上传头像的真实形态） | **永不搬** |
| `migrate` | 历史形态（`/uploads/x.jpg`、绝对 URL、裸键） | 复制对象 + 改键 |
| `foreign-url` | 外域直链（`video_source=url` 那一档） | 原样保留 |
| `foreign-tenant` | 别人的租户键（`t/9/` 出现在 `t/5` 的行） | **人工确认**，不许跳过 |
| `invalid` | 伪协议 / 路径穿越 / 坏图集 / `company_id=0` | **人工确认**，不许猜 |

真实 MySQL 取证（`mysql:8.0.46`，44 个迁移全应用 + `tools/backfill-fixture/seed.sql` 灌 13 张表共 31 条引用）：

```
合计：31 条引用
  待搬迁 15 条（去重后 12 个对象要复制）
  已就绪 3 条 · 平台对象 4 条（永不搬）· 外域直链 3 条（原样保留）
⚠ 需要人工处理 6 条（脚本不猜）
```

三处交叉验证：

- 两次运行 `--out` 的 JSON **逐字节相同**（Items 随列清单 + 主键有序）；
- 九张表 `CHECKSUM TABLE` 在盘点前后**逐字节不变**；
- 反向验证：往扫描里注入一次 `UPDATE <表> SET <列>='t/0/x'` 后，九张表校验和**全部变化**、`TestScanIsReadOnlyAndIdempotent` 变红——说明上面那条「不变」是真检测，不是巧合。

本轮自己踩到并修掉的四件事：

1. **`text/tabwriter` 排不好中文表**：它按 rune 个数补空格，而中文是双宽字符，「员工头像」（8 列宽）与「case1-a.jpg」被算成同样宽，整表错位。换成按显示宽度对齐的 `renderTable`（东亚宽字符算 2 列）。这不是美观问题：列错位后运维会**读错列的数字**。
2. **对齐用例不能自己量自己**：第一版只断言「每行宽度相同」，而它用的尺子就是被测的 `dispWidth`——尺子整体算错时仍然通过。补 `TestRenderTableGolden` 写死整段期望输出。
3. **退出码契约写错**：`usage` 承诺「有异常数据 → 2、命令出错 → 1」，第一版实现把两者都走成 1。CI 里这两种红灯的处置完全相反（重跑命令 vs 去改数据）。抽出 `exitFor` 并单测。
4. **`album` 是 MySQL 的 `json` 列**：`not-json` 这类语法坏值在 INSERT 阶段就被拒（`ERROR 3140`），生产库里**不可达**；真实能出现的坏形态只有「JSON 合法、解不成 `[]string`」（如 `["/uploads/ok.jpg", 123]`）。单测用 SQLite 造坏 JSON 是个更宽的口子，fixture 必须用真实可达的那种。

新增守门（都做过反向验证）：

| 守门 | 盯什么 |
| --- | --- |
| `TestInventoryCoversEveryResolveRefsField` | 源码扫描 `model/refs.go` 的 `ResolveRefs`，每个被解析的字段在 `Inventory` 里必须有对应列。漏掉的后果是**那批对象永远留在平台盘上，且没有任何报错** |
| `TestInventoryHasNoDuplicateColumn` | 同一「表 + 列」不许盘点两次（否则合计翻倍、执行器重复复制同一个对象） |
| `TestPlanNormalizeMatchesNormalizeOrKeep` | 差分守门（13 子例，覆盖空值/新形态/相对路径/绝对 URL/缓存戳/裸键/外链/伪协议/穿越/串号） |
| `TestObjectsDedupesBySource` | 去重（3 条引用 → 1 个对象、`Refs==3`） |
| `TestAlbumBrokenJSONIsReported` | 坏图集报 `invalid` 而不是当空消失 |
| `TestScanIsReadOnlyAndIdempotent` | 两次扫描完全一致 + 库里值一字节不变 |
| `TestRenderTableGolden` / `TestExitForDistinguishesProblemsFromFailures` | 中文表格对齐与退出码契约的绝对预期 |

边界：**本轮（第六十四轮）没有 `apply` / `rollback` 子命令**，也不打算在缺幂等与
回滚测试之前给出。`--dsn` 刻意没有默认值（避免误连生产）。
第六十五轮在补齐幂等 / 回滚测试之后交付了执行器，见 §4 的 P3 进度。

#### ✅ P1 后半段已落地（2026-11-13 / 第六十轮，表终于能写了）

第五十八轮之后这张表的状态是「能读不能写」——`access_key_enc` 没有任何代码在写，
生产上只能手工 SQL 写入。本轮补齐写接口与后台界面：

| 接口 | 作用 |
| --- | --- |
| `GET /api/admin/companies/:id/storage` | 读（凭据只回掩码；没配过回 `configured=false` 的完整视图，不是错误） |
| `PUT /api/admin/companies/:id/storage` | 新建 / 覆盖（凭据 `pii.Encrypt` 落密文） |
| `DELETE /api/admin/companies/:id/storage` | 切回平台存储（删行，幂等） |
| `POST /api/admin/companies/:id/storage/check` | 连通性自检（回写 `status` / `last_checked_at` / `last_error`） |

四条落地口径：

1. **权限**：四个接口全部挂 `PlatformAdminMiddleware`，不是 `AuthMiddleware`。
   源码级守门 `TestTenantStorageRoutesUsePlatformAdminGuard` 用括号配对扫出每条
   `r.VERB(...)` 调用，要求 `plat` 出现在第一个 `func(` 之前——写在 handler body 里
   等于没挂。另加一条：本文件不许出现 `AuthMiddleware`（判之前先剥注释，
   否则文档注释里「不要用 AuthMiddleware」这句会被当成违规，守门误伤自己）。
2. **凭据三态**：省略字段 = 保留原值、空串 = 清空、有值 = 覆盖。三态不是洁癖——
   界面回显的是掩码，「只看不改点保存」提交的是不带 `accessKey` 的请求；
   若把「不传」当成「清空」，一次改 bucket 的操作会把客户凭据抹掉，而接口照样回 `code:0`。
3. **校验不重写**：endpoint 不许带 scheme、bucket 不许含路径与 `..`、hostHeader 不许含引号，
   全部复用 `nginxsnippet.Target.Validate` 单点（写入侧复制一份必然与生成侧漂移，
   漂移的表现是「接口说存成功了，生成器却报错」）。只在写入侧加两条**产品边界**：
   启用时必须凭据齐全。第一阶段只支持公开读桶；第八十七轮起租户对象存储可关公开读——
   出参仍是稳定的 `/uploads/t/<cid>/`，读侧由后端现签短时 URL 后 302，平台自身仍必须公开读。
4. **改了配置就作废上一次自检结论**（`status` 回 `unknown`）。否则「改完地址但没重新自检」
   的后台会一直显示上一次的绿点，读的人会以为新配置已经验过了。

**自检为什么必须带凭据**：S3 语义下匿名请求对「不存在的桶」和「存在但无权访问」回同一个
403（防桶名枚举），**不带签名的探测对 S3 没有判别力**——探出 200 只说明域名解析通了。
做一个「看起来验过了、其实没验凭据」的自检比不做更坏。实现用 SDK 的
`BucketExists` / `IsBucketExist`（HEAD bucket，最小权限面；换成列举对象会让
「只给写权限、没给列举权限」的正常桶被误判）。错误只回我们自己的文案，**不透出**
SDK 原文——AccessDenied 响应会回显 AccessKeyId 片段，而 `last_error` 是常驻后台展示的字段。

**自检的覆盖边界必须对运营明说**（接口回 `checkedScope`）：只验「凭据有效 + 桶可达」，
**不含** nginx 侧 Host/SNI（漏 SNI 会被桶 421，见 R1）、CDN 缓存、证书链。
这一点和「自检通过 ≠ 可以切量」是同一件事，写在界面 alert 里比写在文档里有用。

**仍不做**：配置不承载流量（上传与出参仍走平台那一个实例，要等 P2 的
`UploaderResolver`）；`public_base_url` / `key_id` 仍不进出参也不进表单（填了不生效比不填更坏）；
私有桶；密钥轮换。**别看到「表能写、能自检」就以为多租户存储能用了。**
（以上是第五十九轮当时口径；`public_base_url` 部分已在第六十八轮订正，见 §4 末尾。）

守门清单（本轮新增，全部做过反向验证）：

| 守门 | 位置 | 盯什么 |
| --- | --- | --- |
| `TestTenantStorageRoutesUsePlatformAdminGuard` | `handler/tenant_storage_guard_test.go` | 每条路由都挂 `plat` 且在第一个 `func(` 之前；文件里无 `AuthMiddleware`；路由数量变化必须回来确认 |
| `TestTenantStorageViewNeverExposesCredentials` | 同上 | SecretKey 无掩码出参；AccessKey 掩码必须经 `maskCredential` |
| `TestTenantStorageTenantAdminForbidden` | `handler/tenant_storage_test.go` | 企业管理员（role=admin）四个接口全 403，且配置行零变更 |
| `TestTenantStorageCredentialTriState` | 同上 | 不传=保留 / 空串=清空 / 有值=覆盖（密文重新生成） |
| `TestTenantStorageValidation` | 同上 | scheme / 驱动枚举 / 私有桶 / bucket 路径 / 企业不存在 / cid=0 六种拒绝 |
| `TestTenantStorageCheckFailure` | 同上 | 失败原因写进 `last_error`，且不含凭据 |
| `runAPIFlow` 的「租户存储配置」 | `handler/handler_test.go` | 四个接口在 SQLite 与 MySQL 下行为一致（parity 覆盖，非本轮的 SQL 分支） |

### 3.3 `UploaderResolver`（P2）

> **落地时接口收敛了（第六十一轮）。** 原草案的四个方法收缩为三个，理由记在下面；
> 同时订正两处**已经过期**的要点（presign 前缀与 signHandler 入参）。
> 改之前请以本节为准，`§3.3` 的旧代码块只作历史留档。

```go
// 原草案
type Resolver interface {
    For(cid int64) (Uploader, error)              // cid <= 0 → 平台默认实例
    PresignerFor(cid int64) (Presigner, bool)
    SignerFor(cid int64) (Signer, bool)
    RefresherFor(cid int64) CDNRefresher
}

// 实际落地（internal/storage/resolver.go）
type Resolver interface {
    For(cid int64) (Uploader, error)
    Platform() Uploader        // 平台自身那一份，不受租户路由影响
    DriverFor(cid int64) string
}
```

要点：

- **实例缓存**：按 `company_id + updated_at` 版本号失效，别每次上传都重建 S3 客户端。
  落地时保留了「每次读一行库」：单行唯一索引查询，比缓存 stale 的代价小得多；
  只把**构造实例**这一半缓存起来（缓存命中的指针相等有单测钉着）；
- **去掉租户级静默降级**：租户配置解析失败必须显式 `code=1`，**绝不回退平台实例**。
  现在 `newUploaderWithFallback`（`main.go:528`）的降级是为了「改错还能进后台改回来」，
  在平台级保留合理；但**绝不能当租户的兜底**——客户以为文件在自己桶里、实际躺在
  平台本地盘，是「没人报错时用户无从察觉」的典型静默失败，比直接报错严重得多；
- **注入点**：`RegisterUpload` / `RegisterStorage` / `RegisterMediaCheck` /
  `RegisterAssets` / `RegisterWechat` 的参数由 `storage.Uploader` 换成 `storage.Resolver`，
  以及 `cmd/server/main.go`、`cmd/devserver/main.go` 与 `handler/handler_test.go` 的 `buildEngine`
  三处装配。按项目纪律：新增 `handler.RegisterX` 必须同时改这三处，漏 devserver = 静默 404；
- `capabilityHandler` 改为按当前租户实例判 `videoUpload`，不再看全局
  `cfg.StorageDriver`——否则 A 配了 S3、B 仍是 local，后台会给 B 也显示「可直传」；
- ~~`presignHandler` 的 `storage.RandName(ext)` 生成裸 key，必须带上 `t/<cid>/` 前缀~~
  ——**已在第五十四轮 W5 落地**（走 `storage.ObjectKeyFor(scope, cid, name)`），本轮核实为过期；
- ~~`signHandler` 改为直接按 `objectKey` 签名~~ ——**不需要改入参契约**：
  `storage.legacyRel` 在基址对不上时会退到「只认 `/uploads/` 段」的兜底，而租户对象存库形态是
  `<平台入口>/uploads/t/<cid>/x.jpg`，反推 `t/<cid>/x.jpg` 是确定性的。本轮只换成
  「用该租户的 Signer」，前端不必改。

#### ✅ 第六十一轮已落地：形状接上，开关默认 off

| 项 | 落地内容 |
| --- | --- |
| `storage.Resolver` | 上述三方法接口 + `StaticResolver`（`TENANT_STORAGE_ROUTE=off` 时的实现）。**第七十五轮已删除 `StaticResolver`**：`storageprofile.Resolver` 直接实现本接口，平台实例由 `SetPlatform` 注入，不再有「静态兜底实现」这一层 |
| `internal/uploadroute` | `Resolver`（按 cid 取实例、按 `updated_at` 缓存）、`DBLoader`（单行查询 + 解密）、`Verify`（启动自检表在不在）、`RouteEnabled` |
| 装配 | `main.go` / `cmd/devserver/main.go` / `buildEngine` 三处。**第七十五轮已删除 `TENANT_STORAGE_ROUTE` 开关**：档案解析恒定生效，没有「关掉」这个状态，因此也不存在「开关打开那天才响的雷」 |
| 行为变更 | 只有两处**判定**：`capabilityHandler` 按租户实例判、`signHandler` 按租户实例签。off 下两者等价于旧实现 |
| 生效状态回报 | 出参 `trafficEnabled` 改为 `uploadroute.RouteEnabled()`，对话框顶部提示随之切换；写死 `false` 会在开关打开后继续骗人。第六十二轮补 `activeForTenant` / `inactiveReason`（按企业，五态） |

**键前缀 ⇔ 实例必须同源**（本轮新增的一条硬约束）：

| 写路径 | 键前缀 | 实例 | 为什么不能换 |
| --- | --- | --- | --- |
| 普通上传 / 直传预签名 / 违规图下架覆盖 | `t/<cid>/` | `For(cid)` | 文件属于该租户，nginx 按租户回源 |
| 素材采用（`assets.go`） | `p/library/` | `Platform()` | `p/` 由平台 `/uploads/` 回退段托管；写进客户桶 = 键在平台前缀下、内容在客户桶里 → 404，且是幂等覆盖写，第一次错没人会发现 |
| 小程序码（`wechat.go`） | `p/wxacode/` | `Platform()` | 同上。注意这与「按 staffId 取**凭据**」不冲突：用的是客户 AppID，产出的图仍是平台资源 |

覆盖边界（本轮**不**做，留给下一轮）：

- 翻开关的端到端验收（真桶、真 nginx、真回源）；
- 存量对象回填（P3）：开关打开后**只影响新上传**，老对象仍在平台侧，URL 形态不变所以不会裂图；
- `public_base_url` 的消费方（第一阶段恒空 = 走平台统一入口，由 §3.4 的回源段承接）；
- CDN 刷新按租户分桶（`refreshCDN` 目前按精确 URL 清，统一入口下 URL 已带 `t/<cid>/`，够用）。

> ✅ 第六十二轮已按上面的区分补了 `activeForTenant` + `inactiveReason` 两个字段：
> `trafficEnabled` 只答「配置保存后能不能生效」（进程级），`activeForTenant` 答
> 「这家此刻是不是真的在用自有桶」，未生效时 `inactiveReason` 说明是五种成因里的哪一种
> （未配置 / 未启用 / 驱动是 local / 进程未开路由 / 凭据不完整）——五种成因的处置动作
> 完全不同，只回一个 bool 会让超管拿着 false 去猜。界面顶部提示据此分三态。
>
> 另外补了一条跨包契约守门 `TestLocationPrefixMatchesGoObjectKey`：
> `storage.ObjectKeyFor` 拼出的键前缀必须**等于** `nginxsnippet` 生成的
> `location ^~ /uploads/t/<cid>/` 前缀。两边各自独立拼字符串，任何一边被改
> （`t/` → `tenants/`、location 漏了 cid、rewrite 多剥一层）都是「写进去了、URL 也有、
> 取图 404」，且后台显示正常。这条是 R1 里真正缺的那一环：不是 nginx 语义对不对，
> 而是 Go 侧写的键与 nginx 侧认的路径是不是同一个东西。

守门与验证（第六十一轮实跑）：

- 源码级：`TestUploadWritesRouteByObjectKeyPrefix`（逐文件钉死 `For` / `Platform` 的用法）、
  `TestRegisterFuncsTakeResolver`（五个 Register 签名不得退回 `storage.Uploader`）、
  `TestAssemblyPassesResolverNotUploader`（三处装配都得有两条分支）；
- 单测：`storage/resolver_test.go` 3 条、`uploadroute/resolver_test.go` 9 条（含「读配置失败不回退」
  「禁用行当平台」「按 updated_at 失效」「开关默认侧别」「DBLoader 三态」「Verify 缺表」）；
- 接线：`TestPresignUsesTenantInstanceAndTenantKey`（cid 透传 + `t/7/` 前缀）、
  `TestCapabilityJudgesTenantInstanceNotGlobalConfig`（全局 local + 租户 minio → 可直传）；
- 端到端冒烟（devserver，`TENANT_STORAGE_ROUTE=on`）：无配置行 → `code:0` 落 `t/1/…`；
  有行但凭据空 → `code:1` 且回「已按要求不回退平台存储」；删掉行 → 回到 `code:0`。

### 3.4 平台域名统一入口 + 按租户回源（P2 的接入层）

**这是本设计唯一尚未验证的假设，也是第一阶段最大风险（R1）。**

链路：`/uploads/t/<cid>/<name>` → 平台接入层按前缀反代到该租户桶的公网读域名 → 回源。
字节不经过 Go 服务（`capabilityHandler` 已经写过：大视频经应用服务器中转会拖垮服务）。

必须同步处理的既有事实：

- `deploy/baota/nginx-site.live.conf` 的 `/uploads/` 现在是本地静态托管，且 P1 给它配了
  `public, max-age=31536000, immutable`；改成反代要同步改这里，并**先验证**反代与缓存头不打架；
- 新增 / 修改租户要生成 nginx snippet → `nginx -t` → reload；要有守门脚本对账
  「配置表里 enabled 的租户」与「生成的 snippet」，漏一条就是 404；
- `refreshCDN`（`upload.go:126`）现在只接 URL 列表。统一入口下 URL 带 `t/<cid>/`，
  要么按租户分别 Purge，要么接受清整个 `/uploads/` 会误伤所有租户缓存；第一阶段
  建议 `refreshCDN` 增加 `companyID` 参数，先用平台 refresher 按精确 URL 清。

**第一阶段试点口径**：租户桶公开读 + 单租户试点。私有桶签名已在第八十七轮落地
（仅租户对象；出参不变、读侧跳转，切换后需重载 nginx snippet）；跨地域 CDN、
客户自有域名仍留到后续阶段再评估。

> ✅ **R1 已实测（2026-11-13 / 第五十五轮）**：结论「**有条件成立**」，
> 装置与证据在 `tools/nginx-r1-check/`，完整记录见 `docs/tenant-storage-r1-feasibility.md`。
> 要点：
>
> 1. **本节开头那句「`/uploads/` 现在是本地静态托管」是过时的** ——
>    `nginx-site.live.conf:447-459` 实读为 `proxy_pass http://127.0.0.1:8080`（Go 侧 `r.Static` 出盘）。
>    所以 R1 不是「静态改反代」，而是「在已有反代上按前缀多分几路」，风险面小于本节假设。
> 2. 语义全部通过（36 项断言）：路径映射、租户隔离、`t/50/` 不被 `t/5/` 吞、未配置前缀回落平台盘、
>    状态码分流（404/5xx→`no-store`）、Range/206/HEAD/304、ETag 透传。
> 3. **四个本节没预见的坑**：① location 尾斜杠是隔离边界，去掉就串桶；
>    ② 桶自带 `Cache-Control` 必须 `proxy_hide_header` 藏掉，否则两条并存、CDN 取哪条不确定（已实测复现）；
>    ③ 桶域名在 **reload 时**解析，解析失败 `nginx -t` emerg → 整份配置更新被卡住 ⇒ 生成器必须先做 DNS 预检；
>    ④ HTTPS 桶缺 `proxy_ssl_server_name` 会被拒（实测 421）。
> 4. **阻断项 R1-b**：`takedownMediaCheck` 覆盖写 + `/uploads/` immutable 一年 ⇒ 下架能否生效**完全依赖 Purge**。
>    平台 refresher 打不到客户自有 CDN，所以「开客户自有域名」之前必须先回答「谁负责 Purge 租户自有边缘」。
>    第一阶段口径（公开读桶 + `public_base_url` 留空）下这条不触发，可继续推进。
>
> ✅ **snippet 生成器已落地（同日）**：`backend/internal/nginxsnippet`（渲染 + DNS 预检 + 对账，
> 三条不变量写进包注释与单测）+ `backend/cmd/nginx-snippets`（`render` / `check`）。
> 它只产出 **`location` 段**（不含 map / server），生产上被 include 进 `site.live.conf` 的 `server{}`；
> 三条硬规则：`location ^~ /uploads/t/<cid>/` **带尾斜杠**、`proxy_pass` **不带 URI 部分**
> （键布局只在 `storage.ObjectKeyFor` 定义）、`proxy_hide_header Cache-Control/Expires` 必须在
> `add_header` 之前。**尚未接 `tenant_storage_configs`**（表还没建，属 0044）；
> 渲染/预检/对账三层与数据源无关，建表后只换读取层。


### 3.5 归属与 scope 判定（四个必须钉住的坑）

1. **平台级资源不归租户**：素材采用（`assets.go:155`）、小程序码（`wechat.go:254`）、
   违规下架占位图（`media_check.go:459`）、内容安全送检回写，全部 `ScopePlatform` /
   `company_id=0`，不受 JWT 里的 `companyId` 带跑；`storage_quota.go:76` 的
   「平台自身对象不计量不限配额」继续成立。
2. **下架要带租户**：`takedownMediaCheck` 现在用 `row.ObjectKey` 覆盖却不带租户信息。
   多租户下必须用 `row.CompanyID` 选实例，否则占位图写进平台桶、违规图还在客户桶里在线。
3. **匿名上传必须校验归属**：`uploadCompanyID`（`storage_quota.go:163`）从表单取
   `companyId` 但没校验企业存在 / 状态有效。接 resolver 后必须补校验，不能让伪造的
   `companyId` 把文件写进任意租户桶；`cid=0` 也不许悄悄落到平台桶，要显式拒绝。
4. **配额语义要显式改**：`checkStorageQuota`（`storage_quota.go:74`）按累计字节拦上传。
   租户用自己的桶后成本不在平台，配额应从「限制」改成「计量 / 展示」（或按套餐开关），
   不能继续拦客户自己的空间。这一条不写进设计就会悄悄留下来，变成上线后的怪事。

### 3.6 凭据加密与密钥策略

现成机制在 `internal/pii/pii.go`：`Encrypt` / `Decrypt` / `IsEncrypted` / `SetKey` /
`Reload`，`v1:` 前缀、AES-256-GCM、`base64.StdEncoding`，密钥来自 `PII_ENC_KEY`，
且有启动自检 `UsingPlaceholderKey()`。项目基线是 **写任何 PII 之前必须把密钥定死**（2026-11-13 当时没有 re-key）。第七十一轮曾补 `server tenant-storage-rekey` 只重加密租户云凭据、**不覆盖业务 PII**，所以业务 PII 的时间约束不变；**第七十五轮该子命令已随旧模型一并删除**（档案凭据按产品决策明文入库、仅回显掩码，档案侧不做 re-key）。因此当前结论只剩一条：**业务 PII 的密钥必须在首次写入前定死，且至今没有 re-key 通道**。

**推荐**：抽 `internal/secrets`，用独立的 `STORAGE_ENC_KEY`，不与 PII 共用一把钥匙。
理由：两类数据的保留期、轮换需求、泄露后果都不同；`key_id` 列预留在表里，将来换钥匙
只需按版本解密重加密，不必动 PII。代价是要复制一套启动自检与守门。

**降级路径**：直接复用 `pii.Encrypt/Decrypt` + `PII_ENC_KEY`（省事、已有测试覆盖），
但必须在评审时写进文档：钥匙与 PII 绑定、将来分离要引入 `v2:` 前缀 + 全量重加密。
不能等写进去了才发现。

界面沿用 `CompanyWXApp`（`models.go:467`）口径：凭据只写不读、回掩码、提交才覆盖。
连通性自检（HEAD / PUT 一个探针对象）结果落 `status` / `last_error`；
**错误原文不进审计**——与 `refreshCDN`（`upload.go:121`）同口径，刷新 / 连接错误常带
连接串或签名 token，审计表泄密比不记更糟。

### 3.7 审计与前端对账

- 新增动作常量（`internal/audit/audit.go`）：`company.storage_config.update`、
  `company.storage_config.test`、`tenant_storage.resolve_failed`；
- 同步 `frontend/src/api/audit.ts` 的 `ACTION_LABELS`。`frontend/src/api/audit.spec.ts:41-46`
  会把后端常量与前端标签逐字对账，漏一个必红；
- 配置类动作要能回答「哪个平台超管、替哪家企业、改了什么」：记录操作者与目标
  `company_id`，但**不记凭据、endpoint、连接串、签名 token 或自检错误原文**（§3.6 口径）。
  企业管理员硬调被 403 拦截的请求不产生配置变更，也不写成「操作成功」。

### 3.8 与 P1 边缘缓存的关系

- 五条公开只读接口的边缘缓存（`cdnCache(c)`，TTL 由后台「系统设置 → 小程序 →
  公开接口缓存时长」配置，默认 0 = 关闭、可显式开启）应在 `Resolve` **之后**发出；
  第六十九轮之前响应里都是平台统一入口 URL；
- `staffId → company_id` 是确定映射，且 `staffId` 进 cache key ⇒ 不会跨租户串号；
- 改动后必须重跑 CF 行为验收：五条路径 + 错误分支 `BYPASS` + 查询串不折叠。

> **第六十九轮订正（2026-11-14）**：初稿还有一条「开放客户自有域名时，cache key
> 必须含 `Host`，否则同一 `staffId` 在 A / B 两个域名下会复用同一份响应 → 串图」。
> 按落地实现**依据和结论都要改**：出参 origin 只由 `company_id` 决定
> （`handler.publicOriginState` 读的是配置行，**不读 `c.Request.Host`**），
> 同一家企业在任何 Host 下拿到的响应字节完全相同，按 `Host` 分片只会把缓存打碎，
> 并不解决串号。
>
> 真正的风险是**响应本身按租户变了**：9 条公开 GET 里 5 条在显式开启后可带边缘缓存，
> A 企业（有客户域名）与 B 企业（平台入口）走同一条路由，现在会返回不同域名的绝对 URL。
> 若接入层忽略 query string 折叠缓存，A 的客户域名响应会被发给 B 的访客 →
> 图全裂，且只在缓存 TTL 窗口内出现，事后极难复现。
>
> 因此硬要求是 **cache key 含租户维度**（小程序这批 GET 都带 `?companyId=`；
> `/api/card` 按全局唯一的 `staffId` 定位），且**绝不折叠 query string**；
> `Host` 只在将来「同一 URL 按 Host 返回不同内容」时才需要入键。
> 这是翻 `TENANT_STORAGE_ROUTE` 之前必须确认的接入层项，已同步进
> `docs/tenant-storage-url-boundaries.md` §3.1 与 R6。

---

## 4. 分期与验收

| 期 | 交付 | 验收判据 | 守门 |
| --- | --- | --- | --- |
| **P0** | `Ref` / `Resolve` / 统一对象键；写入侧只写 objectKey；读取侧兼容三种历史形态 | 存量数据零裂图；新上传库里是 objectKey；`upload_base_url` 改动不再影响存量 | `TestResolveKeepsLegacyAbsoluteURL`、`TestLegacyUploadsRelativeURL`、`TestNoFullURLWrittenToBusinessColumns` |
| **P1** | `0044` 建表 + 模型进 `model.All()` + 配置界面（掩码 / 自检 / 审计，仅平台超管可见可写） | 装完零业务数据；配置写库为密文；改错能改回来；**企业管理员读写一律 403 且不产生变更** | 迁移只建表守门；`audit.spec.ts` 常量对账；配置路由必须挂 `PlatformAdminMiddleware` 的源码级守门；企业管理员越权集成测试 |
| **P2** | `UploaderResolver` + 5 处注入 + 三处组装同步 + 接入层反代试点 | 单租户新对象落在自己桶；其它租户不受影响；配置错显式失败且不落平台盘 | `TestResolverFailureDoesNotAffectOtherTenants`、`TestTenantUploadNeverFallsBackToPlatformLocal`、`TestAnonymousUploadRejectsForeignCompanyID`、nginx snippet 对账 |
| **P3** | 存量搬迁命令（dry-run / force / rollback，记录 `old_url → object_key → config`） | 可搬过去、可搬回来；对象不删；失败可重跑 | 搬迁幂等 + 反向验证 |
| **P4** | 密钥轮换、审计前端标签、配额口径、数据保留 / 解约后清理策略 | 换钥匙后老配置仍可解；解约租户数据按策略清理 | `key_id` 分支覆盖 |

> **P1 进度（2026-11-13 第五十八轮）**：前两项已落地（迁移 0044 + 模型进 `model.All()`，
> 生成器可读），**配置界面与写接口未做**。已落地的守门见 §3.2「守门清单」；
> 后半段（掩码回显 / 自检按钮 / `PlatformAdminMiddleware` / 越权集成测试）仍是待办。
>
> **P1 完成（2026-11-13 第六十轮）**：P1 五项交付**全部落地**——迁移 0044、模型、
> 配置写接口（四个）、后台配置界面（`TenantStorageDialog.vue`，入口在「企业管理 → 存储」）、
> 掩码回显 + 自检 + `PlatformAdminMiddleware` + 越权集成测试。验收判据逐条对齐：
> 装完零业务数据 ✅（迁移只建表）；配置写库为密文 ✅（`pii.Encrypt`，测试断言 `v1:` 前缀）；
> 改错能改回来 ✅（PUT 覆盖 / DELETE 切回默认）；企业管理员 403 且零变更 ✅
> （`TestTenantStorageTenantAdminForbidden`）。
> 仍未做的是 P1 里的**非交付项**：`public_base_url` 与 `key_id` 的消费方（自有域名 / 密钥轮换），
> 以及私有桶。这三项都不是「漏了」，是明确排到 P2/P4。
>
> **P0 进度（2026-11-13 第五十九轮）**：P0 的验收判据「新上传库里是 objectKey」**已达成**。
> 出参侧 9 条公开 GET + 后台五组出口（第五十三 / 五十七轮）、写入侧 12 个业务表单写入点
> （第五十九轮）全部接好，`upload_base_url` 改动对存量不再有影响。剩余未做的是 P3 存量搬迁。
> 守门名对账：§4 表里写的 `TestResolveKeepsLegacyAbsoluteURL` / `TestLegacyUploadsRelativeURL` /
> `TestNoFullURLWrittenToBusinessColumns` 实际落地为
> `TestResolveRefKeepsLegacyAbsoluteURL` / `TestResolveRefLegacyUploadsRelativeURL`
> （`storage/ref_test.go`）+ `TestResourceRefWriteSiteCounts` / `TestResourceRefWriteNormalizesLocalPath`
> （`handler/resourceref_test.go`）。第三个名字没有直接对应物：它原本设想的「源码级扫描业务列赋值」
> 被拆成两件更可靠的事——写入点数对账（数量变了必红）与端到端落库断言（真的查库）。

> **P3 进度（2026-11-13 第六十四轮）**：P3 拆成「计划 / 执行」两层，**计划层已交付**——
> `storage.PlanNormalize` + `internal/refmigrate` + `cmd/storage-backfill plan`，
> 并在真实 MySQL（44 个迁移 + 13 张表 31 条引用）上取证：15 条待搬、去重 12 个对象、
> 6 条需人工。命令只读（九张表校验和盘点前后逐字节不变）。
> **执行器仍未全部完成**，本节验收判据「可搬过去、可搬回来；对象不删；失败可重跑」原样保留，等执行器落地时逐条校验。
> 详见 §3「✅ 第六十四轮」。
>
> **P3 执行器（2026-11-13 第六十五轮）**：`apply` / `rollback` / `status` 已交付，
> 台账落迁移 `0045_storage_backfill_refs`。**消费同一份计划 JSON，不重扫库**，
> 并逐条做过期检测（库值不是计划的 Raw 就整批停下）。分成两段：
> ① 复制对象（只增不删、临时文件 + rename 原子落盘）；
> ② 改库 + 记台账（**同一个 MySQL 事务**，用 gorm callback 注入记账失败做过原子性反向验证）。
> `writeRef` 是比较并交换，预检到提交之间有人改库也不会被覆盖。
> 真实 MySQL 8.0 取证：dry-run 零写入 → apply 3 条引用 / 1 个对象 → 重跑零改动 →
> rollback 后九张业务表 `CHECKSUM` 与搬迁前逐字节一致、对象仍在；
> 四种拒绝场景（含异常条目的全量计划 / 过期计划 / 篡改目标键 / 目标半截对象）均退出码 2。
> **P3 真桶适配器与存量对象灰度（2026-11-14 第六十六轮）**：`apply --target-store tenant`
> 已交付。目标端按 `company_id` 读 `tenant_storage_configs`、解密凭据、组装 minio-go
> 客户端（`StatObject`/`GetObject`/`PutObject`）；源端仍是平台本地盘。
> 上传侧与回填侧**共用 `storage.S3BucketLookup` 单点判定路径风格**（host_header →
> `BucketLookupPath`/`BucketLookupDNS`），不许任一侧用 SDK 默认的 Auto 猜——
> 第六十三轮真桶实测的 `400 InvalidBucketName` 就是猜错的代价，有源码级守门钉住。
> `DBLoader` 的 `(nil, nil)` 在上传链路意为「走平台」，在回填链路被转成**显式错误**：
> 缺配置 / 未启用 / driver=local / 解密失败一律整批停下，绝不回退平台盘。
> `tools/backfill-e2e/`（versitygw + 真 MySQL 8.0）37 条断言全绿：dry-run 零写入 →
> 真 `PutObject`（签名 GET 取回的 sha256 与源逐字节一致）→ 重跑 0/0 →
> rollback 后九张业务表 `CHECKSUM` 与搬迁前逐字节一致、对象仍在（R5）→ 三个负例。
>
> **P3 源端补齐（2026-11-14 第六十七轮）**：`apply --source-store s3 --target-store tenant`
> 已交付，四种源 / 目标组合都合法，两个默认值仍是 `local`（第六十五轮既有命令不改照常跑）。
> 平台源复用 `storage.NewMinioUploader` 且**省略路径风格变参**——平台侧没有
> `company_id` / `host_header`，套租户那套 `S3BucketLookup` 反而会与上传侧分叉；
> 源键是 `legacyRel` 推出的历史裸相对键（**不加 `p/`**），源端只读（`Put` 显式拒绝）。
> 配置走 `config.Load()` + `sys_setting` **只读覆盖**（不调 `setting.Init`，避免
> `seedDefaults` 往业务库写）；凭据只从配置读，不进命令行。
> 源端没有 `Put` 兜底，而 S3 的 `HEAD` 不带 body 分不出桶不存在 / 对象不存在，
> 因此 `PlatformS3Source` 用 `BucketExists`（`sync.Once` 缓存）把两者分开报。
> `tools/backfill-e2e/run-s3-source.sh`（versitygw + 真 MySQL 8.0）**74 条断言全绿**：
> 「双量尺」字节证据（桶内 A / 本地诱饵 B / `p/` 前缀诱饵 C，客户桶必须 `==A`、`!=B`、`!=C`）、
> env 错误诱饵 + 界面正确值（证明覆盖生效）、签名 GET 字节一致 → 重跑 0/0 →
> status 台账 → rollback 校验和一致（R5）→ 13 个负例；另有 4 处端到端反向验证必红、
> 还原后 74 条全绿，第六十六轮 `run.sh` 37 条回归全绿。
>
> **仍未做**：`driver=oss` 源显式拒绝；虚拟主机风格且 `hostHeader` 与 `endpoint` 不是同一域名时
> 显式拒绝（回填不经 nginx，改不了 Host/SNI）；非云厂商桶，TLS/SNI、CDN、CORS
> 仍只有有限证据；平台桶走 `BucketLookupAuto`，只在 IP 端点上实测过。
> P4 剩余（**以本节末尾第六十九轮的订正为准**）：`key_id` 轮换、配额口径、
> 解约后清理策略。`public_base_url` / `public_read` 的配置面与运行时硬消费已在
> 第六十八轮闭环，**出参侧按租户选 origin 已在第六十九轮闭环**；
> 「审计前端标签」经复核早在第六十轮就闭环，从待办里划掉。
> `TENANT_STORAGE_ROUTE` 默认值**仍是 off**：代码侧前置已齐，
> 但翻它属于运营动作（多租户并发 / 配额 / CDN Purge 归属 / 灰度批次），需单独决策，
> 不在本轮自动发生。

> ✅ **第六十八轮（2026-11-14）：P4 自有域名与公开读——配置面收敛 + 修掉一处架构错接**
>
> 侦察先推翻了两条旧口径：① §3.2 写的「`public_base_url` / `public_read` / `key_id`
> 三列建了但当前无人消费」只对了一半——`uploadroute.DBLoader` 从第六十轮起就在读
> `PublicBaseURL`，且用它覆盖 `Config.BaseURL`；② P4 剩余项里的「审计前端标签」其实
> 早已闭环（`ACTION_LABELS` 三个 `storage.config.*` + `audit.spec.ts` 跨端对账）。
>
> **四个不能退的决定**：
> 1. **修掉 `public_base_url` 的错接**。它是**访客侧 origin**，不是「上传接口返回的
>    URL 基址」。旧实现覆盖 `Config.BaseURL` 后，上传返回 `https://img.cust.com/t/5/x.jpg`；
>    写入侧 `normalizeResourceRef` 用平台 `cfg.UploadBaseURL` 剥不掉、URL 里也没有
>    `/uploads/` 段 → `NormalizeOrKeep` 判成外链**原样写库**，库里从裸键退回绝对 URL，
>    `media_check` 反推键失败。这个雷在 `TENANT_STORAGE_ROUTE=off` 时不响，翻开关那天才响。
>    现在 `BaseURL` **恒**为平台统一入口，`public_base_url` 只登记进 `Config.PublicOrigin`。
> 2. **origin 规则单点**。`storage.ValidatePublicOrigin`（`public_origin.go`）同时是后台
>    写入校验与 `ResolveRef(raw, origin)` 出参 origin 的裁判；`ref.go` 里那份私有
>    `cleanOrigin` 已删除。两套规则漂移的表现是「后台说存成功、端上拼出带路径的怪地址」，
>    且没有任何报错。
> 3. **`public_read` 变成运行时消费**。历史上 `uploadroute.build` 显式拒绝私有桶；
>    第八十七轮起只对平台自身档案保留该拒绝，租户私有桶改由读侧签名跳转消费。
>    此前只有写入侧 `validateTenantStorageRow` 会看，库里被手工改成 0 时运行时
>    照样按公开读拼 URL、零报错。回填侧 `TenantTargetFor` 不调 `build`，不受影响
>    （凭据在手就能写对象），由 `TestTenantTargetForIgnoresPublicReadAndOrigin` 钉住。
> 4. **不假装自有域名已经承载流量**。出参侧按租户选 origin（`ResolveRef` 的 origin
>    参数）尚未接入，动它会改端上契约、牵动 9 条公开 GET 与 `/api/public/settings`。
>    因此出参 `publicBaseUrlActive` **恒 false**、`publicBaseUrlNote` 给出未生效原因与
>    启用前要做的接入层配置；表单填了值当场显示 warning。填了以为生效比不填更坏。
>
> **边界订正**：`hostHeader` 是回源侧 Host / TLS SNI，`public_base_url` 是访客侧 origin，
> 两者正交。`snippet.go` / `s3store.go` 的拒绝规则**保留**（回填不经 nginx 改不了 Host/SNI，
> 放宽会静默写错域名），只把「客户自有域名属于下一阶段」这句误导文案换成现阶段可照做的
> 替代路径：自有域名填 `public_base_url`，回源改路径风格（hostHeader 留空或等于 endpoint）。
>
> **交付物**：`storage/public_origin.go` + 单测；`handler/tenant_storage.go` 写入 / 出参 /
> 审计 Detail；`uploadroute/resolver.go` 的 `Config` 与 `build`；`nginxsnippet/snippet.go`、
> `refmigrate/s3store.go` 文案；前端 `tenantStorage.ts` / `TenantStorageDialog.vue`；
> `docs/openapi.yaml` 两处 schema；`backend/README.md`。另把 `ref_p0a_guard_test.go`
> 的接线守门改成**先剥整行注释**并加「至少抓到 20 处」读数兜底——本轮注释里写了
> 一句 `storage.ResolveRef(` 就被旧守门误判成真实调用，正是「扫代码别扫注释」那条坑。
>
> **10 组反向验证**全部「注入坏实现必红 → 还原复绿 → sha256 零漂移」：错接 BaseURL /
> 绕过 `public_read` / 另写 origin 校验 / 守门不剥注释 / 文案改回「下一阶段」/ 摘掉库里
> 坏值兜底 / 放宽 Host 边界 / 把恒 false 改 true / 前端跨端契约 / 放行带路径 origin。
> 取证细节见 `docs/commercial-readiness.md` 第六十八轮。
>
> **仍未做**：`key_id` 轮换、**出参侧按租户选 origin（自有域名真正承载流量）**、配额口径、
> 解约后清理策略。`driver=oss` 源与「虚拟主机风格且 hostHeader 与 endpoint 不同域名」
> 仍显式拒绝。`TENANT_STORAGE_ROUTE` 默认值**仍是 off**，本轮没有翻。
>
> （以上是第六十八轮当时口径，「仍未做」里的出参侧已在第六十九轮闭环。）

> ✅ **第六十九轮（2026-11-14）：出参侧按租户选 origin——`public_base_url` 真正承载流量**
>
> 上一轮写死的 `const publicBaseURLActive = false` 已删除。用户本轮选的方向是
> 「让 `company_id → public_base_url` 真正进出参链」，而不是各 handler 各拼域名。
>
> **五个不能退的决定**：
> 1. **显式 `model.Origin`**。`type Origin struct { Base string; CompanyID int64 }`
>    + `PlatformOrigin()`；`ResolveResourceRef(raw, o)` / `ResolveResourceRefs(list, o)` /
>    六个模型 `ResolveRefs(o)` 全部显式传参。出参点 26 处，隐式 context 取值
>    漏接一处就是跨租户串号；显式传参漏改一处直接编译不过。
> 2. **按对象归属分流**。`storage.ResolveRefForTenant(raw, origin, companyID)`
>    只给 `ParseRef` 判 `ScopeTenant` 且 `CompanyID == companyID` 的新键用客户域名；
>    `p/` 平台对象（素材库 / 小程序码 / 下架占位图 / 访客未登录头像）、历史无前缀裸键、
>    `/uploads/` 老相对路径、合法外链、别家租户 `t/9/...` 全走平台入口。
>    客户域名回源只覆盖 `/uploads/t/<企业id>/`，无差别拼域名会让切量当天全站裂图。
> 3. **单点判定 + 生效滞后于对象真进客户桶**。`handler/publicorigin.go` 的
>    `publicOriginState(row)` 复用 `tenantStorageActive(row)`（开关 on / enabled /
>    driver 非 local / 凭据完整 / `publicRead` / 域名合法），后台 `publicBaseUrlActive`、
>    9 条公开 GET 的 origin、`/api/public/settings` 诊断态全部同源，
>    结构上杜绝「后台绿勾、访客裂图」。刻意不缓存，PUT 改配置立刻实况生效；
>    读库失败打 `[STORAGE][WARN]` 并退回平台入口（平台 nginx 仍有该租户回源，不裂图）。
> 4. **诊断出口不猜租户**。`GET /api/public/settings?companyId=5` 才回传根级
>    `assetOrigin` / `assetOriginActive` / `assetOriginNote`；冷启动不带参数，
>    无条件下发会按缺省企业串号。这三个字段是运维诊断，不参与端上 URL 拼接。
> 5. **后台出口一律平台零值**。`content.go` 十处 `ResolveRefs` 与员工导出传
>    `model.PlatformOrigin()`；`/api/card` 只按 `staffId` 定位、租户取 `e.CompanyID`，
>    绝不读访客可改的 `?companyId=`；小程序「我的」页与公开 GET 同口径。
>    9 条公开 GET 的解析仍全部在 `cdnCache(c)` **之前**完成。
>
> **端上契约零改动**：小程序 `assetUrl` 对 `^https?://` 原样返回，后端从相对
> `/uploads/...` 换成绝对客户域名 URL 无需改端上代码；新增
> `miniprogram/tests/public_origin_asset_url.spec.ts` 直接 import 真实
> `../utils/request`，不用 mock（mock 只写「我以为的行为」，是假绿）。
>
> **cache key 判据订正见 §3.8**：不是 `Host`，是租户维度 `companyId` / `staffId`
> 且绝不折叠 query string；翻开关前必须在接入层确认。
>
> **守门**：`TestPublicOriginWiringGate` 按 `r.GET("/api/...")` 路由块逐个对账
> （公开必须含 `publicOriginFor(`、不许 `PlatformOrigin()`；后台反过来）
> +「至少 9 条」读数兜底；`handler/publicorigin_test.go` 真发请求证明
> 「无绑定 → `/uploads/t/1/logo.png`、条件齐全 →
> `https://img.cust.com/uploads/t/1/logo.png`」，且 `p/...` 平台对象不误换。
> 7 组反向验证全部「注入整套坏实现 → 必红 → 还原复绿 → sha256 零漂移」。
> 取证细节见 `docs/commercial-readiness.md` 第六十九轮。
>
> **本轮边界**：当时是零行为变更——`TENANT_STORAGE_ROUTE` 默认 off 时每家都返回
> `model.PlatformOrigin()`，出参与第六十八轮逐字节一致。**第七十五轮删掉开关后
> 这条边界不再存在**：档案绑定即刻生效，`publicOriginFor` 的入参也从
> `(db, cid)` 收成 `(cid)`。**翻开关前**必须确认
> 接入层 cache key 含租户维度、客户域名证书与 `/uploads/t/<企业id>/` 回源规则、
> 以及 R1-b 的「谁 Purge 租户自有边缘」——这三条在开关删除后**依然要逐条确认**，
> 只是从「打开前的检查单」变成「绑定客户域名时的检查单」。
> **仍未做**：`key_id` 轮换、解约后清理策略；
> （「配额口径」当时列在这里，现已由 `storage_quota.go` 解决：自有桶企业不计量、不受平台配额硬拦；
> 剩下没定的是**按量计费规则**，属商务问题不是代码缺口。）
> `driver=oss` 源与「虚拟主机风格且 hostHeader 与 endpoint 不同域名」仍显式拒绝。

**门禁纪律照旧**：`gofmt` → `golangci-lint` → `go test ./...` → `vue-tsc --noEmit`
（需 `NODE_OPTIONS=--max-old-space-size=4096`）→ 全量 Vitest（`--pool=threads`）→
`eslint .` → `vite build --outDir dist-check-*` → nginx-check → `git diff --check`，
串行不并行（并行会 137）。新增接口必进 `runAPIFlow`；每个新守门都要做反向验证
（注入坏改动必红、还原后零漂移）。上线必同步 `migrations/` 顶层全部 `*.sql`；
2026-11-25 起顶层只留纯净基线 `0001_init.sql`，`history/` 是历史增量归档——
全新部署用 `rsync --exclude=history/`，升级部署才带 `history/`；已按 0001..0062
记账的旧库启动时自动切 `history/`，不必手设 `WEICHUAN_MIGRATIONS_DIR`。

---

## 5. 验收清单（不以毫秒衡量）

1. 切到租户自有桶后，新上传对象能在该租户桶里 HEAD 到 200，库里是 `t/<cid>/...`；
2. 把该租户配置改错 → 上传显式 `code=1`，其它租户上传照常，平台本地盘不出现该租户文件；
3. 关掉配置切回平台默认 → 老对象仍可访问（搬迁可逆）；
4. 匿名上传带合法 `companyId` 落到正确租户桶；伪造 / 不存在的 `companyId` 被拒；
5. 素材采用、小程序码、违规下架占位图仍落在平台桶，不进任何租户桶；
6. 公开读桶下，小程序 / 管理端不新增合法域名，现有页面图片、视频、`_thumb` 全绿
   （第八十七轮补充：若租户桶改为私有读，读侧 302 到桶域名，小程序须把该桶域名
   加入 `downloadFile` 合法域名，否则海报生成取不到图；这一条不适用于私有桶）；
7. 配置界面不回显密钥，审计里没有凭据 / 错误原文；
8. 以企业管理员身份访问配置页被路由守卫挡下、菜单里没有入口；直接拿接口地址带该企业管理员
   令牌硬调 CRUD / 自检 / 启停 / 搬迁，全部 `code=403`，配置表零变更；
9. 以平台超管身份替某企业改配置，审计里能查到操作者与目标 `company_id`，且不带密钥原文。
10. 该企业自有域名生效后，只有 `t/<本企业id>/...` 的对象 URL 换成客户域名；
    `p/` 平台对象、历史无前缀裸键、合法外链、别家租户键仍走平台统一入口；
    `/api/admin/*` 后台预览不受客户证书 / 回源规则影响；
    不带 `companyId` 的 `/api/public/settings` 不回传任何 `assetOrigin*` 诊断字段；
    接入层缓存不得折叠 query string（否则 A 企业的域名响应会发给 B 企业访客）。

---

## 6. 风险登记

| # | 风险 | 处置 |
| --- | --- | --- |
| **R1** | **nginx 按租户反代尚未验证**：现有 `/uploads/` 是本地静态 + immutable 一年，改反代要动线上接入层，且私有桶要签名 | 第一阶段单租户 + 公开读桶试点，先在测试环境 `nginx -t` + 行为验收跑通再铺开；不通则退回「客户自有域名开关」路线重新评审，**不硬上**。**2026-11-13 已实测：有条件成立**（`tools/nginx-r1-check/` 36 项断言全绿；断言里同时钉住尾斜杠隔离、头叠加、DNS 与 reload、SNI 四条），遗留阻断项 R1-b（下架覆盖 × 租户自有 CDN 的 Purge 归属）见 §3.4 与 `docs/tenant-storage-r1-feasibility.md` |
| R2 | 静默降级被沿用为租户兜底 → 数据主权叙事失效且无人察觉 | 租户解析失败必须显式失败 + 审计；平台级降级仅服务 `company_id=0` |
| R3 | URL 契约双轨：小程序 `assetUrl` 绝对原样返回、管理端 `thumbnailURL` 按 URL 末位插 `_thumb` | `Resolve` 统一出参；`_thumb` 派生规则前后端对账守门 |
| R4 | 平台级资源被 JWT `companyId` 带跑 | scope 显式枚举，四类平台资源单测逐个钉住 |
| R5 | 解约 / 换桶后对象残留在平台桶，或搬迁把旧 URL 洗没了 | P3 保留 `old_url` 记录 + rollback；对象只复制不删除 |
| R6 | CF Purge 按租户误伤 / 漏清；P1 边缘缓存（显式开启后）跨租户串号 | 刷新带 `companyID`；**第六十九轮订正**：按租户选 origin 后响应按企业变化，cache key 必须含 `companyId`（`/api/card` 为全局唯一 `staffId`）且**绝不折叠 query string**，`Host` 不是判据（origin 只看 `company_id`，见 §3.8）；R1-b「谁 Purge 租户自有边缘」仍未解决 |
| R7 | 密钥与 PII 绑定、将来无法独立轮换 | 推荐独立 `STORAGE_ENC_KEY` + `key_id`；若复用必须写进评审结论 |
| R8 | 新 `RegisterX` 漏改 devserver / `handler_test.go` → 静默 404 | 三处同步清单 + 源码级守门 |
| **R9** | **权限误放开**：新配置接口照抄 `RegisterStorage` 的 `AuthMiddleware(db,"admin")`，企业管理员就能改客户云凭据；或前端只藏菜单、后端没拦 | 用户已拍板「只有平台超管代填」（§1.1）；P1 加源码级守门 + 企业管理员 403 集成测试，前端 `platformOnly` 只当体验层 |

---

## 7. 本轮边界

- 只核准了代码事实、写了本设计稿；**未改生产代码、未写迁移、未动线上 nginx**；
- 未跑全量门禁（没有代码改动）；
- 存量业务数据零改动；
- 下一步需要用户确认一个决策后才能进入 P0，见对话。

> ✅ **订正（2026-11-13 14:04）**：该决策点**已闭环**。用户明确：「平台超管代填，这种权限
> 肯定不能放给企业管理员的」。已写进 §1.1、§3.2、§3.7、§4、§5、R9，并同步
> `docs/commercial-readiness.md` 第五十二轮。
>
> 因此 P0 可以开工，且按「零行为变更、可逆」拆两步：
> **P0a** 只落 `backend/internal/storage/ref.go` 的纯函数与守门单测（不接任何 handler，
> 线上行为零变化）；**P0b** 先扫出所有把上传 URL 写库的业务边界并立源码级守门，
> 再谈接入 `NormalizeRef` / `ResolveRef`。
>
> 第一阶段试点口径（单租户 + 公开读桶，§3.4）是设计默认值，进入 P2 前复核，不阻塞 P0。
>
> ✅ **补充（2026-11-13 / 第五十八轮）**：本轮只做「表 + 读」——迁移 0044、模型、
> repository 映射、生成器 `--dsn`、以及全部守门。**没有**写接口、没有后台界面、
> 没有接线到上传链路，因此对现行数据与线上行为零变更（本表无人写入 = 零行 =
> 生成器输出与手写 JSON 时一致）。
>
> 明确的下一步顺序（不可颠倒）：
> 1. ③ 写入侧 `NormalizeRef` 收敛——必须先做到「一个 env 能回滚」；
> 2. 配置写接口 + 后台界面（仅平台超管，挂 `PlatformAdminMiddleware`）；
> 3. `UploaderResolver` + 5 处注入（P2），此时表里的配置才开始真正承载流量；
> 4. 存量回填 P3。
