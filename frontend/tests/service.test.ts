import { describe, expect, it, vi } from 'vitest'

describe('业务服务：重复登记拦截与台账同步', () => {
  it('同一登记编号不能重复登记，确认后进入平差台账', async () => {
    const store = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    }
    vi.stubGlobal('localStorage', fakeStorage)
    vi.stubGlobal('window', { localStorage: fakeStorage, addEventListener: () => undefined })
    vi.resetModules()

    const service = await import('@/api/local-service')
    const storeApi = await import('@/data/local-store')

    const values = {
      计算方案: 'M28 控制网平差',
      自由度数: '12',
      验后中误差: '±2.1mm',
      登记编号: 'AD-M28-1',
      负责人: '值班员',
      生效版本: 'v1',
      附注: '业务单',
    }
    const first = service.createEntry('adjustment', values)
    expect(first.ok).toBe(true)
    const second = service.createEntry('adjustment', values)
    expect(second.ok).toBe(false)
    expect(second.message).toContain('已存在')
    expect(service.listEntries('adjustment').items.filter((r) => r['登记编号'] === 'AD-M28-1')).toHaveLength(1)

    const id = Number(service.listEntries('adjustment').items.find((r) => r['登记编号'] === 'AD-M28-1')!.id)
    const confirmed = service.runAction('adjustment', id, '确认记录')
    expect(confirmed.ok).toBe(true)
    storeApi.flushNow()
    const ledger = service.getAdjustmentLedger()
    expect(ledger.map((item) => item.登记编号)).toContain('AD-M28-1')
    expect(ledger.every((item) => item.status === '已确认')).toBe(true)

    // 同编号在不同模块各自合法（模块内唯一，而非全局唯一）。
    const cal = service.createEntry('calibration', {
      仪器编号: 'AD-M28-1',
      校准项目: 'i 角检验',
      校准日期: '2026-12-01',
      登记编号: 'AD-M28-1',
      负责人: '值班员',
      生效版本: 'v1',
      附注: '跨模块同编号',
    })
    expect(cal.ok).toBe(true)
    vi.unstubAllGlobals()
  })
})
