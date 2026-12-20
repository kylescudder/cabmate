import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { IngestPayload } from '@cabmate/shared'

// On-disk fallback queue: each unsent batch is one file under <configDir>/pending.
// We replay them on startup and on every successful POST. The api key is stored
// alongside the payload because the ingest contract carries it in the
// Authorization header, not the body.

export interface PendingBatch {
  apiKey: string
  payload: IngestPayload
}

// Only a well-formed batch the agent itself could have written is ever sent.
function parseBatch(text: string): PendingBatch | null {
  try {
    const value = JSON.parse(text) as { apiKey?: unknown; payload?: unknown }
    const payload = IngestPayload.safeParse(value?.payload)
    return typeof value?.apiKey === 'string' &&
      /^[\x21-\x7e]+$/.test(value.apiKey) &&
      payload.success
      ? { apiKey: value.apiKey, payload: payload.data }
      : null
  } catch {
    return null
  }
}

export class BatchBuffer {
  private dir: string

  constructor(configDir: string) {
    this.dir = join(configDir, 'pending')
    mkdirSync(this.dir, { recursive: true })
  }

  persist(batch: PendingBatch): void {
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
    // Write then rename, so a crash or power cut never leaves half a batch.
    const temp = join(this.dir, name + '.tmp')
    writeFileSync(temp, JSON.stringify(batch), 'utf8')
    renameSync(temp, join(this.dir, name))
  }

  pending(): { id: string; batch: PendingBatch }[] {
    const batches: { id: string; batch: PendingBatch }[] = []
    for (const id of readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const path = join(this.dir, id)
      let batch: PendingBatch | null = null
      try {
        batch = parseBatch(readFileSync(path, 'utf8'))
      } catch {
        continue // removed meanwhile
      }
      if (batch) batches.push({ id, batch })
      else {
        // A damaged file would otherwise block the queue forever. Keep it for
        // inspection, out of the queue.
        console.error(`setting aside unreadable queued batch ${id}`)
        try {
          renameSync(path, path + '.invalid')
        } catch {
          // already gone — fine
        }
      }
    }
    return batches
  }

  clear(id: string): void {
    try {
      unlinkSync(join(this.dir, id))
    } catch {
      // already gone — fine
    }
  }
}
