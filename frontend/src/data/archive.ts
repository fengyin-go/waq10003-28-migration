import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'
import {
  ARCHIVE_STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  MIGRATION_FLAG_KEY,
  OWNER_KEY,
} from './local-store-keys'

export type { EntryRow }

// 版本化本机存档：
// 旧版（v1）按模块把 EntryRow[] 直接平铺在 localStorage 的 survey-station:entries 下；
// 新版（v2）把各模块档收进带格式标识与版本号的信封，兼容升级、回退与再升级。

export { ARCHIVE_STORAGE_KEY, LEGACY_STORAGE_KEY, MIGRATION_FLAG_KEY, OWNER_KEY }

export const ARCHIVE_FORMAT = 'survey-station-archive'
export const LEGACY_VERSION = 1
export const ARCHIVE_VERSION = 2

export type ModuleRows = Record<string, EntryRow[]>

export type HandoffStatus = 'requested' | 'prepared' | 'interrupted' | 'completed'

export type HandoffState = {
  id: string
  requestedAt: string
  preparedAt?: string
  completedAt?: string
  status: HandoffStatus
  prepared: boolean
}

export type LedgerEntry = {
  登记编号: string
  计算方案: string
  status: '已确认'
  confirmedAt: string
}

export type ArchiveLedger = {
  adjustment: LedgerEntry[]
}

export type VersionedArchive = {
  format: typeof ARCHIVE_FORMAT
  version: number
  createdWith: number
  lastWriter: number
  updatedAt: string
  modules: ModuleRows
  ledger: ArchiveLedger
  handoff?: HandoffState
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isVersionedArchive(value: unknown): value is VersionedArchive {
  if (!isPlainRecord(value)) return false
  return value.format === ARCHIVE_FORMAT && typeof value.version === 'number' && isPlainRecord(value.modules)
}

export function isLegacyMap(value: unknown): value is ModuleRows {
  if (!isPlainRecord(value)) return false
  // 旧档是「模块键 -> 记录数组」的平铺结构；空对象也是合法旧档。
  return Object.values(value).every((item) => Array.isArray(item))
}

// 同模块记录身份：优先登记编号，没有编号才退回内部 id。
export type RowIdentity = { id: number | string; 登记编号?: string }

export function rowKey(row: RowIdentity): string {
  const code = row['登记编号']
  if (code !== undefined && String(code).trim() !== '') {
    return `code:${String(code).trim()}`
  }
  return `id:${String(row.id)}`
}

// 去重：同一身份只保留一笔；合并时已确认状态不回退、异常标记不丢失。
export function dedupeRows(rows: EntryRow[]): EntryRow[] {
  const seen = new Map<string, EntryRow>()
  for (const row of rows) {
    const key = rowKey(row)
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, { ...row })
      continue
    }
    const merged: EntryRow = { ...row, ...prev }
    if (row.status === '已确认' || prev.status === '已确认') {
      merged.status = '已确认'
      merged.pending = false
    }
    merged.abnormal = Boolean(row.abnormal) || Boolean(prev.abnormal)
    seen.set(key, merged)
  }
  return [...seen.values()]
}

export function mergeModuleMaps(base: ModuleRows, incoming: ModuleRows): ModuleRows {
  const merged: ModuleRows = {}
  for (const key of new Set([...Object.keys(base), ...Object.keys(incoming)])) {
    merged[key] = dedupeRows([...(base[key] ?? []), ...(incoming[key] ?? [])])
  }
  return merged
}

export function freshArchive(version: number, createdWith: number): VersionedArchive {
  const modules = clone(SEED_ROWS) as ModuleRows
  return {
    format: ARCHIVE_FORMAT,
    version,
    createdWith,
    lastWriter: version,
    updatedAt: new Date(0).toISOString(),
    modules,
    ledger: { adjustment: buildAdjustmentLedger(modules) },
  }
}

export function buildAdjustmentLedger(modules: ModuleRows): LedgerEntry[] {
  return (modules['adjustment'] ?? [])
    .filter((row) => row.status === '已确认')
    .map((row) => ({
      登记编号: String(row['登记编号'] ?? ''),
      计算方案: String(row['计算方案'] ?? ''),
      status: '已确认' as const,
      confirmedAt: String(row['confirmedAt'] ?? ''),
    }))
}

// 把旧版平铺档升级成 v2 信封：原模块、原记录、原状态全部保留，只做包装与去重。
export function migrateLegacyMap(legacy: ModuleRows): VersionedArchive {
  const modules: ModuleRows = {}
  for (const [key, rows] of Object.entries(legacy)) {
    modules[key] = dedupeRows(rows.map((row) => ({ ...row })))
  }
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    createdWith: LEGACY_VERSION,
    lastWriter: ARCHIVE_VERSION,
    updatedAt: new Date().toISOString(),
    modules,
    ledger: { adjustment: buildAdjustmentLedger(modules) },
  }
}

export function normalizeArchive(raw: unknown): VersionedArchive {
  if (!isVersionedArchive(raw)) {
    throw new Error('不是合法的版本化本机档')
  }
  const modules: ModuleRows = {}
  for (const [key, rows] of Object.entries(raw.modules)) {
    modules[key] = dedupeRows((rows as EntryRow[]).map((row) => ({ ...row })))
  }
  return {
    format: ARCHIVE_FORMAT,
    version: Number(raw.version) || ARCHIVE_VERSION,
    createdWith: Number(raw.createdWith) || raw.version || ARCHIVE_VERSION,
    lastWriter: Number(raw.lastWriter) || raw.version || ARCHIVE_VERSION,
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
    modules,
    ledger: raw.ledger ?? { adjustment: buildAdjustmentLedger(modules) },
    handoff: raw.handoff,
  }
}

// 回退交接：兼容准备完成后，把当前 v2 模块档投影成旧版平铺档交给旧版。
export function projectLegacyMap(archive: VersionedArchive): ModuleRows {
  const legacy: ModuleRows = {}
  for (const [key, rows] of Object.entries(archive.modules)) {
    legacy[key] = clone(rows)
  }
  return legacy
}

export function newHandoff(): HandoffState {
  return {
    id: `HO-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    requestedAt: new Date().toISOString(),
    status: 'requested',
    prepared: false,
  }
}

// 业务档判定：只要任一模块含有示例种子之外的登记编号，就不是纯示例档。
export function hasBusinessData(modules: ModuleRows): boolean {
  const seedCodes = new Map<string, Set<string>>(
    Object.entries(SEED_ROWS).map(([key, rows]) => [
      key,
      new Set(rows.map((row) => String(row['登记编号'] ?? ''))),
    ]),
  )
  return Object.entries(modules).some(([key, rows]) => {
    const codes = seedCodes.get(key) ?? new Set<string>()
    return rows.some((row) => !codes.has(String(row['登记编号'] ?? '')))
  })
}
