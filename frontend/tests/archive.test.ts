import { describe, expect, it } from 'vitest'

import {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  buildAdjustmentLedger,
  dedupeRows,
  hasBusinessData,
  isLegacyMap,
  isVersionedArchive,
  mergeModuleMaps,
  migrateLegacyMap,
  projectLegacyMap,
  rowKey,
} from '@/data/archive'
import { SEED_ROWS } from '@/data/seed'
import type { EntryRow, ModuleRows } from '@/data/archive'

function row(partial: Partial<EntryRow>): EntryRow {
  return {
    id: 1,
    status: '草稿',
    pending: true,
    abnormal: false,
    ...partial,
  }
}

describe('存档格式识别', () => {
  it('旧版平铺档与 v2 信封能被区分', () => {
    expect(isLegacyMap({ adjustment: [] })).toBe(true)
    expect(isLegacyMap({})).toBe(true)
    expect(isLegacyMap({ format: ARCHIVE_FORMAT, version: 2, modules: {} })).toBe(false)
    expect(
      isVersionedArchive({ format: ARCHIVE_FORMAT, version: 2, modules: { calibration: [] } }),
    ).toBe(true)
    expect(isVersionedArchive({ adjustment: [] })).toBe(false)
  })
})

describe('记录身份与去重', () => {
  it('优先用登记编号作为身份，缺失时退回 id', () => {
    expect(rowKey(row({ id: 7, 登记编号: 'CAL-M28' }))).toBe('code:CAL-M28')
    expect(rowKey(row({ id: 7, 登记编号: '  ' }))).toBe('id:7')
  })

  it('同一编号只保留一笔，已确认状态不回退、异常标记不丢失', () => {
    const merged = dedupeRows([
      row({ id: 1, 登记编号: 'AD-M28-1', status: '待确认', pending: true, abnormal: true }),
      row({ id: 2, 登记编号: 'AD-M28-1', status: '已确认', pending: false, abnormal: false }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].status).toBe('已确认')
    expect(merged[0].pending).toBe(false)
    expect(merged[0].abnormal).toBe(true)
  })

  it('不同编号不会被合并', () => {
    const merged = dedupeRows([
      row({ id: 1, 登记编号: 'CAL-M28' }),
      row({ id: 2, 登记编号: 'CAL-M28-R' }),
    ])
    expect(merged).toHaveLength(2)
  })

  it('合并两份模块档时，3600 条水准标石等无关模块原样保留', () => {
    const base: ModuleRows = {
      benchmark: Array.from({ length: 3600 }, (_, i) =>
        row({ id: i + 1, 登记编号: `BENC-${String(i + 1).padStart(4, '0')}` }),
      ),
    }
    const incoming: ModuleRows = {
      calibration: [row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false })],
    }
    const merged = mergeModuleMaps(base, incoming)
    expect(merged.benchmark).toHaveLength(3600)
    expect(merged.calibration).toHaveLength(1)
  })
})

describe('旧档升级', () => {
  it('把旧版平铺档包装成带版本号的 v2 信封，原模块原状态保留', () => {
    const legacy: ModuleRows = {
      calibration: [
        row({ id: 1, 登记编号: 'CAL-M28', status: '已确认', pending: false }),
      ],
      adjustment: [
        row({ id: 1, 登记编号: 'AD-M28-1', status: '待确认', pending: true }),
      ],
    }
    const archive = migrateLegacyMap(legacy)
    expect(archive.format).toBe(ARCHIVE_FORMAT)
    expect(archive.version).toBe(ARCHIVE_VERSION)
    expect(archive.createdWith).toBe(1)
    expect(archive.modules.calibration[0].登记编号).toBe('CAL-M28')
    expect(archive.modules.calibration[0].status).toBe('已确认')
    expect(archive.modules.adjustment[0].status).toBe('待确认')
  })

  it('升级后平差台账只收录已确认平差单', () => {
    const archive = migrateLegacyMap({
      adjustment: [
        row({ id: 1, 登记编号: 'AD-M28-1', status: '已确认', pending: false }),
        row({ id: 2, 登记编号: 'AD-M28-2', status: '待确认', pending: true }),
      ],
    })
    const ledger = buildAdjustmentLedger(archive.modules)
    expect(ledger.map((item) => item.登记编号)).toEqual(['AD-M28-1'])
    expect(ledger[0].status).toBe('已确认')
  })

  it('回退投影回旧版格式后，记录与状态不丢失', () => {
    const archive = migrateLegacyMap({
      calibration: [row({ id: 1, 登记编号: 'CAL-M28-R', status: '已确认', pending: false })],
    })
    const legacy = projectLegacyMap(archive)
    expect(isLegacyMap(legacy)).toBe(true)
    expect(legacy.calibration[0].登记编号).toBe('CAL-M28-R')
    expect(legacy.calibration[0].status).toBe('已确认')
  })
})

describe('业务档判定', () => {
  it('纯示例种子不算业务档，含外部编号算业务档', () => {
    expect(hasBusinessData(SEED_ROWS as ModuleRows)).toBe(false)
    const withBusiness: ModuleRows = {
      ...SEED_ROWS,
      calibration: [
        ...SEED_ROWS.calibration,
        row({ id: 99, 登记编号: 'CAL-M28', status: '已确认', pending: false }),
      ],
    }
    expect(hasBusinessData(withBusiness)).toBe(true)
  })
})
