// 浏览器 E2E 公共库：驱动生产 Chromium，在同源旧/新构建之间演练升级、回退、再升级。
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import puppeteer from 'puppeteer-core'

export const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8088'
export const CHROMIUM = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium'
export const LEGACY_KEY = 'survey-station:entries'
export const ARCHIVE_KEY = 'survey-station:archive'
export const OWNER = 'survey-station:archive-owner'

export async function serve(target) {
  const res = await fetch(`${BASE}/serve/${target}`, { method: 'POST' })
  if (!res.ok) throw new Error(`切换构建到 ${target} 失败`)
  return res.json()
}

export async function launchBrowser() {
  return puppeteer.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  })
}

export async function newPage(browser, { cpuThrottle = 1, disableCache = true } = {}) {
  const page = await browser.newPage()
  await page.setViewport({ width: 1280, height: 800 })
  await page.setCacheEnabled(!disableCache)
  const client = await page.target().createCDPSession()
  if (cpuThrottle > 1) {
    await client.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle })
  }
  await client.send('Network.setCacheDisabled', { cacheDisabled: disableCache })
  return { page, client }
}

// 必须先落在同源页面上才能写 localStorage；/healthz 不加载应用，是干净的播种入口。
export async function seedStorage(page, key, value) {
  await page.goto(`${BASE}/healthz`, { waitUntil: 'domcontentloaded' })
  await page.evaluate(
    ([k, v]) => window.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)),
    [key, value],
  )
}

export async function clearStorage(page) {
  await page.goto(`${BASE}/healthz`, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => window.localStorage.clear())
}

export async function gotoModule(page, moduleKey, { release = false } = {}) {
  const url = `${BASE}/${moduleKey}${release ? '?release=1' : ''}`
  await page.goto(url, { waitUntil: 'networkidle0' })
  await page.waitForSelector(`section[data-module="${moduleKey}"]`)
}

export async function rowIdByCode(page, code) {
  return page.evaluate((wanted) => {
    const tr = [...document.querySelectorAll('.table-scroll tbody tr')].find((row) =>
      [...row.querySelectorAll('td')].some((td) => td.textContent?.trim() === wanted),
    )
    if (!tr) return null
    const match = tr.getAttribute('data-testid')?.match(/^row-(.+)$/)
    return match ? Number(match[1]) : null
  }, code)
}

export async function rowStatus(page, code) {
  return page.evaluate((wanted) => {
    const tr = [...document.querySelectorAll('.table-scroll tbody tr')].find((row) =>
      [...row.querySelectorAll('td')].some((td) => td.textContent?.trim() === wanted),
    )
    return tr ? tr.getAttribute('data-status') : null
  }, code)
}

export async function createRecord(page, values, { expectFailure = false } = {}) {
  await page.click('[data-testid="open-create"]')
  await page.waitForSelector('[data-testid="create-modal"]')
  for (const [field, value] of Object.entries(values)) {
    const handle = await page.$(`[data-testid="create-${field}"]`)
    if (!handle) throw new Error(`登记表单缺少字段 ${field}`)
    await handle.type(String(value))
  }
  if (expectFailure) {
    await page.click('[data-testid="submit-create"]')
    await page.waitForSelector('[data-testid="page-error"]')
    return
  }
  await Promise.all([
    page.waitForFunction(() => !document.querySelector('[data-testid="create-modal"]')),
    page.click('[data-testid="submit-create"]'),
  ])
}

export async function confirmRecord(page, id) {
  await page.click(`[data-testid="action-${id}-确认记录"]`)
  await page.waitForFunction(
    (wanted) => {
      const tr = document.querySelector(`[data-testid="row-${wanted}"]`)
      return tr?.getAttribute('data-status') === '已确认'
    },
    { timeout: 5000 },
    id,
  )
}

export async function getArchive(page) {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null'), ARCHIVE_KEY)
}

export async function getLegacy(page) {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null'), LEGACY_KEY)
}

export async function getOwner(page) {
  return page.evaluate((key) => window.localStorage.getItem(key), OWNER)
}

export async function waitForFlush(page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)))
}

export async function perfMarks(page) {
  return page.evaluate(() => window.__SURVEY_PERF_MARKS__ ?? [])
}

export async function clickRollback(page, testid) {
  const before = await page.$eval(
    '[data-testid="handoff-status"]',
    (el) => el?.textContent ?? '',
  ).catch(() => '')
  await page.click(`[data-testid="${testid}"]`)
  await page.waitForFunction(
    (prev) => {
      const el = document.querySelector('[data-testid="handoff-status"]')
      return Boolean(el) && (el.textContent ?? '') !== prev
    },
    { timeout: 5000 },
    before,
  )
  return page.$eval('[data-testid="handoff-status"]', (el) => el.textContent?.trim())
}

export async function sampleOnlyVisible(page) {
  return (await page.$('[data-testid="sample-only-warning"]')) !== null
}

export async function ledgerCodes(page) {
  return page.$$eval('[data-testid^="ledger-"]', (rows) =>
    rows.map((row) => row.getAttribute('data-testid')?.replace('ledger-', '') ?? ''),
  )
}

export async function exportCsv(page, downloadDir) {
  await emptyDir(downloadDir)
  const client = await page.target().createCDPSession()
  await client.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloadDir,
    eventsEnabled: true,
  })
  await page.click('[data-testid="export"]')
  const deadline = Date.now() + 15000
  let files = []
  while (Date.now() < deadline) {
    files = (await readdir(downloadDir)).filter((name) => name.endsWith('.csv'))
    if (files.length) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (!files.length) throw new Error('CSV 导出超时')
  // 等浏览器写完，避免读到截断的大文件（如 3600 行标石清单）：连续两次大小一致即稳定。
  const file = path.join(downloadDir, files[0])
  let previous = -1
  while (Date.now() < deadline) {
    const current = (await stat(file).catch(() => ({ size: 0 }))).size
    if (current > 0 && current === previous) break
    previous = current
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return { file, content: await readFile(file, 'utf8') }
}

export async function countRowsByExactCode(page, code) {
  return page.$$eval('.table-scroll tbody tr', (rows, wanted) =>
    rows.filter((tr) => [...tr.querySelectorAll('td')].some((td) => td.textContent?.trim() === wanted)).length,
  code)
}

export async function emptyDir(dir) {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
}

export function calibrationValues(code) {
  return {
    仪器编号: code,
    校准项目: '水准仪i角检验',
    校准日期: '2026-12-01',
    登记编号: code,
    负责人: '值班员',
    生效版本: 'v1',
    附注: `仪器校准 ${code}`,
  }
}

export function adjustmentValues(code, scheme = 'M28控制网平差') {
  return {
    计算方案: scheme,
    自由度数: '12',
    验后中误差: '±2.1mm',
    登记编号: code,
    负责人: '值班员',
    生效版本: 'v1',
    附注: `平差计算 ${code}`,
  }
}

export function assert(condition, message) {
  if (!condition) {
    throw new Error(`断言失败：${message}`)
  }
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
