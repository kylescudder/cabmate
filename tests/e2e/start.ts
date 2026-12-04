// Deliberate external-service boundary: only station state is a fixture. The
// browser exercises the built app, its real adapter, auth guards and API routes.
import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { hashPassword } from 'better-auth/crypto'
import { connectOneShot } from '../../apps/web/server/db'
import { authAccount, authUser } from '../../apps/web/server/schema'
let mode = 'live'
const controlToken = crypto.randomUUID()
mkdirSync('.artifacts/companion-merge', { recursive: true })
await Bun.write('.artifacts/companion-merge/control-token', controlToken)
const upstream = Bun.serve({
  hostname: '127.0.0.1',
  port: 8299,
  fetch(request) {
    const url = new URL(request.url)
    if (
      url.pathname === '/test-mode' &&
      request.headers.get('authorization') === `Bearer ${controlToken}`
    ) {
      mode = url.searchParams.get('mode') || 'live'
      return new Response('ok')
    }
    if (url.pathname !== '/api/state')
      return new Response(null, { status: 404 })
    if (mode === 'down') return new Response('offline', { status: 503 })
    return Response.json({
      stations:
        mode === 'empty'
          ? []
          : [
              {
                id: 'main',
                name: 'RadioMax',
                genre: 'Gaming Music',
                trackTitle: 'max verstappen',
                trackIndex: 0,
                trackCount: 3,
                positionBytes: 4500,
                trackSizeBytes: 10000,
                listeners: 3,
                uptimeSec: 600,
                streamUrl: 'http://old.invalid',
                ets2Url: 'old'
              }
            ]
    })
  }
})
// A verified account outside AUTH_ALLOWED_EMAILS, as after access is removed.
// e2e/run.ts supplies the address and a password generated for this run.
const outsider = process.env.E2E_OUTSIDER_USERNAME
if (outsider && process.env.E2E_OUTSIDER_PASSWORD) {
  const { db, client } = connectOneShot(process.env.TEST_DATABASE_URL)
  await db.delete(authUser).where(eq(authUser.email, outsider))
  const id = randomUUID()
  await db
    .insert(authUser)
    .values({ id, name: 'Former Driver', email: outsider, emailVerified: true })
  await db.insert(authAccount).values({
    id: randomUUID(),
    accountId: id,
    providerId: 'credential',
    userId: id,
    password: await hashPassword(process.env.E2E_OUTSIDER_PASSWORD)
  })
  await client.end()
}
const child = Bun.spawn([process.execPath, 'apps/web/server/index.ts'], {
  stdout: 'inherit',
  stderr: 'inherit',
  env: {
    ...process.env,
    PORT: '3199',
    HOST: '127.0.0.1',
    APP_ORIGIN: 'http://127.0.0.1:3199',
    RADIO_ORIGIN: 'http://127.0.0.1:8299',
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    DATABASE_PASSWORD_FILE: '',
    // Better Auth needs its settings to start; no email is sent by these tests.
    BETTER_AUTH_URL: 'http://127.0.0.1:3199',
    BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    BREVO_API_KEY: 'fixture-never-used',
    AUTH_EMAIL_FROM: 'cabmate@example.com',
    AUTH_ALLOWED_EMAILS: 'driver@example.com'
  }
})
const shutdown = () => {
  child.kill()
  upstream.stop(true)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.exitCode = await child.exited
upstream.stop(true)
