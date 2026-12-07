// Runs the compiled Windows agent (apps/client/dist/cabmate-agent.exe) against a
// real "Local\SCSTelemetry" file mapping, the way scs-sdk-plugin exposes the
// game's telemetry. The mapping is created through .NET in PowerShell, so this
// exercises the agent's koffi/kernel32 path without relying on koffi to set up
// the test. The receiver checks every batch against the server's own ingest
// schema; the real ingest handler and database are covered by the Linux suite
// in apps/client/process.
//
// Windows only: `bun run test:agent:windows` (CI runs it on windows-latest).
import { afterAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IngestPayload } from '@cabmate/shared'
import { telemetryBlock } from '../test/scs-fixture'

if (process.platform !== 'win32')
  throw new Error(
    'The Windows agent suite runs on Windows only (CI: windows-latest).'
  )
const exe = join(import.meta.dir, '../dist/cabmate-agent.exe')
if (!existsSync(exe))
  throw new Error(
    `Build the agent first (bun run --filter @cabmate/client build:exe): ${exe}`
  )

const work = mkdtempSync(join(tmpdir(), 'cabmate-win-'))
const apiKey = 'a'.repeat(48)
const received: { authorization: string | null; body: unknown }[] = []
let status = 200
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    received.push({
      authorization: request.headers.get('authorization'),
      body: await request.json().catch(() => null)
    })
    return Response.json({ ok: status === 200 }, { status })
  }
})

// Holds the mapping open, like the running game, until the test stops it.
let game: { kill(): void } | undefined
async function startGame() {
  const fixture = join(work, 'block.bin')
  writeFileSync(
    fixture,
    telemetryBlock({
      make: 'Scania',
      model: 'S 730',
      fuelCapacityLitres: 800,
      speedMs: 25,
      gear: 11,
      odometerKm: 12345.5,
      job: {
        cargo: 'Pallets',
        sourceCity: 'Berlin',
        destinationCity: 'Paris',
        income: 15000
      }
    })
  )
  const script = join(work, 'game.ps1')
  writeFileSync(
    script,
    [
      '$bytes = [IO.File]::ReadAllBytes($args[0])',
      "$map = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateNew('Local\\SCSTelemetry', 32768)",
      '$view = $map.CreateViewAccessor()',
      '$view.WriteArray(0, $bytes, 0, $bytes.Length)',
      "[Console]::Out.WriteLine('ready')",
      'Start-Sleep -Seconds 600'
    ].join('\r\n')
  )
  const powershell = Bun.spawn(
    [
      'powershell',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      fixture
    ],
    { stdout: 'pipe', stderr: 'inherit' }
  )
  game = powershell
  const reader = powershell.stdout.getReader()
  const { value } = await reader.read()
  reader.releaseLock()
  expect(new TextDecoder().decode(value)).toContain('ready')
}

function agent(profile: string) {
  const child = Bun.spawn([exe], {
    env: { ...process.env, USERPROFILE: profile, HOME: profile },
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const output = Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text()
  ]).then(([out, err]) => out + err)
  return { child, output }
}
function profileWithConfig(name: string) {
  const profile = join(work, name)
  mkdirSync(join(profile, '.cabmate'), { recursive: true })
  writeFileSync(
    join(profile, '.cabmate', 'config.json'),
    JSON.stringify({
      ingestUrl: `http://127.0.0.1:${server.port}/api/ingest`,
      apiKey
    })
  )
  return profile
}
async function eventually(
  check: () => boolean,
  what: string,
  timeout = 20_000
) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${what}`)
    await Bun.sleep(100)
  }
}

afterAll(async () => {
  game?.kill()
  await server.stop(true)
  rmSync(work, { recursive: true, force: true })
})

describe('Windows agent', () => {
  test('without a config it writes a template and stops', async () => {
    const profile = join(work, 'fresh')
    mkdirSync(profile)
    const run = agent(profile)
    expect(await run.child.exited).toBe(1)
    expect(await run.output).toContain('wrote a template')
    expect(existsSync(join(profile, '.cabmate', 'config.json'))).toBe(true)
  })

  test('waits for the game while the telemetry mapping does not exist', async () => {
    const run = agent(profileWithConfig('waiting'))
    try {
      await Bun.sleep(2500)
      expect(received).toHaveLength(0)
    } finally {
      run.child.kill()
      await run.child.exited
    }
    expect(await run.output).toContain('waiting for the game to start')
  }, 15_000)

  test('reads the game’s shared memory and sends valid batches with the driver’s key', async () => {
    await startGame()
    const run = agent(profileWithConfig('driving'))
    try {
      await eventually(() => received.length >= 2, 'two batches from the agent')
    } finally {
      run.child.kill()
      await run.child.exited
    }
    expect(await run.output).toContain(
      'connected to SCS telemetry shared memory'
    )
    for (const batch of received) {
      expect(batch.authorization).toBe(`Bearer ${apiKey}`)
      const parsed = IngestPayload.safeParse(batch.body)
      expect(parsed.success).toBe(true)
      const payload = parsed.data!
      expect(payload.truck).toEqual({
        make: 'Scania',
        model: 'S 730',
        fuelCapacityLitres: 800
      })
      expect(payload.job).toEqual({
        cargo: 'Pallets',
        sourceCity: 'Berlin',
        destinationCity: 'Paris',
        income: 15000
      })
      for (const sample of payload.samples) {
        expect(sample.speedKph).toBeCloseTo(90)
        expect(sample.gear).toBe(11)
        expect(sample.odometerKm).toBeCloseTo(12345.5)
      }
    }
  }, 40_000)

  test('keeps batches on disk while the server is failing', async () => {
    status = 503
    const profile = profileWithConfig('outage')
    const run = agent(profile)
    try {
      const pending = join(profile, '.cabmate', 'pending')
      await eventually(
        () =>
          existsSync(pending) &&
          readdirSync(pending).some((file) => file.endsWith('.json')),
        'a queued batch'
      )
    } finally {
      run.child.kill()
      await run.child.exited
      status = 200
    }
  }, 30_000)
})
