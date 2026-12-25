// Build from the Git index. Validate in a temporary directory before exposing
// the candidate, without executing code from the staged tree.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { checkPath } from './source-policy.mjs'
import { scanSecrets } from './scan-secrets.mjs'

const root = dirname(import.meta.dirname)
if (!process.argv[2]) throw Error('Supply a new destination path.')
const destination = resolve(process.argv[2])
if (existsSync(destination)) throw Error('Destination already exists.')
const paths = []
const index = execFileSync('git', ['ls-files', '--stage', '-z'], { cwd: root, encoding: 'utf8' })
for (const entry of index.split('\0').filter(Boolean)) {
  const file = entry.slice(entry.indexOf('\t') + 1)
  if (!/^100(644|755) [a-f0-9]+ 0\t/.test(entry)) throw Error('Review links, submodules or conflicts before export.')
  checkPath(file)
  paths.push(file)
}

mkdirSync(dirname(destination), { recursive: true })
const stage = mkdtempSync(join(dirname(destination), '.openwaifu-export-'))
try {
  execFileSync('git', ['checkout-index', '--ignore-skip-worktree-bits', '-z', '--stdin', '--prefix=' + stage + sep],
    { cwd: root, input: paths.join('\0') + '\0' })
  // Keep both the reviewed inputs and their original hash manifest. A source
  // checkout should have the same characters and voices as the staged app.
  execFileSync(process.execPath, [join(root, 'scripts/check-boundary.mjs'), '--export', stage], { stdio: 'inherit' })
  scanSecrets(stage)
  renameSync(stage, destination)
  console.log('Source review candidate with character and voice assets created at ' + destination)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
