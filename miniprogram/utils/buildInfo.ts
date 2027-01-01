// 小程序前端构建标识：用于真机排查「改了没生效」时区分「前端包旧」还是「后端配置旧」。
//
// 背景（2026-12-10）：分页指示条高亮改成浅灰后，开发者工具（develop，连本机 devserver）
// 显示正确、体验版（trial，连线上）仍是主题蓝。查证发现线上配置与 CDN 都已正确下发
// lightGray，根因是体验版上传的是改造前的旧代码包——旧包根本没有 dot-color-lightGray
// 这条 WXSS 规则，高亮恒为主题色。这类问题没有版本回显就只能靠猜。
//
// 用法：上传体验版 / 正式版前跑 `bash scripts/stamp_mp_version.sh`，它会把当前 git 短 hash
// 和日期写进本文件的 BUILD_HASH / BUILD_TIME。上传后在「我的」页长按底部版本号，
// 弹窗会同时显示这里的 BUILD_HASH 与后端 public_cache_version：
//   - BUILD_HASH 不是最新提交 → 前端包旧，重新上传；
//   - BUILD_HASH 最新但配置不对 → 查后端配置 / 缓存。
//
// 注意：这是手动盖章，不是编译期自动注入——小程序源码直传、无 build 步骤，
// 每次上传前执行脚本即可。未盖章时显示 'dev' 占位，提示使用者别拿它当正式版本判据。

/** 上传前由 scripts/stamp_mp_version.sh 写入的 git 短 hash；未盖章为 'dev'。 */
export const BUILD_HASH = '8780bd07'

/** 盖章日期（YYYY-MM-DD）；未盖章为空串。 */
export const BUILD_TIME = '2027-01-01'
