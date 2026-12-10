import {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  buildAdjustmentLedger,
  clone,
  dedupeRows,
  freshArchive,
  isLegacyMap,
  isVersionedArchive,
  mergeModuleMaps,
  migrateLegacyMap,
  newHandoff,
  normalizeArchive,
  projectLegacyMap,
} from './archive'
import {
  ARCHIVE_STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  MIGRATION_FLAG_KEY,
  OWNER_KEY,
} from './local-store-keys'
import { SEED_ROWS } from './seed'
import type { EntryRow, HandoffState, LedgerEntry, ModuleRows, VersionedArchive } from './archive'

// 本机持久化：v1 是单键平铺档，v2 是带格式标识与版本号的信封，二者同源共存，
// 支撑「升级 → 回退 → 再升级」全程不丢记录、不产生重复。

const memoryStore = new Map<string, string>()

function storage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  const fallback = (globalThis as unknown as { localStorage?: Storage }).localStorage
  return fallback ?? null
}

function readKey(key: string): string | null {
  const s = storage()
  try {
    const value = s ? s.getItem(key) : (memoryStore.get(key) ?? null)
    return value
  } catch {
    return memoryStore.get(key) ?? null
  }
}

function writeKey(key: string, value: string): boolean {
  const s = storage()
  try {
    if (s) s.setItem(key, value)
    else memoryStore.set(key, value)
    return true
  } catch {
    // 配额等异常时退回内存档，保证当次办理不中断。
    memoryStore.set(key, value)
    return false
  }
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function ensureSeedModules(modules: ModuleRows): ModuleRows {
  const out: ModuleRows = { ...modules }
  for (const key of Object.keys(SEED_ROWS)) {
    if (!out[key]) out[key] = clone(SEED_ROWS[key] ?? [])
  }
  return out
}

let archive: VersionedArchive | null = null
let dirty = false

// 写后落盘：点击处理只改内存档，序列化与 localStorage 写入交给首个定时任务，
// 保证「按钮接受点击 → 首个定时任务运行」之间不做重活。
const FLUSH_DELAY_MS = 8
let flushTimer: ReturnType<typeof setTimeout> | null = null

type PerfMark = { action: string; id: number; clickAt: number; scheduledAt: number; ranAt: number }
const perfMarks: PerfMark[] = []

if (typeof window !== 'undefined') {
  ;(window as unknown as { __SURVEY_PERF_MARKS__?: PerfMark[] }).__SURVEY_PERF_MARKS__ = perfMarks
  // 页面切走/关闭前兜底同步落盘，避免定时任务尚未运行就丢最后一笔。
  window.addEventListener('pagehide', () => {
    if (dirty) flushNow()
  })
} else {
  ;(globalThis as unknown as { __SURVEY_PERF_MARKS__?: PerfMark[] }).__SURVEY_PERF_MARKS__ = perfMarks
}

function boot(): VersionedArchive {
  const parsedArchive = parseJson(readKey(ARCHIVE_STORAGE_KEY))
  const parsedLegacy = parseJson(readKey(LEGACY_STORAGE_KEY))
  const owner = readKey(OWNER_KEY)

  // 1. 已存在 v2 信封：正常启动，或回退后再升级（旧版补记合并回信封）。
  if (isVersionedArchive(parsedArchive)) {
    const next = normalizeArchive(parsedArchive)
    if (owner === 'legacy' && isLegacyMap(parsedLegacy)) {
      next.modules = mergeModuleMaps(next.modules, parsedLegacy)
    }
    next.modules = ensureSeedModules(next.modules)
    next.ledger = { adjustment: buildAdjustmentLedger(next.modules) }
    next.lastWriter = ARCHIVE_VERSION
    next.updatedAt = new Date().toISOString()
    writeKey(ARCHIVE_STORAGE_KEY, JSON.stringify(next))
    writeKey(OWNER_KEY, 'archive')
    return next
  }

  // 2. 首次升级：把旧版按模块平铺的本机档包装成带版本号的新格式。
  if (isLegacyMap(parsedLegacy)) {
    const next = migrateLegacyMap(parsedLegacy)
    next.modules = ensureSeedModules(next.modules)
    next.ledger = { adjustment: buildAdjustmentLedger(next.modules) }
    writeKey(ARCHIVE_STORAGE_KEY, JSON.stringify(next))
    writeKey(MIGRATION_FLAG_KEY, '1')
    writeKey(OWNER_KEY, 'archive')
    return next
  }

  // 3. 全新浏览器：播种示例数据（之后业务登记与示例分开判定，不会被示例覆盖）。
  const seeded = freshArchive(ARCHIVE_VERSION, ARCHIVE_VERSION)
  writeKey(ARCHIVE_STORAGE_KEY, JSON.stringify(seeded))
  writeKey(OWNER_KEY, 'archive')
  return seeded
}

function ensureArchive(): VersionedArchive {
  if (!archive) archive = boot()
  return archive
}

export function allRows(): ModuleRows {
  return ensureArchive().modules
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

function schedulePersist(): void {
  const scheduledAt = typeof performance === 'undefined' ? Date.now() : performance.now()
  for (const mark of perfMarks) {
    if (mark.scheduledAt === 0) mark.scheduledAt = scheduledAt
  }
  if (flushTimer !== null) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    const ranAt = typeof performance === 'undefined' ? Date.now() : performance.now()
    for (const mark of perfMarks) {
      if (mark.ranAt === 0) mark.ranAt = ranAt
    }
    if (dirty) flushNow()
  }, FLUSH_DELAY_MS)
}

export function flushNow(): boolean {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  const current = ensureArchive()
  current.updatedAt = new Date().toISOString()
  const ok = writeKey(ARCHIVE_STORAGE_KEY, JSON.stringify(current))
  dirty = false
  return ok
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const current = ensureArchive()
  current.modules = { ...current.modules, [key]: dedupeRows(rows.map((row) => ({ ...row }))) }
  if (key === 'adjustment') {
    current.ledger = { adjustment: buildAdjustmentLedger(current.modules) }
  }
  dirty = true
  schedulePersist()
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  flushNow()
  return rows
}

export function adjustmentLedger(): LedgerEntry[] {
  return ensureArchive().ledger.adjustment
}

export function archiveInfo() {
  const current = ensureArchive()
  return {
    format: ARCHIVE_FORMAT,
    version: current.version,
    lastWriter: current.lastWriter,
    updatedAt: current.updatedAt,
    owner: readKey(OWNER_KEY) ?? 'archive',
    migrated: readKey(MIGRATION_FLAG_KEY) === '1',
    handoff: current.handoff,
  }
}

// ---- 回退交接状态机：同一份本机档在两个版本的存档格式之间交接 ----

export function handoffState(): HandoffState | undefined {
  return ensureArchive().handoff
}

export function requestHandoff(): HandoffState {
  const current = ensureArchive()
  current.handoff = newHandoff()
  flushNow()
  return current.handoff
}

// 兼容准备：把 v2 信封里的模块档投影成旧版平铺档，让旧版从原书签即可接办。
export function prepareHandoff(): HandoffState {
  const current = ensureArchive()
  if (!current.handoff) current.handoff = newHandoff()
  flushNow()
  writeKey(LEGACY_STORAGE_KEY, JSON.stringify(projectLegacyMap(current)))
  current.handoff = {
    ...current.handoff,
    status: 'prepared',
    prepared: true,
    preparedAt: new Date().toISOString(),
  }
  flushNow()
  return current.handoff
}

// 兼容准备被中断：不向旧版投影，业务仍由新版继续办理，交接可随后接着办。
export function interruptHandoff(): HandoffState {
  const current = ensureArchive()
  if (!current.handoff) current.handoff = newHandoff()
  current.handoff = { ...current.handoff, status: 'interrupted', prepared: false }
  flushNow()
  return current.handoff
}

export function completeHandoff(): HandoffState {
  const current = ensureArchive()
  if (!current.handoff) current.handoff = newHandoff()
  flushNow()
  writeKey(LEGACY_STORAGE_KEY, JSON.stringify(projectLegacyMap(current)))
  const now = new Date().toISOString()
  current.handoff = {
    ...current.handoff,
    status: 'completed',
    prepared: true,
    preparedAt: current.handoff.preparedAt ?? now,
    completedAt: now,
  }
  flushNow()
  writeKey(OWNER_KEY, 'legacy')
  return current.handoff
}

// ---- 性能探针：记录按钮点击到首个定时任务运行的耗时 ----

export function probeClick(id: number, action: string): void {
  if (typeof performance === 'undefined') return
  perfMarks.push({
    action,
    id,
    clickAt: performance.now(),
    scheduledAt: 0,
    ranAt: 0,
  })
}

export function perfMarksSnapshot(): PerfMark[] {
  return clone(perfMarks)
}

export function clearPerfMarks(): void {
  perfMarks.length = 0
}

export function storageKey(): string {
  return ARCHIVE_STORAGE_KEY
}

export function legacyStorageKey(): string {
  return LEGACY_STORAGE_KEY
}
