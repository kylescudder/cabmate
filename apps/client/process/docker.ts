// Runs the Linux-only agent process suite on a Mac (or anywhere with Docker):
// a throwaway PostgreSQL container plus the pinned Bun image on a private
// network, fed the working tree (tracked and new files, never ignored ones).
// Everything it starts is removed again, even when the tests fail.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const BUN_IMAGE =
  'oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d'
const POSTGRES_IMAGE = 'postgres:17-alpine'
const id = crypto.randomUUID().slice(0, 8)
const network = `cabmate-agent-test-${id}`
const database = `cabmate-agent-db-${id}`

function docker(args: string[], input?: Buffer) {
  const result = spawnSync('docker', args, {
    input,
    stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit']
  })
  return result.status ?? 1
}
function must(args: string[]) {
  if (docker(args) !== 0) throw new Error(`docker ${args[0]} failed`)
}

let exitCode = 1
try {
  must(['network', 'create', network])
  must([
    'run',
    '-d',
    '--rm',
    '--name',
    database,
    '--network',
    network,
    '--network-alias',
    'postgres',
    '-e',
    'POSTGRES_USER=cabmate',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=cabmate_test',
    POSTGRES_IMAGE
  ])
  const deadline = Date.now() + 60_000
  while (
    spawnSync('docker', [
      'exec',
      database,
      'pg_isready',
      '-U',
      'cabmate',
      '-d',
      'cabmate_test'
    ]).status !== 0
  ) {
    if (Date.now() > deadline) throw new Error('PostgreSQL did not start')
    await Bun.sleep(500)
  }
  const files = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      encoding: 'utf8'
    }
  )
    .stdout.split('\0')
    .filter((file) => file && existsSync(file))
  const tree = spawnSync('tar', ['-c', '--null', '-T', '-', '-f', '-'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    input: files.join('\0'),
    maxBuffer: 512 * 1024 * 1024
  })
  if (tree.status !== 0) throw new Error('Could not package the working tree')
  const url = 'postgres://cabmate@postgres:5432/cabmate_test'
  exitCode = docker(
    [
      'run',
      '-i',
      '--rm',
      '--network',
      network,
      '-e',
      `TEST_DATABASE_URL=${url}`,
      '-e',
      `DATABASE_URL=${url}`,
      '-e',
      'HUSKY=0',
      BUN_IMAGE,
      'sh',
      '-ec',
      'mkdir /app && tar -x -C /app && cd /app && bun install --frozen-lockfile && bun run db:migrate && bun run test:agent'
    ],
    tree.stdout
  )
} finally {
  docker(['rm', '-f', database])
  docker(['network', 'rm', network])
}
process.exit(exitCode)
