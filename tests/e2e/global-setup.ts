// Signs both seeded drivers in through the real sign-in page once, and keeps
// their session cookies (mode 0600, outside the uploaded artifacts) for the
// signed-in specs. Runs after Playwright has started the app.
import { chmod, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { chromium, expect, type FullConfig } from '@playwright/test'
import { authState, clientAddress, signIn } from './support'

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL
  const browser = await chromium.launch()
  try {
    for (const who of ['a', 'b'] as const) {
      const context = await browser.newContext({
        baseURL,
        extraHTTPHeaders: { 'cf-connecting-ip': clientAddress() }
      })
      const page = await context.newPage()
      await signIn(page, who)
      await expect(page).toHaveURL(/\/profile$/)
      await expect(
        page.getByRole('heading', { name: 'Your cab' })
      ).toBeVisible()
      const path = authState(who)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await context.storageState({ path })
      await chmod(path, 0o600)
      await context.close()
    }
  } finally {
    await browser.close()
  }
}
