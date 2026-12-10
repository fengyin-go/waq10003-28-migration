// 同源发布演练服务器：同一端口下在旧版（v1）与新版（v2）生产构建之间切换，
// 书签 URL（/、/adjustment、/calibration 等）保持不变，仅切换背后的静态资源目录。
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const LEGACY_DIR = path.resolve(here, '../releases/legacy')
const NEW_DIR = path.resolve(here, '../frontend/dist')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

let target = 'new'
const dirs = { legacy: LEGACY_DIR, new: NEW_DIR }

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function resolveFile(urlPath) {
  const base = dirs[target]
  const clean = decodeURIComponent(urlPath.split('?')[0])
  if (clean === '/desk.html') return path.join(base, 'desk.html')
  // 构建产物。
  if (clean.startsWith('/assets/')) {
    const file = path.join(base, clean)
    if (file.startsWith(base) && (await exists(file))) return file
    return null
  }
  // 根文档。
  if (clean === '/' || clean === '/index.html') return path.join(base, 'index.html')
  // SPA 路由（如 /adjustment、/calibration）回退到入口文档。
  if (!clean.includes('.')) return path.join(base, 'index.html')
  return null
}

const server = http.createServer(async (req, res) => {
  const url = req.url ?? '/'

  if (url.startsWith('/serve') && req.method === 'POST') {
    if (url.includes('legacy')) target = 'legacy'
    if (url.includes('new')) target = 'new'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ target }))
    return
  }
  if (url === '/serve' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ target, dir: dirs[target] }))
    return
  }
  if (url === '/healthz') {
    res.writeHead(200).end('ok')
    return
  }

  const file = await resolveFile(url)
  if (!file || !(await exists(file))) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
})

const port = Number(process.env.PORT ?? 8088)
server.listen(port, '127.0.0.1', () => {
  console.log(`origin server on http://127.0.0.1:${port} serving ${target} (${dirs[target]})`)
})
