// 小程序代码上传脚本，由 Go 端（internal/mpupload）以 node 执行。
//
// 为什么上传要在 Node 里做：微信官方只提供两条上传途径——开发者工具（GUI）与
// miniprogram-ci（Node 模块，从开发者工具抽离的编译上传能力）。自营小程序没有
// 纯 HTTP 上传接口（wxa/commit 只服务第三方平台代开发），所以后端要么调 Node，
// 要么自己复刻编译+打包+签名的整套流程。选前者。
//
// 协议：Go 从 stdin 喂一份 JSON，本脚本把结果以固定前缀打到 stdout 最后一行。
// 用前缀而不是「只打印 JSON」，是因为 miniprogram-ci 自己会往 stdout 打编译进度，
// 不能假设 stdout 里只有我们的内容。
//
// 输入 JSON：
//   { appid, projectPath, privateKeyPath, version, desc, robot }
// 输出（stdout 最后一行，前缀 __WEICHUAN_MP_UPLOAD__）：
//   { ok: true } 或 { ok: false, error: "..." }
//
// 注意：privateKeyPath 是 Go 写好的临时文件（0600，用完即删），密钥本身不进 argv、
// 不进 stdout、不进任何日志——argv 会被 ps 看到。

const cp = require('child_process')

const SENTINEL = '__WEICHUAN_MP_UPLOAD__'
// miniprogram-ci 的 forkProcess 对编译子进程调用了 child.unref()：父进程在等
// TASK_DONE 的 IPC 消息期间若没有其他 ref 的 handle，Node 会判定事件循环已空，
// 以 exit 0 静默退出——ci.upload() 的 Promise 永远不 settle，结果行也打不出来
// （Go 侧表现为「上传结果无法解析（stdout 未见结果标记）」）。
// 用一个 ref 的保活计时器撑住事件循环，直到 ci.upload() 结束或触发硬超时。
const KEEP_ALIVE_MS = 1000
// 硬超时略小于 Go 侧 DefaultTimeout（5 分钟），确保网络真挂死时也能回结构化
// 错误，而不是把 5 分钟耗完只留一句「进程已被终止」。
const UPLOAD_HARD_TIMEOUT_MS = 4 * 60 * 1000
const keepAlive = setInterval(() => {}, KEEP_ALIVE_MS)
let hardTimeout = null
let uploadSettled = false

// 编译子进程（miniprogram-ci 的 forkProcess 起的 summer-compiler node，RSS 峰值
// 约 600MB）由我们包一层：上传还没结束时若它被信号杀掉（典型是服务器内存不足
// 触发内核 OOM，SIGKILL）或非零退出，必须立刻失败并说清原因。否则 miniprogram-
// ci 的 taskMap 永远等不到 IPC 响应，ci.upload() 挂到 4 分钟硬超时，还误报成
// 「微信接口未返回结果」，把真正的内存问题藏起来。
// 同时：上传结束（成功/失败）时把残留的编译子进程收掉——它们可能还占着几百 MB，
// 放任不管会拖慢甚至压垮下一次上传。
const children = new Set()
function killChildren() {
  for (const child of children) {
    try {
      child.kill('SIGKILL')
    } catch (e) {
      // 已退出的子进程 kill 会抛 ESRCH：忽略，集合随后清空
    }
  }
  children.clear()
}
const origFork = cp.fork
cp.fork = function (...args) {
  const child = origFork.apply(this, args)
  children.add(child)
  child.once('exit', (code, signal) => {
    children.delete(child)
    if (uploadSettled) return
    if (signal || (typeof code === 'number' && code !== 0)) {
      uploadSettled = true
      finish()
      emit({
        ok: false,
        error:
          `编译子进程异常退出（code=${code}, signal=${signal}）：` +
          '可能是服务器内存不足被系统杀掉（OOM），请先检查服务器内存 / swap 再重试',
      })
      process.exit(1)
    }
  })
  return child
}

function finish() {
  clearInterval(keepAlive)
  if (hardTimeout) clearTimeout(hardTimeout)
  killChildren()
}

const ci = require('miniprogram-ci')

function emit(obj) {
  process.stdout.write(SENTINEL + JSON.stringify(obj) + '\n')
}

async function main() {
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) raw += chunk

  let cfg
  try {
    cfg = JSON.parse(raw)
  } catch (e) {
    finish()
    emit({ ok: false, error: 'Go 端传来的配置不是合法 JSON：' + e.message })
    process.exit(1)
  }
  for (const k of ['appid', 'projectPath', 'privateKeyPath', 'version']) {
    if (!cfg[k]) {
      finish()
      emit({ ok: false, error: '缺少参数 ' + k })
      process.exit(1)
    }
  }

  const project = new ci.Project({
    appid: cfg.appid,
    type: 'miniProgram',
    projectPath: cfg.projectPath,
    privateKeyPath: cfg.privateKeyPath,
    // node_modules 不进包：小程序源码目录里可能有为装 typescript 编译器而存在的
    // node_modules，把它传上去只会让包变大、并可能带上与本项目无关的依赖。
    ignores: ['node_modules/**/*'],
  })

  const opts = {
    project,
    version: cfg.version,
    desc: cfg.desc || '',
  }
  // robot 是「哪台 CI 机器人传的」（1-30），只影响体验版二维码的归属展示。
  // 不传时 miniprogram-ci 用自己的缺省，这里不替它决定。
  if (cfg.robot) opts.robot = cfg.robot

  hardTimeout = setTimeout(() => {
    uploadSettled = true
    finish()
    emit({ ok: false, error: '上传等待超时（4 分钟）：miniprogram-ci 未返回结果' })
    process.exit(1)
  }, UPLOAD_HARD_TIMEOUT_MS)

  await ci.upload(opts)
  uploadSettled = true
  finish()
  emit({ ok: true })
}

main().catch((e) => {
  uploadSettled = true
  finish()
  // 只取 message：ci 的错误对象里可能挂着整个编译上下文，全序列化会把
  // 项目路径之类的信息倒进日志。真正的排障信息微信都放在 message 里。
  const msg = (e && e.message) || String(e)
  emit({ ok: false, error: msg })
  process.exit(1)
})
