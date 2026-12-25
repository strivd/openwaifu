// Inspect decompressed publishable packages. The private local/ siblings never
// enter the upload set. Existing archive tests own file and platform allowlists.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostTarget, targets } from '../plugin/native.mjs'
import { scanSecrets } from './scan-secrets.mjs'
import { homePath } from './source-policy.mjs'

const cwd = join(import.meta.dirname, '../plugin')
const all = process.argv.includes('--all')
const { name, version } = JSON.parse(readFileSync(join(cwd, 'package.json')))
const names = ['openwaifu', name, ...(all ? targets : [hostTarget()]).map(t => t.name)]
const archives = names.map(pkg => pkg.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz')
const dist = join(cwd, 'dist')
assert.deepEqual(readdirSync(dist).filter(p => p.endsWith('.tgz')).sort(), [...archives].sort(),
  'Start with a clean dist directory containing exactly the release archives.')
for (const file of archives) assert.ok(lstatSync(join(dist, file)).isFile(), 'Expected regular archive ' + file)
execFileSync(process.execPath, ['test/archives.mjs', ...(all ? ['--all'] : [])], { cwd, stdio: 'inherit' })

const stage = mkdtempSync(join(tmpdir(), 'openwaifu-npm-'))
try {
  let index = 0
  for (const file of archives) {
    const path = join(dist, file)
    const tar = (...args) => execFileSync('tar', [args[0], path, ...args.slice(1)], { maxBuffer: 128 * 1024 * 1024 })
    // Read regular files via stdout, never extract archive paths onto disk.
    const types = tar('-tvzf').toString().trim().split(/\r?\n/)
    assert.ok(types.every(line => line.startsWith('-')), 'Unexpected link or special file in ' + file)
    for (const entry of tar('-tzf').toString().trim().split(/\r?\n/)) {
      const bytes = tar('-xOf', entry)
      if (entry === 'package/package.json') {
        const pkg = JSON.parse(bytes)
        for (const key of ['scripts', 'publishConfig', 'dependencies', 'devDependencies', 'bundledDependencies'])
          assert.ok(!(key in pkg), 'Unexpected ' + key + ' in ' + file)
        if (pkg.name !== name) assert.ok(!pkg.optionalDependencies, 'Unexpected optional dependencies in ' + file)
      }
      const binary = entry.startsWith('package/bin/')
      const text = binary ? bytes.toString('latin1') : bytes.toString('utf8')
      if (homePath.test(text) || (binary && homePath.test(bytes.toString('utf16le'))))
        throw Error('Local home path in ' + file + '. Rebuild with node scripts/build-npm-host.mjs.')
      // Gitleaks skips binaries. Scan their printable strings, splitting the
      // adjacent Iroh protocol labels that look like a single auth token.
      const printable = binary ? (text.match(/[ -~]{8,}/g) || []).join('\n')
        .replaceAll('iroh-relay-v1iroh-relay-v2iroh-relay-v3', 'iroh-relay-v1\niroh-relay-v2\niroh-relay-v3') : text
      writeFileSync(join(stage, ++index + '-' + entry.replaceAll('/', '-') + '.txt'), printable)
    }
    console.log(createHash('sha256').update(readFileSync(path)).digest('hex'), file)
  }
  scanSecrets(stage)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
