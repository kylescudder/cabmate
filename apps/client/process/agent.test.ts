// Runs the real agent process (apps/client/src/index.ts) the way Steam runs it
// on Linux with Proton: it reads a /dev/shm-style mirror file and posts batches
// to the app's real ingest handler and a disposable PostgreSQL database. Only the
// game is replaced, by a file this test keeps changing.
//
// Linux only, because the agent refuses to start anywhere else. CI runs it on
// Ubuntu; on a Mac use `bun run test:agent:docker`.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, count, eq, gte, lte } from 'drizzle-orm'
import { createApi } from '../../web/server/api'
import { connect } from '../../web/server/db'
import { telemetry, users } from '../../web/server/schema'
import { telemetryBlock } from '../test/scs-fixture'

if (process.platform !== 'linux')
  throw new Error(
    'The agent runs only on Windows or Linux. Run this suite on Linux (CI does), or `bun run test:agent:docker` on a Mac.'
  )
const databaseUrl = process.env.TEST_DATABASE_URL
if (
  !databaseUrl ||
  !['127.0.0.1', 'localhost', 'postgres'].includes(
    new URL(databaseUrl).hostname
  ) ||
  !new URL(databaseUrl).pathname.endsWith('_test')
)
  throw new Error(
    'TEST_DATABASE_URL must name a migrated, disposable database ending in _test'
  )

const { db, client } = connect(databaseUrl)
const api = createApi(
  () => db,
  async () => null
)
const agentEntry = join(import.meta.dir, '../src/index.ts')

let port = 0
let server: ReturnType<typeof Bun.serve> | undefined
function serverUp() {
  server = Bun.serve({ hostname: '127.0.0.1', port, fetch: api })
  port = server.port!
}
async function serverDown() {
  await server?.stop(true)
  server = undefined
}

const home = mkdtempSync(join(tmpdir(), 'cabmate-agent-home-'))
const configDir = join(home, '.cabmate')
const pendingDir = join(configDir, 'pending')
const shmPath = join(home, 'SCSTelemetry')
const apiKey = randomBytes(24).toString('hex')
let userId = ''

// Stands in for the running game: the plugin rewrites the block every frame.
// Started in beforeAll, once the file exists.
let odometerKm = 5000
let game: ReturnType<typeof setInterval> | undefined
function playGame() {
  odometerKm += 0.02
  const fd = openSync(shmPath, 'r+')
  writeSync(
    fd,
    telemetryBlock({
      odometerKm,
      job: {
        cargo: 'Timber',
        sourceCity: 'Lyon',
        destinationCity: 'Milano',
        income: 9000
      }
    }),
    0,
    undefined,
    0
  )
  closeSync(fd)
}

function agent(args: string[] = [], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, agentEntry, ...args], {
    env: { ...process.env, HOME: home, ...env },
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const output = Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text()
  ]).then(([stdout, stderr]) => stdout + stderr)
  return { child, output }
}

async function eventually(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeout = 15_000
) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${what}`)
    await Bun.sleep(100)
  }
}
const pendingFiles = () =>
  existsSync(pendingDir)
    ? readdirSync(pendingDir).filter((f) => f.endsWith('.json'))
    : []
async function rows(from?: Date, to?: Date) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(telemetry)
    .where(
      and(
        eq(telemetry.userId, userId),
        from ? gte(telemetry.time, from.toISOString()) : undefined,
        to ? lte(telemetry.time, to.toISOString()) : undefined
      )
    )
  return n
}
function queued(key: string, sessionId: string, at: Date) {
  return {
    apiKey: key,
    payload: {
      sessionId,
      truck: { make: 'Volvo', model: 'FH16', fuelCapacityLitres: 900 },
      job: null,
      samples: [
        {
          recordedAt: at.toISOString(),
          speedKph: 70,
          rpm: 1300,
          gear: 11,
          fuelLitres: 500,
          odometerKm: 4000,
          truckDamage: 0,
          cargoDamage: 0,
          position: { x: 10, z: 20, heading: 1 }
        }
      ]
    }
  }
}

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({
      name: `agent-${randomUUID().slice(0, 8)}`,
      displayName: 'Agent Driver',
      apiKey
    })
    .returning({ id: users.id })
  userId = user.id
  writeFileSync(shmPath, telemetryBlock({ odometerKm }))
  game = setInterval(playGame, 200)
  mkdirSync(configDir, { recursive: true })
  serverUp()
  writeFileSync(
    join(configDir, 'config.json'),
    JSON.stringify({
      ingestUrl: `http://127.0.0.1:${port}/api/ingest`,
      apiKey,
      shmPath
    })
  )
})

afterAll(async () => {
  clearInterval(game)
  await serverDown()
  await db.delete(users).where(eq(users.id, userId))
  await client.end()
  rmSync(home, { recursive: true, force: true })
})

describe('telemetry agent', () => {
  test('delivers live driving, keeps it through an outage, replays it once and drops batches the server refuses', async () => {
    // Left over from earlier runs: one batch sent with a key that has since been
    // rotated, queued ahead of a good one.
    mkdirSync(pendingDir, { recursive: true })
    const earlier = new Date(Date.now() - 60_000)
    writeFileSync(
      join(pendingDir, '1-rotated.json'),
      JSON.stringify(queued('0'.repeat(48), randomUUID(), earlier))
    )
    writeFileSync(
      join(pendingDir, '2-good.json'),
      JSON.stringify(queued(apiKey, randomUUID(), earlier))
    )
    const run = agent()
    try {
      // The refused batch is dropped and no longer blocks the one behind it.
      await eventually(
        () => pendingFiles().length === 0,
        'the backlog to clear'
      )
      expect(await rows(earlier, earlier)).toBe(1)
      await eventually(
        async () => (await rows(new Date(Date.now() - 30_000))) >= 3,
        'live samples'
      )

      // Outage: batches go to disk instead of being lost.
      await serverDown()
      const downAt = new Date()
      await eventually(
        () => pendingFiles().length >= 2,
        'batches queued during the outage'
      )
      const upAt = new Date()
      expect(await rows(downAt, upAt)).toBe(0)

      // Recovery: the queue drains, and the samples from the outage arrive.
      serverUp()
      await eventually(
        () => pendingFiles().length === 0,
        'the queue to drain after recovery'
      )
      expect(await rows(downAt, upAt)).toBeGreaterThanOrEqual(2)
    } finally {
      run.child.kill('SIGTERM')
    }
    expect(await run.child.exited).toBe(0)
    const output = await run.output
    expect(output).toContain('connected to SCS telemetry shared memory')
    expect(output).toContain('dropping batch: server rejected it (401')
  }, 45_000)

  test('a stopped agent keeps unsent driving on disk for the next start', async () => {
    await serverDown()
    const run = agent()
    try {
      await eventually(() => pendingFiles().length >= 1, 'a queued batch')
    } finally {
      run.child.kill('SIGTERM')
    }
    expect(await run.child.exited).toBe(0)
    const kept = pendingFiles().length
    expect(kept).toBeGreaterThanOrEqual(1)
    serverUp()
    const next = agent()
    try {
      await eventually(
        () => pendingFiles().length === 0,
        'the next start to replay the queue'
      )
    } finally {
      next.child.kill('SIGTERM')
    }
    expect(await next.child.exited).toBe(0)
  }, 30_000)

  test('as a Steam launch wrapper it exits with the game, or at once if the game cannot start', async () => {
    const game = agent(['/bin/sh', '-c', 'sleep 1; exit 3'])
    expect(await game.child.exited).toBe(3)
    expect(await game.output).toContain('game exited (code 3)')
    const missing = agent([join(home, 'no-such-game')])
    expect(await missing.child.exited).toBe(1)
    expect(await missing.output).toContain('failed to launch game')
  }, 15_000)

  test('without a config it writes a template and stops', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'cabmate-agent-fresh-'))
    try {
      const run = agent([], { HOME: fresh })
      expect(await run.child.exited).toBe(1)
      expect(await run.output).toContain('wrote a template')
      expect(existsSync(join(fresh, '.cabmate', 'config.json'))).toBe(true)
    } finally {
      rmSync(fresh, { recursive: true, force: true })
    }
  })
})
