import { expect, test } from '@playwright/test'

// Signed-out journey: sign-in is invite-only, so the Better Auth endpoints must
// answer the same way for every address and refuse off-site or cross-site use.
const uninvited = 'uninvited@example.com'

// Each test uses its own client address so the app's per-IP auth rate limiter
// never couples one test's requests to another's.
const clientAddress = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`

test('email code sign-in gives the same answer for an uninvited address', async ({
  request
}) => {
  const response = await request.post(
    '/api/auth/email-otp/send-verification-otp',
    {
      headers: { 'cf-connecting-ip': clientAddress() },
      data: { email: uninvited, type: 'sign-in' }
    }
  )
  expect(response.status()).toBe(200)
  expect(await response.json()).toEqual({ success: true })
})

test('email code sign-in refuses methods other than sign-in', async ({
  request
}) => {
  const response = await request.post(
    '/api/auth/email-otp/send-verification-otp',
    {
      headers: { 'cf-connecting-ip': clientAddress() },
      data: { email: uninvited, type: 'forget-password' }
    }
  )
  expect(response.status()).toBe(400)
})

test('magic link sign-in gives the same answer for an uninvited address', async ({
  request
}) => {
  const response = await request.post('/api/auth/sign-in/magic-link', {
    headers: { 'cf-connecting-ip': clientAddress() },
    data: { email: uninvited, callbackURL: '/' }
  })
  expect(response.status()).toBe(200)
  expect(await response.json()).toEqual({ status: true })
})

test('magic link sign-in refuses off-site return addresses', async ({
  request
}) => {
  const response = await request.post('/api/auth/sign-in/magic-link', {
    headers: { 'cf-connecting-ip': clientAddress() },
    data: { email: uninvited, callbackURL: 'https://attacker.example/' }
  })
  expect(response.status()).toBe(403)
})

test('auth endpoints refuse cross-site requests', async ({ request }) => {
  const response = await request.post('/api/auth/sign-in/magic-link', {
    headers: {
      'cf-connecting-ip': clientAddress(),
      'sec-fetch-site': 'cross-site'
    },
    data: { email: uninvited, callbackURL: '/' }
  })
  expect(response.status()).toBe(403)
})

test('an address that is no longer invited cannot sign in, even with the right password', async ({
  browser,
  baseURL
}, info) => {
  test.skip(
    !process.env.E2E_OUTSIDER_PASSWORD,
    'Run through bun run test:e2e, which seeds the fixture account'
  )
  const context = await browser.newContext({
    baseURL,
    viewport: info.project.use.viewport,
    extraHTTPHeaders: { 'cf-connecting-ip': clientAddress() },
    storageState: { cookies: [], origins: [] }
  })
  try {
    const page = await context.newPage()
    await page.goto('/auth/sign-in?redirectTo=%2Fprofile')
    await page
      .getByLabel('Email', { exact: true })
      .fill(process.env.E2E_OUTSIDER_USERNAME!)
    await page
      .getByLabel('Password', { exact: true })
      .fill(process.env.E2E_OUTSIDER_PASSWORD!)
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(
      page.getByText('This account does not have access.')
    ).toBeVisible()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    await page.screenshot({
      path: info.outputPath('former-driver-refused.png'),
      fullPage: true
    })
    expect(
      (await context.cookies()).some((c) => c.name.includes('session_token'))
    ).toBe(false)
    expect((await page.request.get('/api/profile')).status()).toBe(401)
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/)
  } finally {
    await context.close()
  }
})
