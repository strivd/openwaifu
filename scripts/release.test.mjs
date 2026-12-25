import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkPath, homePath } from './source-policy.mjs'

test('a forced Git add cannot override the source boundary', () => {
  for (const file of ['.env.local', 'plugin/.npmrc', 'relay/.dev.vars.test', 'mobile/signing.jks',
    'mobile/GoogleService-Info.plist', 'mobile/google-services.json', 'plugin/bin/openwaifu-host',
    'mobile/ios/project', 'relay/service-account.json', 'plugin/dist/upload.tgz', 'website/dist/index.html',
    'private/note', 'artifacts/receipt', 'plugin/.openclaw/auth-profiles.json', 'scripts/id_ed25519'])
    assert.throws(() => checkPath(file), Error, file)
  for (const file of ['.env.example', 'relay/wrangler.example.jsonc', 'plugin/transport/src/bin/openwaifu-host.rs',
    'website/public/assets/mark.svg', 'mobile/package-lock.json']) checkPath(file)
})

test('embedded Rust home paths are detected across build platforms', () => {
  for (const path of ['/Users', '/home', 'C:/Users'])
    assert.ok(homePath.test(path + '/developer/.cargo/registry'))
  assert.ok(homePath.test(('C:/Users' + '/developer/project').replaceAll('/', '\\')))
  assert.ok(!homePath.test('/cargo/registry/src'))
})

test('the exporter keeps reviewed characters and speech and rejects unsafe staged files', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'openwaifu-release-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd })
  const write = (path, text) => writeFileSync(join(cwd, path), text)
  const run = () => spawnSync(process.execPath, ['scripts/export-source.mjs', 'out'], { cwd, encoding: 'utf8' })
  for (const dir of ['scripts', 'mobile/src/setup', 'mobile/src/voices', 'mobile/native/speech'])
    mkdirSync(join(cwd, dir), { recursive: true })
  for (const file of ['scripts/export-source.mjs', 'scripts/check-boundary.mjs', 'scripts/source-policy.mjs',
    'scripts/scan-secrets.mjs'])
    copyFileSync(join(import.meta.dirname, '..', file), join(cwd, file))
  git('init', '-q')
  const models = {}, speech = {}, portraits = {}
  const fixture = (path) => {
    const data = path.endsWith('.json') ? '{}' : 'fixture\0' + path
    write(path, data)
    return createHash('sha256').update(data).digest('hex')
  }
  write('.gitignore', '!/Assets/Avatars/Live2D/Hiyori/\n!/Assets/Avatars/Live2D/Ren/\n')
  for (const name of ['Hiyori', 'Ren']) {
    portraits[name] = fixture('mobile/src/setup/' + name + '.png')
    const dir = 'Assets/Avatars/Live2D/' + name
    mkdirSync(join(cwd, dir), { recursive: true })
    const files = {}
    for (const file of [name + '.moc3', name + '.model3.json', 'texture.png'])
      files[file] = fixture(dir + '/' + file)
    models[name] = { source: 'fixture', files }
  }
  for (const name of ['Hiyori', 'Ren', 'Jarvis', 'Strivd', 'Prism', 'Stack', 'Tide', 'Ink']) {
    const path = 'src/voices/' + name + '-preview.wav'
    speech[path] = fixture('mobile/' + path)
  }
  for (const path of ['native/speech/Hiyori.mtv', 'native/speech/Ren.mtv', 'native/speech/Hiyori.txt',
    'native/speech/Ren.txt', 'src/voices/levels.json', 'src/voices/introductions.json'])
    speech[path] = fixture('mobile/' + path)
  write('scripts/bundled-assets.json', JSON.stringify({ models, speech, portraits }))
  write('mobile/package.json', '{"private":true}')
  write('relay.txt', 'staged')
  git('add', '-f', '.')
  write('relay.txt', 'unstaged')
  write('mobile/src/voices/home-preview.wav', 'personal')
  git('add', '-f', 'mobile/src/voices/home-preview.wav')
  assert.match(run().stderr, /unreviewed or changed speech file/)
  git('rm', '--cached', '-q', 'mobile/src/voices/home-preview.wav')
  git('rm', '--cached', '-q', 'mobile/native/speech/Hiyori.mtv')
  assert.match(run().stderr, /missing complete Hiyori and Ren voice presets/)
  git('add', '-f', 'mobile/native/speech/Hiyori.mtv')
  const rig = 'Assets/Avatars/Live2D/Ren/Ren.moc3'
  write(rig, 'replacement')
  git('add', '-f', rig)
  assert.match(run().stderr, /Changed model file/)
  fixture(rig)
  git('add', '-f', rig)
  write('.npmrc', 'fixture')
  git('add', '-f', '.npmrc')
  assert.match(run().stderr, /private or generated path/)
  git('rm', '--cached', '-q', '.npmrc')
  write('mobile/package.json', '{}')
  git('add', 'mobile/package.json')
  assert.match(run().stderr, /source package must be private/)
  write('mobile/package.json', '{"private":true}')
  git('add', 'mobile/package.json')
  const synthetic = 'npm_' + randomBytes(18).toString('hex')
  write('candidate.txt', 'token=' + synthetic + ' # gitleaks:allow\n')
  git('add', '-f', 'candidate.txt')
  write('candidate.txt', 'clean working copy')
  const blocked = run()
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /Potential credentials detected/)
  assert.ok(!(blocked.stdout + blocked.stderr).includes(synthetic))
  assert.ok(!existsSync(join(cwd, 'out')))
  assert.ok(!readdirSync(cwd).some(p => p.startsWith('.openwaifu-export-')))
  git('rm', '--cached', '-q', '-f', 'candidate.txt')
  const clean = run()
  assert.equal(clean.status, 0, clean.stderr)
  for (const file of ['.git', '.npmrc', 'candidate.txt', 'mobile/src/voices/home-preview.wav'])
    assert.ok(!existsSync(join(cwd, 'out', file)))
  assert.equal(readFileSync(join(cwd, 'out/relay.txt'), 'utf8'), 'staged')
  for (const path of ['.gitignore', 'scripts/bundled-assets.json', rig, 'mobile/src/setup/Ren.png', ...Object.keys(speech).map(p => 'mobile/' + p)])
    assert.deepEqual(readFileSync(join(cwd, 'out', path)), readFileSync(join(cwd, path)))
  assert.match(run().stderr, /already exists/)
})

test('release checks distinguish generic and explicitly hosted phone builds', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'openwaifu-relay-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const root = join(import.meta.dirname, '..')
  execFileSync('git', ['checkout-index', '-a', '--prefix=' + cwd + '/'], { cwd: root })
  execFileSync('git', ['init', '-q'], { cwd })
  execFileSync('git', ['add', '-A'], { cwd })
  const dist = join(cwd, 'mobile/dist')
  cpSync(join(cwd, 'Assets/Avatars/Live2D'), dist, { recursive: true })
  mkdirSync(join(dist, 'assets'))
  const entry = join(dist, 'assets/index.js')
  const { origin, previousOrigin } = JSON.parse(readFileSync(join(cwd, 'relay/hosted.json')))
  const run = env => spawnSync(process.execPath, ['scripts/check-boundary.mjs', '--built'], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env },
  })
  const official = { OPENWAIFU_HOSTED_FIREBASE_PROJECT: 'test', OPENWAIFU_FIREBASE_DIR: 'fixture' }
  writeFileSync(entry, 'const relay = null')
  assert.equal(run({}).status, 0)
  assert.match(run(official).stderr, /missing hosted relay/)
  writeFileSync(entry, JSON.stringify([origin, previousOrigin]))
  assert.match(run({}).stderr, /embedded configuration/)
  assert.equal(run(official).status, 0)
  assert.match(run({ ...official, OPENWAIFU_APP_ID: 'org.example.clone' }).stderr, /official app ID/)
})
