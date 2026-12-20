import { execFileSync } from 'node:child_process'
import { defineConfig } from '@playwright/test'

// A free port, chosen once and inherited by the test workers through the
// environment, so a parallel run or a stray local server never collides.
process.env.RADIO_E2E_PORT ??= execFileSync(
  process.execPath,
  [
    '-e',
    "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close() })"
  ],
  { encoding: 'utf8' }
).trim()
const port = Number(process.env.RADIO_E2E_PORT)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './tests',
  // One shared radio server: listener counts must not interleave.
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }]
  ],
  use: { baseURL },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 } } }
  ],
  // The real radio server, serving the production dashboard build.
  webServer: {
    command: 'bun run build && cd server && bun src/server.ts',
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(port),
      WEB_ROOT: '../web/dist',
      DASHBOARD_ORIGIN: baseURL,
      STREAM_HOSTS: '127.0.0.1'
    }
  }
})
