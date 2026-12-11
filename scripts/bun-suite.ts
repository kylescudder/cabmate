// Runs Bun test suites and fails if any test failed, was skipped or went
// missing. A run that passes because a file was renamed, moved or emptied must
// not look green, so each suite has a minimum test count (raise it when adding
// tests) and every test file in the repository must belong to a runner.
//
//   bun scripts/bun-suite.ts web-server web-client agent-units
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'

const SUITES: Record<string, { paths: string[]; minimum: number }> = {
  'web-server': { paths: ['apps/web/server'], minimum: 37 },
  'web-client': { paths: ['apps/web/client'], minimum: 5 },
  'agent-units': { paths: ['apps/client/test'], minimum: 8 },
  'agent-process': { paths: ['apps/client/process'], minimum: 4 },
  'agent-windows': { paths: ['apps/client/windows'], minimum: 4 },
  'db-budget': { paths: ['tests/database'], minimum: 7 }
}
// Run by other tools: Playwright (desktop and mobile journeys) and RadioMax's
// own workspace, which ci-radio.yml checks.
const ELSEWHERE = ['tests/e2e', 'services/radio-max']

const names = process.argv.slice(2)
const unknown = names.filter((name) => !SUITES[name])
if (!names.length || unknown.length) {
  console.error(
    `Usage: bun scripts/bun-suite.ts <${Object.keys(SUITES).join('|')}>...` +
      (unknown.length ? `\nUnknown suite: ${unknown.join(', ')}` : '')
  )
  process.exit(2)
}

const problems: string[] = []

// Bun finds *.test, *_test, *.spec and *_spec files anywhere it is pointed.
const owners = [
  ...Object.values(SUITES).flatMap((suite) => suite.paths),
  ...ELSEWHERE
]
for await (const found of new Bun.Glob(
  '**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mjs,cjs}'
).scan('.')) {
  const file = found.replaceAll('\\', '/')
  if (file.split('/').includes('node_modules')) continue
  if (!owners.some((path) => file === path || file.startsWith(`${path}/`)))
    problems.push(`${file} is not in any test suite, so it never runs`)
}

mkdirSync('.artifacts/bun-tests', { recursive: true })
for (const name of names) {
  const { paths, minimum } = SUITES[name]
  const report = `.artifacts/bun-tests/${name}.xml`
  rmSync(report, { force: true })
  const run = spawnSync(
    'bun',
    ['test', ...paths, '--reporter=junit', `--reporter-outfile=${report}`],
    { stdio: 'inherit' }
  )
  // Bun still exits 0 when it cannot write the report, so a missing report is
  // a failure in its own right.
  if (!existsSync(report)) {
    problems.push(`${name}: no results were written (bun exited ${run.status})`)
    continue
  }
  const totals = readFileSync(report, 'utf8').match(/<testsuites\b[^>]*>/)?.[0]
  const count = (attribute: string) =>
    Number(totals?.match(new RegExp(`\\b${attribute}="(\\d+)"`))?.[1] ?? NaN)
  const tests = count('tests')
  const failed = count('failures')
  const skipped = count('skipped')
  const passed = tests - failed - skipped
  console.log(
    `${name}: ${passed} passed, ${failed} failed, ${skipped} skipped (minimum ${minimum})`
  )
  if (!Number.isFinite(passed))
    problems.push(`${name}: the results could not be read`)
  if (failed) problems.push(`${name}: ${failed} failed`)
  if (skipped) problems.push(`${name}: ${skipped} skipped`)
  if (passed < minimum)
    problems.push(
      `${name}: only ${passed} passed, expected at least ${minimum}`
    )
  if (run.status !== 0)
    problems.push(`${name}: bun test exited ${run.status ?? run.signal}`)
}

if (problems.length) {
  console.error(`\nTest suite incomplete:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
