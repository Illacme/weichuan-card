// 管理员图片选择的共用链路：LOGO / 企业封面 / 案例封面与图集 / 分类与业务图标 / 首页背景图。
//
// 为什么要收口：wx.chooseMedia 的返回形态、上传失败返回、401 令牌刷新都在页面里各写一遍时，
// 最容易漏的是「批量上传有一张失败」——页面仍把成功的那几张写进表单，用户以为全存上了，
// 保存后才发现图集少了一张。helper 统一「全成功才返回 urls，否则整批作废」。
//
// 刻意只返回对象键 / 相对 URL（/uploads/t/<cid>/...），不做 assetUrl 拼接：
// 后端 PUT 会把资源字段归一成裸键，预览由调用页再过 assetUrl。
import { adminUploadFile } from './adminRequest'

export interface AdminImagePickResult {
  ok: boolean
  canceled: boolean
  loginExpired: boolean
  urls: string[]
  msg: string
}

function fail(msg: string, loginExpired = false): AdminImagePickResult {
  return { ok: false, canceled: false, loginExpired, urls: [], msg }
}

export function chooseAdminImages(count = 1): Promise<string[]> {
  return new Promise((resolve) => {
    wx.chooseMedia({
      count,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: (res: any) => {
        const files = (res && res.tempFiles) || []
        const paths = files
          .map((f: any) => f && f.tempFilePath)
          .filter((p: any) => typeof p === 'string' && p)
        resolve(paths)
      },
      fail: () => resolve([]),
    })
  })
}

export async function uploadAdminImages(paths: string[]): Promise<AdminImagePickResult> {
  const urls: string[] = []
  for (const p of paths) {
    try {
      const r = await adminUploadFile(p, 'file')
      if (r.code === 401) return fail('', true)
      if (r.code !== 0) return fail(r.msg || '上传失败')
      const u = (r.data && r.data.urls && r.data.urls[0]) || ''
      if (!u) return fail('上传结果缺少地址')
      urls.push(u)
    } catch {
      return fail('上传失败，请重试')
    }
  }
  return { ok: true, canceled: false, loginExpired: false, urls, msg: '' }
}

export async function pickAdminImages(count = 1): Promise<AdminImagePickResult> {
  const paths = await chooseAdminImages(count)
  if (!paths.length) return { ok: false, canceled: true, loginExpired: false, urls: [], msg: '' }
  return uploadAdminImages(paths)
}
