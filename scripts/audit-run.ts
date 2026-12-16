// Runs the package audit (npm run audit:packages [folder]): npm audit's report for the folder, judged
// by scripts/audit.ts against audit-exceptions.json. Exits 1 if the check fails. Node runs this file as
// it is (it strips the types). It always runs: it has no "only when run directly" guard to fail open.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { judge, readExceptions } from './audit.ts'

const today = new Date().toISOString().slice(0, 10)
const folder = process.argv[2] ?? '.'
const exceptions = readExceptions(JSON.parse(readFileSync(new URL('../audit-exceptions.json', import.meta.url), 'utf8')), today)
// npm audit exits 1 when it finds anything, so its answer is read whatever its exit code.
const audit = spawnSync('npm', ['audit', '--json'], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
let report: unknown = null
try {
  report = JSON.parse(audit.stdout)
} catch {
  report = null
}
const verdict = judge(report, exceptions, today, folder === '.')
for (const line of verdict.lines) console.log(line)
process.exitCode = verdict.ok ? 0 : 1
