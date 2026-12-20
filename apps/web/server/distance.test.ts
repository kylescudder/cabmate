import { afterAll, beforeAll, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { connect } from './db'
import { createApi } from './api'
import { rollups, users } from './schema'

// Runs against a migrated, disposable database (CI service container or `bun run db:up`).
const { db, client } = connect(
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
)
const anonymous = createApi(
  () => db,
  async () => null
)
const signedIn = createApi(
  () => db,
  async () => ({ id: 'user_reader', name: 'Reader' })
)
const DAY_MS = 86_400_000

async function ingest(apiKey: string, odometers: number[]) {
  const start = Date.now() - 120_000
  const response = await anonymous(
    new Request('http://cabmate.test/api/ingest', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sessionId: randomUUID(),
        truck: { make: 'DAF', model: 'XG+' },
        job: null,
        samples: odometers.map((odometerKm, i) => ({
          recordedAt: new Date(start + i * 1000).toISOString(),
          speedKph: 80,
          rpm: 1300,
          gear: 11,
          fuelLitres: 500,
          odometerKm,
          truckDamage: 0,
          cargoDamage: 0,
          position: { x: 0, z: 0, heading: 0 }
        }))
      })
    })
  )
  expect(response.status).toBe(200)
}
type Row = { name: string; totalKm: number; allTimeKm: number }
const board = async () =>
  (await (
    await signedIn(new Request('http://cabmate.test/api/leaderboard'))
  ).json()) as Row[]

let anna = ''
beforeAll(async () => {
  await db.execute(
    sql`truncate users, vehicles, sessions, jobs, telemetry, telemetry_rollup_minute cascade`
  )
  const [row] = await db
    .insert(users)
    .values({ name: 'anna', displayName: 'Anna', apiKey: 'key-anna' })
    .returning({ id: users.id })
  anna = row.id
})
afterAll(() => client.end())

test('an odometer that goes backwards adds no distance', async () => {
  // 1 km forward, a reset to a lower reading (a new save or truck), then 0.5 km.
  await ingest('key-anna', [1000, 1000.5, 1001, 200, 200.5])
  const [row] = await board()
  expect(row.name).toBe('anna')
  expect(row.totalKm).toBeCloseTo(1.5)
})

test('imported per-minute rollups above 60 km are left out of all-time distance', async () => {
  const old = new Date(Date.now() - 40 * DAY_MS)
  old.setUTCSeconds(0, 0)
  await db.insert(rollups).values([
    // A real minute of driving.
    { userId: anna, bucket: old.toISOString(), distanceKm: 30, samples: 60 },
    // A ferry or profile switch hidden inside one imported minute.
    {
      userId: anna,
      bucket: new Date(old.getTime() + 60_000).toISOString(),
      distanceKm: 900,
      samples: 60
    }
  ])
  const [row] = await board()
  expect(row.totalKm).toBeCloseTo(1.5)
  expect(row.allTimeKm).toBeCloseTo(31.5)
})
