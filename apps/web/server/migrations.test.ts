import { afterAll, beforeEach, expect, test } from 'bun:test'
import { sql } from 'drizzle-orm'
import { connect } from './db'
import { users } from './schema'

// Runs against a migrated, disposable database (CI service container or `bun run db:up`).
const { db, client } = connect(
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
)
beforeEach(async () => {
  await db.execute(sql`truncate users cascade`)
})
afterAll(() => client.end())

test('0004 gives untouched placeholder usernames a valid name and leaves the rest alone', async () => {
  const old = 'driver-0a1b2c3d-4e5f-4a6b-8c7d-'
  const clash = 'driver-11111111-2222-4333-8444-'
  await db.insert(users).values([
    { name: old, displayName: 'Driver', apiKey: 'k1' },
    { name: 'night-trucker', displayName: 'Night Trucker', apiKey: 'k2' },
    // Someone already holds the shorter name, so this one must stay as it was.
    { name: clash, displayName: 'Driver', apiKey: 'k3' },
    { name: clash.slice(0, -1), displayName: 'Taken', apiKey: 'k4' },
    // Current placeholders already end on a hex digit.
    {
      name: 'driver-99999999-8888-4777-8666',
      displayName: 'Driver',
      apiKey: 'k5'
    }
  ])
  const migration = await Bun.file(
    new URL('../drizzle/0004_fix_placeholder_usernames.sql', import.meta.url)
  ).text()
  await db.execute(sql.raw(migration))
  const names = (await db.select({ name: users.name }).from(users))
    .map((u) => u.name)
    .sort()
  expect(names).toEqual(
    [
      'driver-0a1b2c3d-4e5f-4a6b-8c7d',
      'night-trucker',
      clash,
      clash.slice(0, -1),
      'driver-99999999-8888-4777-8666'
    ].sort()
  )
  // Every renamed placeholder now passes the API's username rule.
  expect('driver-0a1b2c3d-4e5f-4a6b-8c7d').toMatch(
    /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/
  )
})
