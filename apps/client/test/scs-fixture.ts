// Builds an SCSTelemetry block the way scs-sdk-plugin revision 12 lays it out
// (scs-telemetry/inc/scs-telemetry-common.hpp). The offsets are restated here
// from the plugin header on purpose, so an accidental change to the agent's
// decoder fails a test instead of silently uploading wrong numbers.
import { SHM_SIZE } from '../src/telemetry-map'

export interface Drive {
  sdkActive?: boolean
  paused?: boolean
  make?: string
  model?: string
  fuelCapacityLitres?: number
  speedMs?: number
  rpm?: number
  gear?: number
  fuelLitres?: number
  odometerKm?: number
  wear?: [number, number, number, number, number]
  cargoDamage?: number
  x?: number
  z?: number
  rotation?: number
  job?: {
    cargo: string
    sourceCity: string
    destinationCity: string
    income: number
  } | null
}

function writeString(buf: Buffer, offset: number, value: string) {
  buf.fill(0, offset, offset + 64)
  buf.write(value, offset, 63, 'utf8')
}

export function telemetryBlock(
  drive: Drive = {},
  buf = Buffer.alloc(SHM_SIZE)
) {
  buf[0] = drive.sdkActive === false ? 0 : 1
  buf[4] = drive.paused ? 1 : 0
  buf.writeInt32LE(drive.gear ?? 10, 504)
  buf.writeFloatLE(drive.fuelCapacityLitres ?? 800, 704)
  buf.writeFloatLE(drive.speedMs ?? 22.5, 948)
  buf.writeFloatLE(drive.rpm ?? 1400, 952)
  buf.writeFloatLE(drive.fuelLitres ?? 600, 1000)
  const wear = drive.wear ?? [0, 0, 0, 0, 0]
  wear.forEach((value, i) => buf.writeFloatLE(value, 1036 + i * 4))
  buf.writeFloatLE(drive.odometerKm ?? 1000, 1056)
  buf.writeFloatLE(drive.cargoDamage ?? 0, 1468)
  buf.writeDoubleLE(drive.x ?? 1300, 2200)
  buf.writeDoubleLE(drive.z ?? -200, 2216)
  buf.writeDoubleLE(drive.rotation ?? 0.25, 2224)
  writeString(buf, 2364, drive.make ?? 'Scania')
  writeString(buf, 2492, drive.model ?? 'S 730')
  const job = drive.job === undefined ? null : drive.job
  buf[4300] = job ? 1 : 0
  writeString(buf, 2620, job?.cargo ?? '')
  writeString(buf, 2748, job?.destinationCity ?? '')
  writeString(buf, 3004, job?.sourceCity ?? '')
  buf.writeBigUInt64LE(BigInt(job?.income ?? 0), 4000)
  return buf
}
