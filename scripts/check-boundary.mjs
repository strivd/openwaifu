// Run from a clean checkout or a staged candidate. Inspect all tracked files,
// including binary paths. This is a packaging guard, not a credential scanner.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPath, homePath } from './source-policy.mjs'

const exported = process.argv[2] === '--export'
const root = exported ? process.argv[3] : fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const files = exported
  ? readdirSync(root, { recursive: true }).filter(f => !lstatSync(join(root, f)).isDirectory()).map(f => f.split(sep).join('/'))
  : git('ls-files', '-z').split('\0').filter(Boolean)
const errors = []
const hidden = /(^|\/)(ProviderLogin\.|LoginService\.|PhoneBrowser\.|AccountChoice\.|VoiceKey\.|browser\/|accounts\.ts|fish\.ts|OfficeGirl|RenFoster|Haru\.)/i
const sensitive = /(?:OPENSSH|EC|RSA|DSA)? ?PRIVATE KEY-----|github_pat_[a-zA-Z0-9_]{40}|gh[pousr]_[a-zA-Z0-9]{35}|AIza[\w-]{35}|api\.fish\.audio|auth\.openai\.com|auth\.x\.ai|mcp\.exa\.ai/
// Default contributor builds must stay unconfigured. With an explicit official
// build, check the same project, app ID and relay selection as Vite.
let expectedRelay, migrationAlias
let foundRelay = false
if (process.argv.includes('--built') && process.env.OPENWAIFU_HOSTED_FIREBASE_PROJECT) {
  const { hostedOrigin } = await import('../mobile/native/push-build.mjs')
  expectedRelay = hostedOrigin(process.env, process.env.VITE_OPENWAIFU_PUSH_RELAY)
  if (!expectedRelay) throw Error('Hosted verification requires the hosted relay. Check VITE_OPENWAIFU_PUSH_RELAY.')
  migrationAlias = JSON.parse(readFileSync(join(root, 'relay/hosted.json'))).previousOrigin
}
const previousRelay = /openwaifu-relay\.openwaifu\.workers\.dev/
const source = /\.(m?js|ts|vue|html|css|jsonc?|toml|rs|java|swift|yml|md|xml|txt|sh)$/
const { models, speech, portraits } = JSON.parse(readFileSync(join(root, 'scripts/bundled-assets.json')))
const modelSource = 'Assets/Avatars/Live2D/'
const inputs = new Map()
const speechFiles = new Map()
const staged = new Map()
const runtime = /\.(moc3|model3\.json|motion3\.json|exp3\.json|physics3\.json|pose3\.json|userdata3\.json|cdi3\.json)$/i
const webMedia = /^website\/(?:public\/assets\/[\w-]+\.(?:avif|webp)|screens\/(?:hiyori|ren|chat)\.(?:webp|mp4)|public\/fonts\/[\w-]+\.woff2)$/
const speechAsset = /^mobile\/(?:src\/voices\/(?:[\w-]+-preview\.wav|levels\.json|introductions\.json)|native\/speech\/(?:Hiyori|Ren)\.(?:mtv|txt))$/

function checkBundle() {
  for (const name of ['Hiyori', 'Ren']) {
    const path = 'mobile/src/setup/' + name + '.png'
    if (!files.includes(path) || !lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() ||
        createHash('sha256').update(readFileSync(join(root, path))).digest('hex') !== portraits?.[name])
      errors.push('missing or changed character portrait ' + path)
    for (const ext of ['moc3', 'model3.json']) {
      if (!inputs.has(name + '/' + name + '.' + ext)) errors.push('missing bundled model ' + name)
    }
    if (!speechFiles.has('src/voices/' + name + '-preview.wav')) errors.push('missing voice preview ' + name)
  }
  const presets = ['Hiyori', 'Ren'].flatMap(name => [name + '.mtv', name + '.txt'])
  if (presets.some(file => !speechFiles.has('native/speech/' + file)))
    errors.push('missing complete Hiyori and Ren voice presets')
  if ([...speechFiles.keys()].filter(file => file.endsWith('-preview.wav')).length < 8)
    errors.push('expected all eight voice previews')
  for (const [path, full] of speechFiles) {
    if (createHash('sha256').update(readFileSync(full)).digest('hex') !== speech?.[path])
      errors.push('unreviewed or changed speech file ' + path)
  }
  for (const path of Object.keys(speech ?? {}))
    if (!speechFiles.has(path)) errors.push('missing reviewed speech file ' + path)
}

function check(file, output = false) {
  const full = join(root, file)
  const stat = lstatSync(full, { throwIfNoEntry: false })
  if (!stat) return errors.push('missing tracked file ' + file)
  if (!stat.isFile()) return errors.push('unexpected link or directory ' + file)
  if (!output) {
    const model = file.startsWith(modelSource) && /\.(moc3|png|json)$/.test(file)
    if (speechAsset.test(file)) speechFiles.set(file.slice('mobile/'.length), full)
    else if (file.startsWith('mobile/src/voices/')) return errors.push('unexpected voice file ' + file)
    else if (exported && !model && !/^mobile\/src\/setup\/(?:Hiyori|Ren)\.png$/.test(file) && !webMedia.test(file) && (/\.(png|moc3|wav|f32|onnx|mtv)$/i.test(file) || readFileSync(full).includes(0)))
      return errors.push('unexpected binary in source export ' + file)
  }
  if ((file === 'package.json' || file.endsWith('/package.json')) && JSON.parse(readFileSync(full)).private !== true)
    errors.push('source package must be private ' + file)
  if (/\.(?:f32|onnx)$/i.test(file) || (file.endsWith('.mtv') && !speechAsset.test(file))) errors.push('unexpected voice file ' + file)
  if (hidden.test(file)) errors.push('unexpected path ' + file)
  if (file.startsWith(modelSource)) inputs.set(file.slice(modelSource.length), full)
  else if (output && !file.startsWith('mobile/dist/assets/') && !['mobile/dist/index.html', 'mobile/dist/launch.svg'].includes(file))
    staged.set(file.slice('mobile/dist/'.length), full)
  else if (runtime.test(file)) errors.push('unexpected model resource ' + file)
  if (source.test(file) && file !== 'scripts/check-boundary.mjs') {
    const text = readFileSync(full, 'utf8')
    // Allow only the opt-in public endpoints in their respective clients.
    let inspected = text
    if (file === 'plugin/launcher/configure.mjs') inspected = text.replaceAll('https://mcp.exa.ai/mcp', '')
    if (file === 'mobile/native/FishAudio.swift' || file === 'mobile/native/FishAudio.java')
      inspected = text.replace('"https://api.fish.audio/v1/tts"', '""')
    if (output && expectedRelay && file.endsWith('.js')) {
      foundRelay ||= text.includes(expectedRelay)
      inspected = inspected.replaceAll(expectedRelay, '').replaceAll(migrationAlias, '')
    }
    if (homePath.test(inspected) || sensitive.test(inspected) || (file !== 'relay/hosted.json' && previousRelay.test(inspected)) ||
        (output && inspected.includes('push.openwaifu.app'))) errors.push('check embedded configuration in ' + file)
    if (output && /Sign in with (ChatGPT|Grok)|PhoneBrowser|Office Girl|Ren Foster/.test(text))
      errors.push('unexpected module in ' + file)
  }
}
for (const file of files) {
  try { checkPath(file) } catch (error) { errors.push(error.message) }
  check(file)
}
// Both the repository and the Vite output must match the reviewed model bytes.
function verifyModels(paths) {
  const expected = new Map()
  for (const [name, model] of Object.entries(models)) {
    if (!model.source) errors.push('missing model provenance ' + name)
    for (const [path, hash] of Object.entries(model.files)) expected.set(name + '/' + path, hash)
  }
  for (const [path, full] of paths) {
    if (!expected.has(path)) errors.push('unreviewed model file ' + path)
    else if (createHash('sha256').update(readFileSync(full)).digest('hex') !== expected.get(path))
      errors.push('Changed model file ' + path)
    expected.delete(path)
  }
  for (const missing of expected.keys()) errors.push('missing model file ' + missing)
}
verifyModels(inputs)
checkBundle()
if (process.argv.includes('--built')) {
  const dist = join(root, 'mobile/dist')
  for (const file of readdirSync(dist, {recursive: true})) {
    const absolute = join(dist, file)
    const stat = lstatSync(absolute)
    if (stat.isFile() || stat.isSymbolicLink()) {
      const path = relative(root, absolute).split(sep).join('/')
      try { checkPath('mobile/' + file.split(sep).join('/')) } catch (error) { errors.push(error.message) }
      check(path, true)
    }
  }
  verifyModels(staged)
  if (expectedRelay && !foundRelay) errors.push('missing hosted relay in built app')
}
if (errors.length) {
  console.error([...new Set(errors)].join('\n'))
  process.exitCode = 1
} else console.log('Community boundary checked across ' + files.length + ' files.')
