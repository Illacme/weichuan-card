import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSettingsStore } from './settings'
import { getPublicSettings } from '@/api/settings'

vi.mock('@/api/settings', () => ({
  getPublicSettings: vi.fn(),
}))

const CACHE_KEY = 'sys_content_sec_enabled'

describe('settings store：内容安全总闸缓存（侧栏据此隐藏菜单）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.mocked(getPublicSettings).mockReset()
  })

  it('没缓存、接口也没这个键时默认开（fail-open，与后端缺省一致）', async () => {
    vi.mocked(getPublicSettings).mockResolvedValue({ code: 0, data: { brand_name: '微传名片' } } as any)
    const s = useSettingsStore()
    expect(s.contentSecEnabled).toBe(true)
    await s.load()
    expect(s.contentSecEnabled).toBe(true)
  })

  it('公开接口回 false 时关掉，并写入 localStorage 供下次先渲染', async () => {
    vi.mocked(getPublicSettings).mockResolvedValue({
      code: 0,
      data: { brand_name: '微传名片', content_sec_enabled: 'false' },
    } as any)
    const s = useSettingsStore()
    await s.load()
    expect(s.contentSecEnabled).toBe(false)
    expect(localStorage.getItem(CACHE_KEY)).toBe('0')
  })

  it('上次缓存为关时，新建 store 立即是关（不等接口，避免菜单闪一下）', () => {
    localStorage.setItem(CACHE_KEY, '0')
    const s = useSettingsStore()
    expect(s.contentSecEnabled).toBe(false)
  })

  it('保存开关后即时同步（系统设置页改完不用刷新）', () => {
    const s = useSettingsStore()
    expect(s.contentSecEnabled).toBe(true)
    s.setContentSecEnabled(false)
    expect(s.contentSecEnabled).toBe(false)
    expect(localStorage.getItem(CACHE_KEY)).toBe('0')
    s.setContentSecEnabled(true)
    expect(s.contentSecEnabled).toBe(true)
  })
})
