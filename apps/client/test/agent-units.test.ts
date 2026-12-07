import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import {
  mkdtempSync,
  readdirSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
  closeSync,
  renameSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IngestPayload } from '@cabmate/shared'
import { BatchBuffer } from '../src/buffer'
import { deliveryOutcome } from '../src/delivery'
import { decodeJob, decodeSample, decodeStatic } from '../src/scs-layout'
import { openTelemetryMap } from '../src/linux-shm'
import { telemetryBlock } from './scs-fixture'

const temps: string[] = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'cabmate-agent-'))
  temps.push(dir)
  return dir
}
afterEach(() => {
  setSystemTime()
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe('delivery outcome', () => {
  test('stored batches are done, permanent refusals are dropped, everything else is retried', () => {
    expect(deliveryOutcome(200)).toBe('sent')
    // Wrong or rotated key, invalid payload, another driver's session, too large.
    for (const status of [400, 401, 403, 404, 413])
      expect(deliveryOutcome(status)).toBe('rejected')
    // Network errors, throttling, timeouts and server faults can recover.
    for (const status of [null, 408, 429, 500, 502, 503])
      expect(deliveryOutcome(status)).toBe('retry')
  })
})

describe('pending batch queue', () => {
  const batch = (odometerKm: number) => ({
    apiKey: 'key',
    payload: {
      sessionId: crypto.randomUUID(),
      truck: { make: 'Volvo', model: 'FH16' },
      job: null,
      samples: [
        {
          recordedAt: new Date().toISOString(),
          speedKph: 1,
          rpm: 1,
          gear: 1,
          fuelLitres: 1,
          odometerKm,
          truckDamage: 0,
          cargoDamage: 0,
          position: { x: 0, z: 0, heading: 0 }
        }
      ]
    }
  })

  test('survives a restart, replays oldest first and forgets cleared batches', async () => {
    const dir = tempDir()
    const first = new BatchBuffer(dir)
    first.persist(batch(1))
    await Bun.sleep(2)
    first.persist(batch(2))
    // A new agent process reads the same folder.
    const restarted = new BatchBuffer(dir)
    const pending = restarted.pending()
    expect(pending.map((p) => p.batch.payload.samples[0].odometerKm)).toEqual([
      1, 2
    ])
    restarted.clear(pending[0].id)
    restarted.clear(pending[0].id) // already gone is fine
    expect(
      restarted.pending().map((p) => p.batch.payload.samples[0].odometerKm)
    ).toEqual([2])
  })
  test('a damaged queue file is set aside instead of blocking the queue', () => {
    const dir = tempDir()
    const queue = new BatchBuffer(dir)
    writeFileSync(
      join(dir, 'pending', '1-truncated.json'),
      '{"apiKey":"key","pay'
    )
    writeFileSync(
      join(dir, 'pending', '2-not-telemetry.json'),
      JSON.stringify({ apiKey: 'key', payload: { anything: 'else' } })
    )
    queue.persist(batch(3))
    expect(
      queue.pending().map((p) => p.batch.payload.samples[0].odometerKm)
    ).toEqual([3])
    const files = readdirSync(join(dir, 'pending'))
    expect(files).toHaveLength(3)
    expect(files).toEqual(
      expect.arrayContaining([
        '1-truncated.json.invalid',
        '2-not-telemetry.json.invalid',
        expect.stringMatching(/^\d+-[a-z0-9]+\.json$/)
      ])
    )
  })
})

describe('SCS telemetry decoding', () => {
  test('a driving block decodes to a valid ingest sample, truck and job', () => {
    const buf = telemetryBlock({
      make: 'Scania',
      model: 'S 730',
      fuelCapacityLitres: 800,
      speedMs: 25,
      rpm: 1450,
      gear: 11,
      fuelLitres: 612.5,
      odometerKm: 12345.5,
      wear: [0.01, 0.2, 0.03, 0, 0.05],
      cargoDamage: 0.04,
      x: -1500.25,
      z: 3200.75,
      rotation: 0.5,
      job: {
        cargo: 'Pallets',
        sourceCity: 'Berlin',
        destinationCity: 'Paris',
        income: 15_000
      }
    })
    const stat = decodeStatic(buf)
    expect(stat).toMatchObject({
      sdkActive: true,
      paused: false,
      onJob: true,
      truck: { make: 'Scania', model: 'S 730', fuelCapacityLitres: 800 }
    })
    const sample = decodeSample(buf, '2026-12-06T10:00:00.000Z')
    expect(sample.speedKph).toBeCloseTo(90)
    expect(sample.gear).toBe(11)
    expect(sample.odometerKm).toBeCloseTo(12345.5)
    // Truck damage is the worst of the five wear values.
    expect(sample.truckDamage).toBeCloseTo(0.2)
    expect(sample.cargoDamage).toBeCloseTo(0.04)
    expect(sample.position.x).toBe(-1500.25)
    expect(sample.position.z).toBe(3200.75)
    expect(sample.position.heading).toBeCloseTo(Math.PI)
    expect(decodeJob(buf)).toEqual({
      cargo: 'Pallets',
      sourceCity: 'Berlin',
      destinationCity: 'Paris',
      income: 15_000
    })
    // What the agent sends must pass the server's own schema.
    expect(
      IngestPayload.safeParse({
        sessionId: crypto.randomUUID(),
        truck: stat.truck,
        job: decodeJob(buf),
        samples: [sample]
      }).success
    ).toBe(true)
  })

  test('no job, a paused game and an inactive plugin are reported as such', () => {
    expect(decodeJob(telemetryBlock({ job: null }))).toBeNull()
    expect(decodeStatic(telemetryBlock({ paused: true })).paused).toBe(true)
    expect(decodeStatic(telemetryBlock({ sdkActive: false })).sdkActive).toBe(
      false
    )
    expect(
      decodeStatic(telemetryBlock({ make: '', model: '' })).truck
    ).toMatchObject({
      make: 'Unknown',
      model: 'Unknown'
    })
  })
})

describe('Linux /dev/shm mirror', () => {
  function mirror() {
    const path = join(tempDir(), 'SCSTelemetry')
    writeFileSync(path, telemetryBlock({ odometerKm: 1 }))
    const update = (odometerKm: number) => {
      // The bridge rewrites the same file in place, like the plugin's mapping.
      const fd = openSync(path, 'r+')
      writeSync(fd, telemetryBlock({ odometerKm }), 0, undefined, 0)
      closeSync(fd)
    }
    return { path, update }
  }

  test('a file left over from the last session is never sampled until it changes', () => {
    const { path, update } = mirror()
    const map = openTelemetryMap({ shmPath: path })
    try {
      setSystemTime(new Date('2026-12-06T10:00:00Z'))
      expect(map.read()).toBeNull()
      update(2)
      expect(decodeSample(map.read()!, '').odometerKm).toBe(2)
    } finally {
      map.close()
    }
  })

  test('a mirror that stops changing for over five seconds goes stale', () => {
    const { path, update } = mirror()
    const map = openTelemetryMap({ shmPath: path })
    try {
      setSystemTime(new Date('2026-12-06T10:00:00Z'))
      update(2)
      expect(map.read()).not.toBeNull()
      setSystemTime(new Date('2026-12-06T10:00:04Z'))
      expect(map.read()).not.toBeNull()
      setSystemTime(new Date('2026-12-06T10:00:06Z'))
      expect(map.read()).toBeNull()
      update(3)
      expect(map.read()).not.toBeNull()
    } finally {
      map.close()
    }
  })

  test('a recreated or missing file is reported instead of read', () => {
    const { path } = mirror()
    const map = openTelemetryMap({ shmPath: path })
    try {
      // The bridge recreates the file when the game restarts.
      writeFileSync(path + '.new', telemetryBlock())
      renameSync(path + '.new', path)
      expect(() => map.read()).toThrow('was replaced or removed')
    } finally {
      map.close()
    }
    expect(() => openTelemetryMap({ shmPath: path + '-missing' })).toThrow(
      'SCS telemetry file not found'
    )
  })
})
