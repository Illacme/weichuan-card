import { ref } from 'vue'
import { adminLeadsUnread } from '@/api/leads'

/**
 * 当前管理员未读新线索数（0098 站内红点）。
 *
 * 单独一个叶子模块而不是 Pinia store：侧栏（AdminLayout）和线索页（Leads.vue）都要读写它，
 * 但不需要持久化、也不需要跨标签页同步；普通 ref 足够，测试里也少一层 pinia 依赖。
 */
export const leadUnread = ref(0)

let seq = 0

/**
 * 刷新未读计数：失败保留上一次数字。
 *
 * 不能把「没查到」显示成「没有未读」——红点闪没比不显示更糟：管理员会以为
 * 线索已经被处理完了。并发请求只认最后一次发出的，旧响应不能盖掉新结果。
 */
export async function refreshLeadUnread(): Promise<void> {
  const mine = ++seq
  try {
    const n = await adminLeadsUnread()
    if (mine === seq) leadUnread.value = n
  } catch {
    /* 保留上次数字 */
  }
}

/** 线索页标记已读成功后清零，不必等下一次轮询；同时作废在途的旧刷新。 */
export function clearLeadUnread(): void {
  seq++
  leadUnread.value = 0
}
