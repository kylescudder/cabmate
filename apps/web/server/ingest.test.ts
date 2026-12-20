import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { connect } from './db'
import { createApi } from './api'
import { users } from './schema'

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

function sample(second: number, odometerKm: number) {
  return {
    recordedAt: new Date(Date.now() - 60_000 + second * 1000).toISOString(),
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
function post(apiKey: string, body: unknown, path = '/api/ingest') {
  return anonymous(
    new Request(`http://cabmate.test${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    })
  )
}
const payload = (
  sessionId: string,
  samples = [sample(0, 1000), sample(1, 1000.5)]
) => ({
  sessionId,
  truck: { make: 'Scania', model: 'S 730', fuelCapacityLitres: 800 },
  job: {
    cargo: 'Pallets',
    sourceCity: 'Berlin',
    destinationCity: 'Paris',
    income: 1500
  },
  samples
})

beforeEach(async () => {
  await db.execute(
    sql`truncate users, vehicles, sessions, jobs, telemetry, telemetry_rollup_minute cascade`
  )
  await db.insert(users).values([
    { name: 'mike', displayName: 'Mike', apiKey: 'key-mike' },
    { name: 'sarah', displayName: 'Sarah', apiKey: 'key-sarah' }
  ])
})
afterAll(() => client.end())

describe('telemetry ingest', () => {
  test('rejects an unknown agent key', async () => {
    expect((await post('not-a-key', payload(randomUUID()))).status).toBe(401)
  })

  test('rejects a malformed payload', async () => {
    expect((await post('key-mike', { sessionId: 'nope' })).status).toBe(400)
  })

  test('stores a batch and ignores replayed samples', async () => {
    const body = payload(randomUUID())
    expect(await (await post('key-mike', body)).json()).toEqual({
      ok: true,
      inserted: 2
    })
    expect(await (await post('key-mike', body)).json()).toEqual({
      ok: true,
      inserted: 0
    })
  })

  test('refuses samples for a session owned by another driver', async () => {
    const sessionId = randomUUID()
    await post('key-mike', payload(sessionId))
    expect(
      (await post('key-sarah', payload(sessionId, [sample(5, 1001)]))).status
    ).toBe(403)
  })

  test('ingested driving shows up live and on the leaderboard', async () => {
    await post(
      'key-mike',
      payload(randomUUID(), [sample(58, 1000), sample(59, 1000.5)])
    )
    const get = (path: string) =>
      signedIn(new Request(`http://cabmate.test${path}`)).then((r) => r.json())
    const drivers = (await get('/api/drivers')) as {
      name: string
      status: string
    }[]
    expect(drivers.find((d) => d.name === 'mike')?.status).toBe('online')
    expect(drivers.find((d) => d.name === 'sarah')?.status).toBe('offline')
    const board = (await get('/api/leaderboard')) as {
      name: string
      totalKm: number
    }[]
    expect(board[0]).toMatchObject({ name: 'mike', totalKm: 0.5 })
  })

  test('refuses oversized, empty and out-of-range batches without storing anything', async () => {
    // The body limit is checked before the payload is read or parsed.
    const huge = JSON.stringify({ pad: 'x'.repeat(520_000) })
    const tooLarge = await anonymous(
      new Request('http://cabmate.test/api/ingest', {
        method: 'POST',
        headers: {
          authorization: 'Bearer key-mike',
          'content-type': 'application/json',
          'content-length': String(huge.length)
        },
        body: huge
      })
    )
    expect(tooLarge.status).toBe(413)
    const invalid = [
      // An agent never sends more than 200 samples, or none.
      payload(
        randomUUID(),
        Array.from({ length: 201 }, (_, i) => sample(i % 60, 1000 + i * 0.01))
      ),
      payload(randomUUID(), []),
      // Damage is a 0–1 fraction.
      payload(randomUUID(), [{ ...sample(0, 1000), truckDamage: 1.5 }]),
      payload(randomUUID(), [{ ...sample(0, 1000), cargoDamage: -0.1 }]),
      payload(randomUUID(), [{ ...sample(0, 1000), recordedAt: 'yesterday' }]),
      { ...payload(randomUUID()), truck: { make: 'Volvo' } }
    ]
    for (const body of invalid)
      expect((await post('key-mike', body)).status).toBe(400)
    const [{ count }] = await db.execute<{ count: number }>(
      sql`select count(*)::int count from telemetry`
    )
    expect(count).toBe(0)
  })

  test('read endpoints require a signed-in user', async () => {
    expect(
      (await anonymous(new Request('http://cabmate.test/api/drivers'))).status
    ).toBe(401)
  })
})
