// Use stock Gitleaks rules. Never send source files to the scanner's download host.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

const version = '8.30.1'
const sha256 = {
  darwin_arm64: 'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
  darwin_x64: 'dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709',
  linux_arm64: 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080',
  linux_x64: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
  windows_arm64: 'b95f5e4f5c425cedca7ee203d9afd29597e692c4924a12ed42f970537c72cc0f',
  windows_x64: 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
}

function install(cwd) {
  if (process.env.GITLEAKS_BIN) return resolve(process.env.GITLEAKS_BIN)
  const windows = process.platform === 'win32'
  const target = (windows ? 'windows' : process.platform) + '_' + process.arch
  if (!sha256[target]) throw Error('Set GITLEAKS_BIN to a local Gitleaks executable.')
  const file = 'gitleaks_' + version + '_' + target + (windows ? '.zip' : '.tar.gz')
  const url = 'https://github.com/gitleaks/gitleaks/releases/download/v' + version + '/' + file
  execFileSync('curl', ['-q', '-fsSL', '--proto', '=https', '--retry', '2', '-o', file, url], { cwd })
  if (createHash('sha256').update(readFileSync(join(cwd, file))).digest('hex') !== sha256[target])
    throw Error('Gitleaks archive checksum mismatch')
  const bin = windows ? 'gitleaks.exe' : 'gitleaks'
  execFileSync('tar', ['-xf', file, bin], { cwd })
  return join(cwd, bin)
}

// Only the compiled mobile bundle contains hundreds of minified Ionic VDOM
// keys. Require each exact key to exist in the lockfile-installed Ionic source.
function ionicKeys() {
  const esm = resolve('mobile/node_modules/@ionic/core/dist/esm')
  const keys = new Set()
  for (const file of readdirSync(esm).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(join(esm, file), 'utf8')
    for (const [, hash] of source.matchAll(/\bkey:\s*['"]([a-f0-9]{40})['"]/g)) keys.add(hash)
  }
  if (!keys.size) return ''
  return "[allowlist]\nregexTarget = 'match'\nregexes = ['^key:`(" + [...keys].join('|') + ")`$']\n"
}

export function scanSecrets(directory, history = false, ionic = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'openwaifu-scan-'))
  try {
    // Never inherit rules, ignored fingerprints or inline exceptions from the candidate.
    writeFileSync(join(cwd, 'rules.toml'), '[extend]\nuseDefault = true\n' + (ionic ? ionicKeys() : ''))
    writeFileSync(join(cwd, 'ignore'), '')
    const flags = history ? ['git', '--log-opts=--all --reflog --full-history -m'] : ['dir']
    const result = spawnSync(install(cwd), [...flags, resolve(directory),
      '--config=rules.toml', '--gitleaks-ignore-path=ignore', '--ignore-gitleaks-allow',
      '--max-decode-depth=3', '--redact=100', '--no-color', '--no-banner',
      '--report-format=json', '--report-path=report.json', '--exit-code=33'], { cwd })
    if (result.error) throw result.error
    if (result.status === 33) {
      for (const { File, StartLine, RuleID, Commit } of JSON.parse(readFileSync(join(cwd, 'report.json'))))
        console.error('Review %s %s %s line %d', RuleID, Commit?.slice(0, 12) || '', JSON.stringify(history ? File : relative(directory, File)), StartLine)
      throw Error('Potential credentials detected. Review privately before sharing.')
    }
    if (result.status !== 0) throw Error('Gitleaks failed. Check Git access and Gitleaks ' + version + '.')
    console.log('Gitleaks passed for ' + (history ? 'Git history.' : 'candidate files.'))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
if (import.meta.main) scanSecrets(process.argv[2] ?? dirname(import.meta.dirname), !process.argv[2], process.argv[2] === 'mobile/dist')
