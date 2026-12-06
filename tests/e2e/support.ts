import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { connectOneShot } from '../../apps/web/server/db'

export const artifacts = '.artifacts/companion-merge'
// Session cookies for the seeded drivers. Kept out of the uploaded artifacts.
export const authState = (who: 'a' | 'b') =>
  `.artifacts/e2e-auth/driver-${who}.json`

type Who = 'a' | 'b' | 'outsider'
const prefix = {
  a: 'E2E_DRIVER_A',
  b: 'E2E_DRIVER_B',
  outsider: 'E2E_OUTSIDER'
}
export function account(who: Who) {
  const email = process.env[prefix[who] + '_USERNAME']
  const password = process.env[prefix[who] + '_PASSWORD']
  if (!email || !password)
    throw new Error(
      'Run the browser suite with `bun run test:e2e`, which seeds the accounts'
    )
  return { email, password }
}

// A distinct client address per sign-in, so the app's per-IP auth rate limiter
// never couples one test's attempts to another's.
export const clientAddress = () =>
  `198.51.100.${Math.floor(Math.random() * 250) + 1}`

// Signs in through the real sign-in page. Leaves the page wherever the app sends it.
export async function signIn(page: Page, who: Who, path = '/auth/sign-in') {
  const { email, password } = account(who)
  await page.goto(path)
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In' }).click()
}

// The RadioMax station fixture (the app's only replaced external service).
export async function radioMode(
  request: APIRequestContext,
  mode: 'live' | 'down' | 'empty'
) {
  const token = await readFile(artifacts + '/control-token', 'utf8')
  const response = await request.get(
    `http://127.0.0.1:${process.env.E2E_RADIO_PORT}/test-mode?mode=${mode}`,
    { headers: { authorization: `Bearer ${token}` } }
  )
  expect(response.ok()).toBe(true)
}

// Direct access to the run's throwaway database, for arranging state the UI
// cannot reach (an expired session, an empty driving history).
export async function withDatabase<T>(
  work: (db: ReturnType<typeof connectOneShot>['db']) => Promise<T>
) {
  const { db, client } = connectOneShot(process.env.TEST_DATABASE_URL)
  try {
    return await work(db)
  } finally {
    await client.end()
  }
}

// The signed-in driver's own profile, through the real API.
export async function ownProfile(request: APIRequestContext) {
  const response = await request.get('/api/profile')
  expect(response.status()).toBe(200)
  return (await response.json()) as {
    name: string
    display_name: string
    api_key: string
  }
}

// Sets a driver's username and display name through the real API, as the
// profile form does, so each test can find its driver by a unique name.
export async function setProfile(
  request: APIRequestContext,
  origin: string,
  name: string,
  displayName: string
) {
  const response = await request.patch('/api/profile', {
    headers: { origin },
    data: { name, display_name: displayName }
  })
  expect(response.status()).toBe(200)
  return ownProfile(request)
}

export function sample(odometerKm: number, at = new Date()) {
  return {
    recordedAt: at.toISOString(),
    speedKph: 80,
    rpm: 1400,
    gear: 10,
    fuelLitres: 600,
    odometerKm,
    truckDamage: 0,
    cargoDamage: 0,
    position: { x: 1300, z: -200, heading: 0 }
  }
}

// Posts a batch to the real ingest endpoint exactly as the agent does.
export function ingest(
  request: APIRequestContext,
  apiKey: string,
  batch: {
    sessionId?: string
    cargo?: string
    samples: ReturnType<typeof sample>[]
  }
) {
  return request.post('/api/ingest', {
    headers: { authorization: `Bearer ${apiKey}` },
    data: {
      sessionId: batch.sessionId ?? randomUUID(),
      truck: { make: 'Scania', model: 'S 730', fuelCapacityLitres: 800 },
      job: batch.cargo
        ? {
            cargo: batch.cargo,
            sourceCity: 'Berlin',
            destinationCity: 'Paris',
            income: 1500
          }
        : null,
      samples: batch.samples
    }
  })
}

export async function noHorizontalScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
}
