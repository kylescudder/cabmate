import { defineConfig } from '@playwright/test'

// e2e/run.ts picks free ports and seeds the accounts; run the suite through it.
const port = process.env.E2E_APP_PORT
if (!port)
  throw new Error(
    'Run the browser suite with `bun run test:e2e`, which prepares a throwaway database, accounts and ports.'
  )
const artifacts = '.artifacts/companion-merge'

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { outputFolder: artifacts + '/playwright-report', open: 'never' }],
    ['json', { outputFile: artifacts + '/results.json' }]
  ],
  globalSetup: './tests/e2e/global-setup.ts',
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 } } }
  ],
  webServer: {
    command: 'bun tests/e2e/start.ts',
    url: `http://127.0.0.1:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000
  }
})
