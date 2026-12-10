// 场景一：发布演练 —— 升级、回退（含中断续办）、旧版补记、再升级的全链路浏览器验证。
import {
  ARCHIVE_KEY,
  LEGACY_KEY,
  adjustmentValues,
  assert,
  calibrationValues,
  clearStorage,
  clickRollback,
  confirmRecord,
  countRowsByExactCode,
  createRecord,
  exportCsv,
  getArchive,
  getLegacy,
  getOwner,
  gotoModule,
  launchBrowser,
  ledgerCodes,
  newPage,
  rowIdByCode,
  rowStatus,
  sampleOnlyVisible,
  seedStorage,
  serve,
  waitForFlush,
} from './helpers.mjs'

const failures = []
let passed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  ✗ ${name}：${error.message}`)
  }
}

async function run() {
  const browser = await launchBrowser()
  try {
    const { page } = await newPage(browser)
    await clearStorage(page)

    // ---- 旧版：先登记并确认 CAL-M28，再登记待确认的 AD-M28-1 ----
    await serve('legacy')
    await gotoModule(page, 'calibration')
    await createRecord(page, calibrationValues('CAL-M28'))
    const calId = await rowIdByCode(page, 'CAL-M28')
    assert(calId !== null, '旧版可登记 CAL-M28')
    await confirmRecord(page, calId)
    assert((await rowStatus(page, 'CAL-M28')) === '已确认', '旧版 CAL-M28 已确认')

    await gotoModule(page, 'adjustment')
    await createRecord(page, adjustmentValues('AD-M28-1'))
    const adId = await rowIdByCode(page, 'AD-M28-1')
    assert(adId !== null, '旧版可登记 AD-M28-1')
    assert((await rowStatus(page, 'AD-M28-1')) === '草稿', 'AD-M28-1 初始为草稿')
    // 提交到待确认。
    await page.click(`[data-testid="action-${adId}-提交确认"]`)
    await page.waitForFunction(
      (id) => document.querySelector(`[data-testid="row-${id}"]`)?.getAttribute('data-status') === '待确认',
      {},
      adId,
    )
    const legacyBefore = await getLegacy(page)
    assert(legacyBefore.calibration.some((r) => r['登记编号'] === 'CAL-M28' && r.status === '已确认'), '旧档含已确认 CAL-M28')
    assert(legacyBefore.adjustment.some((r) => r['登记编号'] === 'AD-M28-1' && r.status === '待确认'), '旧档含待确认 AD-M28-1')

    // ---- 升级：同源切换新版，原书签核对原编号、原状态、原版次 ----
    await serve('new')
    await gotoModule(page, 'adjustment', { release: true })
    const archive = await getArchive(page)
    await check('存档升级为带标识的版本化信封', () => {
      assert(archive.format === 'survey-station-archive', `format=${archive.format}`)
      assert(archive.version === 2, `version=${archive.version}`)
      assert(archive.createdWith === 1, `createdWith=${archive.createdWith}`)
    })
    await check('原书签打开平差单：原编号、原状态保留', async () => {
      assert((await rowStatus(page, 'AD-M28-1')) === '待确认', 'AD-M28-1 仍为待确认')
      const row = archive.modules.adjustment.find((r) => r['登记编号'] === 'AD-M28-1')
      assert(row['生效版本'] === 'v1', '原版次 v1 保留')
    })
    await gotoModule(page, 'calibration', { release: true })
    await check('仪器校准原入口可核对旧班 CAL-M28', async () => {
      assert((await rowStatus(page, 'CAL-M28')) === '已确认', 'CAL-M28 仍为已确认')
    })

    // ---- 新版在平差原单按「确认记录」，台账同步 ----
    await gotoModule(page, 'adjustment', { release: true })
    await confirmRecord(page, adId)
    await waitForFlush(page)
    await check('平差原单确认成功且状态落盘', async () => {
      assert((await rowStatus(page, 'AD-M28-1')) === '已确认', 'AD-M28-1 已确认')
    })
    // 再登记一笔待确认的 AD-M28-2，供中断后续办使用。
    await createRecord(page, adjustmentValues('AD-M28-2'))
    const ad2Id = await rowIdByCode(page, 'AD-M28-2')
    await page.click(`[data-testid="action-${ad2Id}-提交确认"]`)
    await page.waitForFunction(
      (id) => document.querySelector(`[data-testid="row-${id}"]`)?.getAttribute('data-status') === '待确认',
      {},
      ad2Id,
    )
    await waitForFlush(page)
    await check('确认即同步到平差台账', async () => {
      const codes = await ledgerCodes(page)
      assert(codes.includes('AD-M28-1'), '台账含 AD-M28-1')
    })

    // ---- 原缺陷回归：未做交接直接切回旧版时，旧键不被 v2 格式覆盖 ----
    await serve('legacy')
    await gotoModule(page, 'calibration')
    await check('旧键未被新版格式覆盖：旧版书签仍能打开原编号', async () => {
      assert((await rowStatus(page, 'CAL-M28')) === '已确认', '旧版清单仍有 CAL-M28')
    })

    // ---- 回退演练：请求 → 中断 → 新版续办 → 接着完成同一次回退 ----
    await serve('new')
    await gotoModule(page, 'adjustment', { release: true })
    const requestedText = await clickRollback(page, 'request-rollback')
    const handoffIdBefore = (await getArchive(page)).handoff?.id
    assert(requestedText?.includes('已请求'), `交接状态文本：${requestedText}`)
    const interruptedText = await clickRollback(page, 'interrupt-rollback')
    await check('兼容准备中断：不投影旧档，仍由新版办理', async () => {
      assert(interruptedText?.includes('中断'), `交接状态文本：${interruptedText}`)
      const legacyNow = await getLegacy(page)
      assert(!legacyNow.adjustment.some((r) => r['登记编号'] === 'AD-M28-2'), '中断时旧档不含 AD-M28-2')
      assert((await rowStatus(page, 'AD-M28-2')) === '待确认', '新版仍能查到原号 AD-M28-2')
      // 新版继续办理原先待确认的 AD-M28-2。
      await confirmRecord(page, ad2Id)
      await waitForFlush(page)
      assert((await rowStatus(page, 'AD-M28-2')) === '已确认', 'AD-M28-2 已由新版办理确认')
    })
    const preparedText = await clickRollback(page, 'prepare-rollback')
    const handoffIdAfter = (await getArchive(page)).handoff?.id
    await check('接着办同一次回退：交接编号不变且兼容准备完成', async () => {
      assert(handoffIdBefore === handoffIdAfter, '同一次交接编号保持不变')
      assert(preparedText?.includes('兼容准备完成'), `交接状态文本：${preparedText}`)
      const legacyNow = await getLegacy(page)
      assert(legacyNow.adjustment.some((r) => r['登记编号'] === 'AD-M28-1' && r.status === '已确认'), '旧档 AD-M28-1 已确认')
      assert(legacyNow.adjustment.some((r) => r['登记编号'] === 'AD-M28-2' && r.status === '已确认'), '旧档 AD-M28-2 已确认')
      assert(legacyNow.calibration.some((r) => r['登记编号'] === 'CAL-M28' && r.status === '已确认'), '旧档 CAL-M28 已确认')
    })
    await clickRollback(page, 'complete-rollback')
    await check('回退完成：所有权交给旧版', async () => {
      assert((await getOwner(page)) === 'legacy', 'owner=legacy')
    })

    // ---- 旧版从原书签接办：同时读到两笔已确认，并补记 CAL-M28-R ----
    await serve('legacy')
    await gotoModule(page, 'adjustment')
    await check('旧版原书签接办：两笔平差均已确认', async () => {
      assert((await rowStatus(page, 'AD-M28-1')) === '已确认', 'AD-M28-1 已确认')
      assert((await rowStatus(page, 'AD-M28-2')) === '已确认', 'AD-M28-2 已确认')
    })
    await gotoModule(page, 'calibration')
    await check('旧版仪器校准入口仍可核对 CAL-M28', async () => {
      assert((await rowStatus(page, 'CAL-M28')) === '已确认', 'CAL-M28 已确认')
    })
    await createRecord(page, calibrationValues('CAL-M28-R'))
    const calRId = await rowIdByCode(page, 'CAL-M28-R')
    await confirmRecord(page, calRId)
    await check('旧版补记 CAL-M28-R 并正式确认', async () => {
      assert((await rowStatus(page, 'CAL-M28-R')) === '已确认', 'CAL-M28-R 已确认')
    })

    // ---- 再升级：四笔记录各一次、均已确认，无丢失无重复 ----
    await serve('new')
    await gotoModule(page, 'adjustment', { release: true })
    const finalArchive = await getArchive(page)
    await check('再升级后平差两单各出现一次且已确认', async () => {
      const codes = finalArchive.modules.adjustment
        .filter((r) => ['AD-M28-1', 'AD-M28-2'].includes(r['登记编号']))
        .map((r) => `${r['登记编号']}:${r.status}`)
        .sort()
      assert(codes.length === 2, `实际：${codes.join(',')}`)
      assert(codes.every((c) => c.endsWith(':已确认')), '两单均已确认')
      const ledger = await ledgerCodes(page)
      assert(ledger.includes('AD-M28-1') && ledger.includes('AD-M28-2'), '台账两单齐全')
    })
    await gotoModule(page, 'calibration', { release: true })
    await check('再升级后校准两笔（含回退补记）各出现一次且已确认', async () => {
      const rows = finalArchive.modules.calibration.filter((r) =>
        ['CAL-M28', 'CAL-M28-R'].includes(r['登记编号']),
      )
      assert(rows.length === 2, `校准笔数：${rows.length}`)
      assert(rows.every((r) => r.status === '已确认'), '两笔均已确认')
    })
    await check('正式接办后不是只显示示例数据', async () => {
      assert((await sampleOnlyVisible(page)) === false, '不显示纯示例提示')
    })
    await check('重复登记被拒绝', async () => {
      await createRecord(page, calibrationValues('CAL-M28'), { expectFailure: true })
      const error = await page.$eval('[data-testid="page-error"]', (el) => el.textContent ?? '')
      assert(error.includes('已存在'), `重复登记提示：${error}`)
      assert(await page.$('[data-testid="create-modal"]'), '校验失败时登记弹窗保留')
      await page.evaluate(() => document.querySelector('[data-testid="create-modal"]')?.remove())
      const liveCount = await countRowsByExactCode(page, 'CAL-M28')
      assert(liveCount === 1, `CAL-M28 页面上始终只有一笔，实际 ${liveCount} 笔`)
    })

    // ---- 两张台账仍可导出原有 CSV 清单 ----
    const calCsv = await exportCsv(page, '/workspace/downloads/scenario1/calibration')
    await check('仪器校准 CSV 清单可导出且含补记编号', () => {
      assert(calCsv.content.startsWith('﻿'), 'CSV 带 BOM')
      assert(calCsv.content.includes('CAL-M28-R') && calCsv.content.includes('CAL-M28'), 'CSV 含两笔校准')
    })
    await gotoModule(page, 'adjustment', { release: true })
    const adjCsv2 = await exportCsv(page, '/workspace/downloads/scenario1/adjustment')
    await check('平差 CSV 清单可导出且含两单', () => {
      assert(adjCsv2.content.includes('AD-M28-1') && adjCsv2.content.includes('AD-M28-2'), 'CSV 含两单')
    })

    // ---- 无关模块与存量数据保留 ----
    await check('其他模块记录未因格式升级丢失', () => {
      const keys = Object.keys(finalArchive.modules)
      assert(keys.length >= 18, `模块数：${keys.length}`)
      assert(finalArchive.modules.benchmark.length >= 3, '水准标石示例保留')
      assert(finalArchive.modules.cpoint.length >= 3, '控制点示例保留')
    })

    let report
    if (failures.length) {
      report = `\n场景一失败：${failures.length}/${passed + failures.length} 项检查未通过`
    } else {
      report = `\n场景一通过：${passed} 项检查全部通过`
    }
    console.log(report)
    if (failures.length) {
      throw new Error(report)
    }
  } finally {
    await browser.close()
  }
}

run().catch((error) => {
  console.error('\n场景一失败：', error)
  process.exit(1)
})
