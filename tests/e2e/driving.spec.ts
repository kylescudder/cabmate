import { randomUUID } from 'node:crypto'
import {
  expect,
  request as requests,
  test,
  type APIRequestContext
} from '@playwright/test'
import { sql } from 'drizzle-orm'
import {
  authState,
  setProfile,
  ingest,
  noHorizontalScroll,
  ownProfile,
  sample,
  withDatabase
} from './support'

// Driver B watches; Driver A's telemetry arrives through the real ingest
// endpoint with A's own agent key, exactly as the agent sends it.
test.use({ storageState: authState('b') })

let asA: APIRequestContext
let a: { name: string; display_name: string; api_key: string }

test.beforeEach(async ({ baseURL, page }) => {
  // Each test starts with no driving recorded and drivers with unique names.
  await withDatabase((db) =>
    db.execute(
      sql`truncate telemetry, telemetry_rollup_minute, jobs, sessions, vehicles cascade`
    )
  )
  const id = randomUUID().slice(0, 6)
  asA = await requests.newContext({ baseURL, storageState: authState('a') })
  a = await setProfile(asA, baseURL!, `lena-${id}`, `Lena ${id}`)
  await setProfile(page.request, baseURL!, `mo-${id}`, `Mo ${id}`)
})
test.afterEach(() => asA.dispose())

const seconds = (n: number) => new Date(Date.now() - n * 1000)
async function drive(cargo: string, sessionId = randomUUID(), from = 1000) {
  const response = await ingest(asA, a.api_key, {
    sessionId,
    cargo,
    samples: [
      sample(from, seconds(2)),
      sample(from + 0.5, seconds(1)),
      sample(from + 1, seconds(0))
    ]
  })
  expect(response.status()).toBe(200)
  return sessionId
}

test('a friend’s drive appears live without a reload, then on their page and the leaderboard', async ({
  page
}) => {
  await page.goto('/drivers')
  await expect(page.getByText('● live')).toBeVisible()
  // The socket may first replay the last known state; its sweep corrects it within 5 s.
  await expect(page.getByText('No-one online right now.')).toBeVisible({
    timeout: 10_000
  })
  await page.evaluate(
    () => ((window as unknown as { marker: number }).marker = 1)
  )

  const session = await drive('Pallets')
  const card = page.getByRole('link').filter({ hasText: a.display_name })
  await expect(card).toContainText('online')
  await expect(card).toContainText('Scania S 730')
  await expect(card).toContainText('Pallets')
  await expect(card).toContainText('Berlin → Paris')
  await expect(page.getByText('No-one online right now.')).toHaveCount(0)

  // A new job on the same drive is pushed over the socket; the page never reloads.
  await ingest(asA, a.api_key, {
    sessionId: session,
    cargo: 'Timber',
    samples: [sample(1001.5)]
  })
  await expect(card).toContainText('Timber')
  expect(
    await page.evaluate(() => (window as unknown as { marker?: number }).marker)
  ).toBe(1)

  await card.click()
  await expect(page).toHaveURL(new RegExp(`/u/${a.name}$`))
  await expect(
    page.getByRole('heading', { name: a.display_name })
  ).toBeVisible()
  await expect(
    page.getByRole('row').filter({ hasText: 'Berlin → Paris' }).first()
  ).toBeVisible()
  await expect(page.getByText('No driving in the last 14 days.')).toHaveCount(0)
  await page.reload()
  await expect(
    page.getByRole('row').filter({ hasText: 'Berlin → Paris' }).first()
  ).toBeVisible()

  await page.goto('/leaderboard')
  const rows = page.getByRole('row')
  await expect(rows.nth(1)).toContainText(a.display_name)
})

test('offline drivers, empty histories and unknown drivers are shown as such', async ({
  page
}) => {
  // A drove two minutes ago: recorded, but no longer online.
  expect(
    (
      await ingest(asA, a.api_key, {
        cargo: 'Steel',
        samples: [sample(2000, seconds(120))]
      })
    ).status()
  ).toBe(200)
  await page.goto('/drivers')
  // The socket may first replay the last known state; its sweep corrects it within 5 s.
  await expect(page.getByText('No-one online right now.')).toBeVisible({
    timeout: 10_000
  })
  const card = page.getByRole('link').filter({ hasText: a.display_name })
  await expect(card).toContainText('offline')
  await expect(page.getByRole('heading', { name: 'Offline' })).toBeVisible()

  const b = await ownProfile(page.request)
  await page.goto(`/u/${b.name}`)
  await expect(
    page.getByRole('heading', { name: b.display_name })
  ).toBeVisible()
  await expect(page.getByText('No driving in the last 14 days.')).toBeVisible()

  await page.goto('/u/no-such-driver')
  await expect(page.getByRole('alert')).toHaveText('Driver not found')
})

test('when the live socket is cut, the page says so and keeps updating by polling', async ({
  page
}) => {
  // Network boundary only: the browser's socket is closed; the API stays real.
  await page.routeWebSocket(/\/ws$/, (socket) => socket.close())
  await page.goto('/drivers')
  await expect(page.getByText('○ disconnected')).toBeVisible()
  await drive('Glass')
  await expect(
    page.getByRole('link').filter({ hasText: a.display_name })
  ).toContainText('Glass', {
    timeout: 10_000
  })
})

test('drivers cannot write into each other’s drives or see each other’s keys', async ({
  page
}) => {
  const session = await drive('Pallets')
  const b = await ownProfile(page.request)
  const intrusion = await ingest(page.request, b.api_key, {
    sessionId: session,
    samples: [sample(5)]
  })
  expect(intrusion.status()).toBe(403)
  expect(await intrusion.json()).toEqual({
    error: 'Session belongs to another driver'
  })

  const driver = await page.request.get(`/api/drivers/${a.name}`)
  expect(driver.status()).toBe(200)
  const list = await page.request.get('/api/drivers')
  expect(list.status()).toBe(200)
  for (const body of [await driver.text(), await list.text()]) {
    expect(body).toContain(a.name)
    expect(body).not.toContain(a.api_key)
    expect(body).not.toContain('api_key')
  }
})

test('driving pages fit the screen and start with a skip link', async ({
  page
}) => {
  for (const path of ['/', '/drivers', '/leaderboard', '/profile']) {
    await page.goto(path)
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' })
    ).toBeAttached()
    await noHorizontalScroll(page)
  }
  await page.goto('/drivers')
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('link', { name: 'Skip to content' })
  ).toBeFocused()
})
