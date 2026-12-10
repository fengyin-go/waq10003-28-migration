// 统一入口：启动同源发布演练服务器，依次跑两个浏览器场景。
import { spawn } from 'node:child_process'
import process from 'node:process'

const PORT = process.env.PORT ?? '8088'

function runNode(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { stdio: 'inherit', env: process.env })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${script} 退出码 ${code}`))))
  })
}

const server = spawn(process.execPath, ['server.mjs'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, PORT },
})

server.stdout.on('data', (chunk) => process.stdout.write(`[server] ${chunk}`))

async function waitForHealth() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`)
      if (res.ok) return
    } catch {
      // 服务器尚未就绪，继续等。
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('演练服务器未在 5 秒内就绪')
}

try {
  await waitForHealth()
  console.log('=== 场景一：发布演练（升级/回退/中断续办/再升级） ===')
  await runNode('e2e/scenario1-release.mjs')
  console.log('\n=== 场景二：生产 Chromium 性能验证 ===')
  await runNode('e2e/scenario2-performance.mjs')
  console.log('\n全部浏览器场景通过')
} catch (error) {
  console.error('\n演练失败：', error.message)
  process.exitCode = 1
} finally {
  server.kill()
}
