import { expect, test, type Browser, type TestInfo } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { authSession } from '../../apps/web/server/schema'
import {
  account,
  authState,
  clientAddress,
  signIn,
  withDatabase
} from './support'

// Signed-in journeys use the real Better Auth sign-in page and session cookie.
// Tests that end or expire a session sign in on their own, so the shared
// driver sessions from global setup stay valid.

function freshContext(browser: Browser, info: TestInfo) {
  return browser.newContext({
    baseURL: info.project.use.baseURL,
    viewport: info.project.use.viewport,
    extraHTTPHeaders: { 'cf-connecting-ip': clientAddress() }
  })
}
const sessionToken = (cookies: { name: string; value: string }[]) =>
  cookies.find((c) => c.name.endsWith('session_token'))

test('a driver signs in with their password and returns to the page they asked for', async ({
  browser
}, info) => {
  const context = await freshContext(browser, info)
  try {
    const page = await context.newPage()
    await page.goto('/leaderboard')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/)
    const { email, password } = account('a')
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    // Keyboard only: Enter submits the form.
    await page.getByLabel('Password', { exact: true }).press('Enter')
    await expect(page).toHaveURL(/\/leaderboard$/)
    await expect(
      page.getByRole('heading', { name: 'On the road' })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Account' })).toBeVisible()
    expect((await page.request.get('/api/profile')).status()).toBe(200)
  } finally {
    await context.close()
  }
})

test('a wrong password is refused and leaves the driver signed out', async ({
  browser
}, info) => {
  const context = await freshContext(browser, info)
  try {
    const page = await context.newPage()
    await page.goto('/auth/sign-in')
    await page.getByLabel('Email', { exact: true }).fill(account('a').email)
    await page
      .getByLabel('Password', { exact: true })
      .fill('not-the-right-password')
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.getByText('Invalid email or password')).toBeVisible()
    await expect(page).toHaveURL(/\/auth\/sign-in$/)
    expect(sessionToken(await context.cookies())).toBeUndefined()
    expect((await page.request.get('/api/profile')).status()).toBe(401)
  } finally {
    await context.close()
  }
})

test.describe('with a saved session', () => {
  test.use({ storageState: authState('a') })

  test('the session survives a reload and a new tab', async ({
    page,
    context
  }) => {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Your cab' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Your cab' })).toBeVisible()
    const second = await context.newPage()
    await second.goto('/drivers')
    await expect(
      second.getByRole('heading', { name: "Who's on the road" })
    ).toBeVisible()
    await expect(second.getByText('● live')).toBeVisible()
  })

  test('a signed-in driver cannot change their profile from another site', async ({
    page
  }) => {
    await page.goto('/profile')
    const response = await page.request.patch('/api/profile', {
      headers: { origin: 'https://attacker.example' },
      data: { name: 'hijacked', display_name: 'Hijacked' }
    })
    expect(response.status()).toBe(403)
    const key = await page.request.post('/api/profile/key', {
      headers: { origin: 'https://attacker.example' },
      data: {}
    })
    expect(key.status()).toBe(403)
  })
})

test('signing out ends access to driving pages, the API and the live socket', async ({
  browser
}, info) => {
  const context = await freshContext(browser, info)
  try {
    const page = await context.newPage()
    await signIn(page, 'b')
    await expect(page.getByRole('heading', { name: 'Your cab' })).toBeVisible()
    await page.getByRole('button', { name: 'Account' }).click()
    await page.getByRole('menuitem', { name: 'Sign Out' }).click()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    expect(sessionToken(await context.cookies())).toBeUndefined()
    await page.goto('/drivers')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/)
    expect((await page.request.get('/api/profile')).status()).toBe(401)
    expect((await page.request.get('/ws')).status()).toBe(401)
  } finally {
    await context.close()
  }
})

test('an expired or forged session is treated as signed out', async ({
  browser
}, info) => {
  const context = await freshContext(browser, info)
  try {
    const page = await context.newPage()
    await signIn(page, 'b')
    await expect(page.getByRole('heading', { name: 'Your cab' })).toBeVisible()
    const cookie = sessionToken(await context.cookies())!
    // The cookie holds "<token>.<signature>"; expire only this session.
    const token = decodeURIComponent(cookie.value).split('.')[0]
    await withDatabase((db) =>
      db
        .update(authSession)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(authSession.token, token))
    )
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/)
    expect((await page.request.get('/api/profile')).status()).toBe(401)

    await context.clearCookies()
    await context.addCookies([{ ...cookie, value: 'forged.value' }])
    await page.goto('/drivers')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/)
    expect((await page.request.get('/api/drivers')).status()).toBe(401)
  } finally {
    await context.close()
  }
})

test('signed-out visitors cannot change a profile, rotate a key or touch a photo', async ({
  request,
  baseURL
}) => {
  // Same-site requests, so the only thing missing is a session.
  const headers = { origin: baseURL! }
  const statuses = [
    await request.patch('/api/profile', {
      headers,
      data: { name: 'x1', display_name: 'X' }
    }),
    await request.post('/api/profile/key', { headers, data: {} }),
    await request.put('/api/profile/avatar', { headers, data: 'not-an-image' }),
    await request.delete('/api/profile/avatar', { headers }),
    await request.get('/ws', { headers })
  ].map((response) => response.status())
  expect(statuses).toEqual([401, 401, 401, 401, 401])
})
