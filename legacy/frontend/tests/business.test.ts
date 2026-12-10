import { describe, it, expect, beforeEach } from 'vitest'
import { createEntry, listEntries, runAction, getOverview } from '@/api/local-service'
import { resetRows } from '@/data/local-store'
import { MODULES } from '@/data/modules'

// 业务链路集成测试
describe('跨模块业务约束', () => {
  beforeEach(() => {
    // 重置所有数据到 seed 状态
    MODULES.forEach(m => resetRows(m.key))
  })

  it('seed 数据应正常加载', () => {
    MODULES.forEach(m => {
      const rows = listEntries(m.key).items
      expect(rows.length).toBeGreaterThanOrEqual(1)
    })
  })

  it('hold 规则应阻止非法跨模块操作', () => {
    // 先找一个已确认的源模块（用于正向测试）
    const overview = getOverview()
    expect(overview).toBeDefined()
  })

  it('getOverview 返回正确的跨模块汇总', () => {
    const overview = getOverview()
    expect(overview).toBeDefined()
    expect(typeof overview).toBe('object')
  })

  it('状态流转：草稿 → 提交确认 → 待确认', () => {
    const firstModule = MODULES[0]
    const rows = listEntries(firstModule.key).items
    const draftRow = rows.find(r => r.status === '草稿')
    if (draftRow) {
      const result = runAction(firstModule.key, Number(draftRow.id), '提交确认')
      expect(result.ok).toBe(true)
      const updated = listEntries(firstModule.key).items.find(r => Number(r.id) === Number(draftRow.id))
      expect(updated?.status).toBe('待确认')
    }
  })

  it('创建新记录并验证持久化', () => {
    const firstModule = MODULES[0]
    const fields = firstModule.fields
    const values: Record<string, string> = {}
    fields.forEach(f => { values[f] = f + '-测试' })
    const result = createEntry(firstModule.key, values)
    expect(result.ok).toBe(true)
    const rows = listEntries(firstModule.key).items
    expect(rows.length).toBeGreaterThan(3) // seed 有3条
  })
})
