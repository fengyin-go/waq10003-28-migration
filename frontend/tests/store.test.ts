import { describe, expect, it, vi } from 'vitest'

import {
  ARCHIVE_STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  OWNER_KEY,
} from '@/data/local-store-keys'
import type { EntryRow, ModuleRows } from '@/data/archive'

function fakeWindow(): { window: Record<string, unknown>; store: Map<string, string> } {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  }
  return {
    store,
    window: { localStorage, addEventListener: () => undefined },
  }
}

function row(partial: Partial<EntryRow>): EntryRow {
  return { id: 1, status: '草稿', pending: true, abnormal: false, ...partial }
}

// 先装好假 window/localStorage，再重置模块缓存，保证每次引导都命中本次用例的假存储。
async function bootWith(win: Record<string, unknown>) {
  vi.stubGlobal('window', win)
  vi.stubGlobal('localStorage', win.localStorage)
  vi.resetModules()
  return import('@/data/local-store')
}

describe('本机档升级与再升级', () => {
  it('首次打开新版：旧平铺档被包装成 v2 信封，原编号原状态保留，旧键不删', async () => {
    const { store, window: win } = fakeWindow()
    const legacy: ModuleRows = {
      calibration: [row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false })],
      adjustment: [row({ id: 1, 登记编号: 'AD-M28-1', status: '待确认', pending: true })],
    }
    store.set(LEGACY_STORAGE_KEY, JSON.stringify(legacy))
    const storeApi = await bootWith(win)

    expect(storeApi.listRows('calibration')[0].登记编号).toBe('CAL-M28')
    expect(storeApi.listRows('calibration')[0].status).toBe('已确认')
    expect(storeApi.listRows('adjustment')[0].status).toBe('待确认')

    const envelope = JSON.parse(store.get(ARCHIVE_STORAGE_KEY) ?? 'null')
    expect(envelope.format).toBe('survey-station-archive')
    expect(envelope.version).toBe(2)
    expect(store.has(LEGACY_STORAGE_KEY)).toBe(true)
    expect(store.get(OWNER_KEY)).toBe('archive')
    vi.unstubAllGlobals()
  })

  it('回退后旧版补记 CAL-M28-R，再升级合并回信封且只出现一次', async () => {
    const { store, window: win } = fakeWindow()
    const legacy: ModuleRows = {
      calibration: [row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false })],
      adjustment: [
        row({ id: 1, 登记编号: 'AD-M28-1', status: '已确认', pending: false }),
        row({ id: 2, 登记编号: 'AD-M28-2', status: '待确认', pending: true }),
      ],
    }
    store.set(LEGACY_STORAGE_KEY, JSON.stringify(legacy))
    let storeApi = await bootWith(win)
    storeApi.completeHandoff()
    expect(store.get(OWNER_KEY)).toBe('legacy')

    // 旧版接办期间补记一笔并确认。
    const legacyDuringRollback = JSON.parse(store.get(LEGACY_STORAGE_KEY) ?? '{}') as ModuleRows
    legacyDuringRollback.calibration.push(
      row({ id: 2, 登记编号: 'CAL-M28-R', status: '已确认', pending: false }),
    )
    store.set(LEGACY_STORAGE_KEY, JSON.stringify(legacyDuringRollback))

    // 再升级：新版重新引导，按身份合并旧版补记。
    vi.resetModules()
    storeApi = await import('@/data/local-store')
    const calibration = storeApi.listRows('calibration')
    expect(calibration.map((r) => r.登记编号).sort()).toEqual(['CAL-M28', 'CAL-M28-R'])
    expect(calibration.filter((r) => r.登记编号 === 'CAL-M28-R')).toHaveLength(1)
    expect(storeApi.listRows('adjustment').map((r) => r.登记编号).sort()).toEqual(['AD-M28-1', 'AD-M28-2'])
    expect(store.get(OWNER_KEY)).toBe('archive')
    vi.unstubAllGlobals()
  })

  it('同一编号在信封与旧档各有一笔时，再升级只保留一笔且已确认不回退', async () => {
    const { store, window: win } = fakeWindow()
    store.set(
      LEGACY_STORAGE_KEY,
      JSON.stringify({
        adjustment: [row({ id: 1, 登记编号: 'AD-M28-1', status: '待确认', pending: true })],
      } satisfies ModuleRows),
    )
    let storeApi = await bootWith(win)
    // 新版确认该单，然后回退，旧档里仍是旧状态。
    storeApi.saveRows('adjustment', [
      row({ id: 1, 登记编号: 'AD-M28-1', status: '已确认', pending: false }),
    ])
    storeApi.completeHandoff()

    vi.resetModules()
    storeApi = await import('@/data/local-store')
    const rows = storeApi.listRows('adjustment')
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('已确认')
    vi.unstubAllGlobals()
  })
})

describe('回退交接状态机', () => {
  it('兼容准备完成后，旧版平铺档同时含 AD-M28-1 与 CAL-M28 两笔已确认', async () => {
    const { store, window: win } = fakeWindow()
    store.set(
      LEGACY_STORAGE_KEY,
      JSON.stringify({
        adjustment: [row({ id: 1, 登记编号: 'AD-M28-1', status: '已确认', pending: false })],
        calibration: [row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false })],
      } satisfies ModuleRows),
    )
    const storeApi = await bootWith(win)
    storeApi.prepareHandoff()
    const projected = JSON.parse(store.get(LEGACY_STORAGE_KEY) ?? '{}') as ModuleRows
    expect(projected.adjustment[0].status).toBe('已确认')
    expect(projected.calibration[0].status).toBe('已确认')
    expect(storeApi.handoffState()?.status).toBe('prepared')
    vi.unstubAllGlobals()
  })

  it('兼容准备被中断：不投影旧档，新版仍可办理，随后能接着完成同一次交接', async () => {
    const { store, window: win } = fakeWindow()
    const before = JSON.stringify({
      calibration: [row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false })],
    } satisfies ModuleRows)
    store.set(LEGACY_STORAGE_KEY, before)
    const storeApi = await bootWith(win)
    storeApi.requestHandoff()
    storeApi.interruptHandoff()

    // 中断不覆盖旧版键。
    expect(store.get(LEGACY_STORAGE_KEY)).toBe(before)
    expect(storeApi.handoffState()?.status).toBe('interrupted')

    // 新版继续办理待确认单。
    storeApi.saveRows('adjustment', [
      row({ id: 1, 登记编号: 'AD-M28-2', status: '待确认', pending: true }),
    ])
    expect(storeApi.listRows('adjustment')[0].登记编号).toBe('AD-M28-2')

    // 接着办同一次回退。
    const handoff = storeApi.prepareHandoff()
    expect(handoff.prepared).toBe(true)
    const projected = JSON.parse(store.get(LEGACY_STORAGE_KEY) ?? '{}') as ModuleRows
    expect(projected.adjustment[0].登记编号).toBe('AD-M28-2')
    vi.unstubAllGlobals()
  })
})

describe('写后定时落盘', () => {
  it('saveRows 后由定时任务写入 localStorage，pagehide 前内存数据可读', async () => {
    const { store, window: win } = fakeWindow()
    const storeApi = await bootWith(win)
    storeApi.listRows('calibration') // 触发首次引导并落盘
    const bootSnapshot = store.get(ARCHIVE_STORAGE_KEY)
    expect(bootSnapshot).toBeTruthy()
    storeApi.saveRows('calibration', [
      row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false }),
    ])
    // 定时任务运行前，内存档已更新但磁盘仍是引导时的内容。
    expect(storeApi.listRows('calibration')[0].登记编号).toBe('CAL-M28')
    expect(store.get(ARCHIVE_STORAGE_KEY)).toBe(bootSnapshot)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const persisted = JSON.parse(store.get(ARCHIVE_STORAGE_KEY) ?? '{}')
    expect(persisted.modules.calibration[0].登记编号).toBe('CAL-M28')
    vi.unstubAllGlobals()
  })
})
