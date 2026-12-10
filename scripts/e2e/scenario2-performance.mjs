// 场景二：生产 Chromium 性能验证。
// 视口 1280×800、CPU 降速 6 倍、禁用 HTTP 缓存；预留 3600 条附注 320 汉字的水准标石；
// 对三笔旧版遗留的平差待办各确认一次，测「按钮接受点击 → 首个定时任务运行」中位耗时。
import {
  ARCHIVE_KEY,
  LEGACY_KEY,
  assert,
  clearStorage,
  clickRollback,
  confirmRecord,
  exportCsv,
  getArchive,
  gotoModule,
  launchBrowser,
  median,
  newPage,
  rowIdByCode,
  rowStatus,
  seedStorage,
  serve,
  waitForFlush,
} from './helpers.mjs'

const HANZI_POOL = '岭北导线控制网复测观测数据台账标石埋设完好稳定校核记录说明附注'
function hanziNote(length) {
  let out = ''
  for (let i = 0; i < length; i += 1) out += HANZI_POOL[i % HANZI_POOL.length]
  return out
}

function buildLegacy() {
  const note = hanziNote(320)
  assert([...new Set(note)].length > 1, '附注由多个汉字构成')
  const benchmark = Array.from({ length: 3600 }, (_, i) => ({
    id: i + 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    标石编号: `BENC-M28-${String(i + 1).padStart(4, '0')}`,
    标石类型: '混凝土普通水准标石',
    埋设日期: '2026-11-20',
    登记编号: `BENC-M28-${String(i + 1).padStart(4, '0')}`,
    负责人: '旧班测量组',
    生效版本: 'v1',
    附注: note,
  }))
  const adjustment = ['AD-M28-1', 'AD-M28-2', 'AD-M28-3'].map((code, i) => ({
    id: i + 1,
    status: '待确认',
    pending: true,
    abnormal: false,
    计算方案: `M28 控制网第${i + 1}方案平差`,
    自由度数: String(10 + i),
    验后中误差: '±2.0mm',
    登记编号: code,
    负责人: '旧班测量组',
    生效版本: 'v1',
    附注: `旧版遗留平差待办 ${code}`,
  }))
  const calibration = [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      仪器编号: 'CAL-M28',
      校准项目: '水准仪 i 角检验',
      校准日期: '2026-11-18',
      登记编号: 'CAL-M28',
      负责人: '旧班测量组',
      生效版本: 'v1',
      附注: '旧班仪器校准',
    },
  ]
  return { benchmark, adjustment, calibration }
}

async function run() {
  const browser = await launchBrowser()
  try {
    const { page } = await newPage(browser, { cpuThrottle: 6, disableCache: true })
    await clearStorage(page)
    const legacy = buildLegacy()
    await seedStorage(page, LEGACY_KEY, JSON.stringify(legacy))

    await serve('new')
    await gotoModule(page, 'adjustment', { release: true })
    const bootArchive = await getArchive(page)
    assert(bootArchive.version === 2, '升级为 v2 信封')
    assert(bootArchive.modules.benchmark.length === 3600, '3600 条水准标石全部保留')
    assert(
      bootArchive.modules.benchmark[0].附注.length === 320,
      `每条附注 320 汉字，实际 ${bootArchive.modules.benchmark[0].附注.length}`,
    )
    assert(
      bootArchive.modules.adjustment.filter((r) => r.status === '待确认').length === 3,
      '三笔旧版平差待办就位',
    )

    // 三笔实际待办各办一次确认；耗时由应用内探针记录（点击受理 → 首个定时任务运行）。
    const codes = ['AD-M28-1', 'AD-M28-2', 'AD-M28-3']
    const deltas = []
    for (const code of codes) {
      const id = await rowIdByCode(page, code)
      assert(id !== null, `找到待办 ${code}`)
      await confirmRecord(page, id)
      await waitForFlush(page)
      assert((await rowStatus(page, code)) === '已确认', `${code} 确认成功`)
    }
    const marks = await page.evaluate(() => window.__SURVEY_PERF_MARKS__ ?? [])
    const confirmMarks = marks.filter((m) => m.action === '确认记录').slice(-3)
    assert(confirmMarks.length === 3, `采到 3 个探针，实际 ${confirmMarks.length}`)
    for (const mark of confirmMarks) {
      const delta = mark.ranAt - mark.clickAt
      deltas.push(delta)
      console.log(
        `  · id=${mark.id} 点击受理=${mark.clickAt.toFixed(2)}ms 首个定时任务=${mark.ranAt.toFixed(2)}ms 耗时=${delta.toFixed(2)}ms`,
      )
    }
    const value = median(deltas)
    console.log(`  三次耗时：${deltas.map((d) => d.toFixed(2)).join('、')} ms`)
    console.log(`  中位值：${value.toFixed(2)} ms（上限 48 ms）`)
    assert(value <= 48, `中位耗时 ${value.toFixed(2)}ms 超过 48ms 上限`)
    assert(deltas.every((d) => d <= 48), '每次耗时都不应超过上限')

    // 刷新后三笔确认仍在（定时任务已落盘）。
    await gotoModule(page, 'adjustment', { release: true })
    for (const code of codes) {
      assert((await rowStatus(page, code)) === '已确认', `刷新后 ${code} 仍已确认`)
    }

    // 接着走一遍回退与再升级。
    await clickRollback(page, 'request-rollback')
    await clickRollback(page, 'prepare-rollback')
    await clickRollback(page, 'complete-rollback')
    await serve('legacy')
    await gotoModule(page, 'adjustment')
    for (const code of codes) {
      assert((await rowStatus(page, code)) === '已确认', `回退后旧版 ${code} 已确认`)
    }
    await gotoModule(page, 'calibration')
    assert((await rowStatus(page, 'CAL-M28')) === '已确认', '旧版仍可核对 CAL-M28')
    await serve('new')
    await gotoModule(page, 'adjustment', { release: true })
    const finalArchive = await getArchive(page)
    const finalAdj = finalArchive.modules.adjustment.filter((r) => codes.includes(r['登记编号']))
    assert(finalAdj.length === 3 && finalAdj.every((r) => r.status === '已确认'), '再升级后三单各一次且已确认')
    assert(finalArchive.modules.benchmark.length === 3600, '再升级后 3600 条标石无丢失')

    // 负载下台账 CSV 仍可导出。
    const adjCsv = await exportCsv(page, '/workspace/downloads/scenario2/adjustment')
    assert(adjCsv.content.includes('AD-M28-1') && adjCsv.content.includes('AD-M28-3'), '平差 CSV 含三单')
    await gotoModule(page, 'benchmark', { release: true })
    const benchCsv = await exportCsv(page, '/workspace/downloads/scenario2/benchmark')
    assert(benchCsv.content.includes('BENC-M28-3600'), '水准标石 CSV 含末条存量')
    const benchmarkDataRows = benchCsv.content.trim().split('\n').length - 1
    assert(benchmarkDataRows === 3600, `水准标石 CSV 共 3600 行，实际 ${benchmarkDataRows} 行`)

    console.log('\n场景二通过：性能中位值达标，回退/再升级与存量保留全部验证')
  } finally {
    await browser.close()
  }
}

run().catch((error) => {
  console.error('\n场景二失败：', error)
  process.exit(1)
})
