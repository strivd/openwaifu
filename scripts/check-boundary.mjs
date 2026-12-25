// Run from a clean checkout or a staged candidate. Inspect all tracked files,
// including binary paths. This is a packaging guard, not a credential scanner.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const files = git('ls-files', '-z').split('\0').filter(Boolean)
const errors = []
const allowedRoots = new Set(['Assets', 'mobile', 'packages', 'plugin', 'relay', 'scripts', '.github'])
const confidential = /(^|\/)(private|artifacts|studio|node_modules|target|\.cache|\.git|\.env(?!\.example$)|\.dev\.vars|\.wrangler)(\/|$)|\.(p8|p12|pem|key|mobileprovision|ipa|apk|keystore|jks|tgz|zip)$|google-services\.json$|GoogleService-Info\.plist$|(^|\/)wrangler\.(jsonc?|toml)$|codemagic\.yaml/i
const hidden = /(^|\/)(ProviderLogin\.|LoginService\.|PhoneBrowser\.|AccountChoice\.|VoiceKey\.|browser\/|accounts\.ts|fish\.ts|OfficeGirl|RenFoster|Haru\.)/i
const sensitive = /(?:OPENSSH|EC|RSA|DSA)? ?PRIVATE KEY-----|github_pat_[a-zA-Z0-9_]{40}|gh[pousr]_[a-zA-Z0-9]{35}|AIza[\w-]{35}|\/Users\/mini\/|api\.fish\.audio|auth\.openai\.com|auth\.x\.ai|mcp\.exa\.ai/
const previousRelay = /openwaifu-relay\.openwaifu\.workers\.dev/
const source = /\.(m?js|ts|vue|html|css|jsonc?|toml|rs|java|swift|yml|md|xml|txt|sh)$/
const models = new Set(['Hiyori','Ren'])
function check(file, output = false) {
  const full = join(root, file)
  if (lstatSync(full).isSymbolicLink()) errors.push('unexpected link ' + file)
  if (confidential.test(file) || hidden.test(file)) errors.push('unexpected path ' + file)
  const model = file.match(/^(?:Assets\/Avatars\/Live2D|mobile\/(?:public|dist))\/([^/]+)\//)?.[1]
  if (model && !models.has(model) && file.startsWith('Assets/')) errors.push('unexpected model ' + model)
  if (file.endsWith('.model3.json') && !models.has(model)) errors.push('unexpected model manifest ' + file)
  if (file.endsWith('.f32') || (file.endsWith('.mtv') && !/^mobile\/native\/speech\/(Hiyori|Ren)\.mtv$/.test(file))) errors.push('unexpected voice ' + file)
  if (source.test(file) && file !== 'scripts/check-boundary.mjs') {
    const text = readFileSync(full, 'utf8')
    // Allow only the opt-in public endpoints in their respective clients.
    let inspected = text
    if (file === 'plugin/launcher/configure.mjs') inspected = text.replaceAll('https://mcp.exa.ai/mcp', '')
    if (file === 'mobile/native/FishAudio.swift' || file === 'mobile/native/FishAudio.java')
      inspected = text.replace('"https://api.fish.audio/v1/tts"', '""')
    if (sensitive.test(inspected) || (file !== 'relay/hosted.json' && previousRelay.test(text)) ||
        (output && text.includes('push.openwaifu.app'))) errors.push('check embedded configuration in ' + file)
    if (output && /Sign in with (ChatGPT|Grok)|PhoneBrowser|Office Girl|Ren Foster/.test(text))
      errors.push('unexpected module in ' + file)
  }
}
for (const file of files) {
  if (file.includes('/') && !allowedRoots.has(file.split('/')[0])) errors.push('unexpected directory ' + file)
  check(file)
}
for (const name of models) {
  const fn = 'Assets/Avatars/Live2D/' + name + '/' + name + '.model3.json'
  if (!files.includes(fn)) errors.push('missing ' + fn)
}
if (process.argv.includes('--built')) {
  const dist = join(root, 'mobile/dist')
  for (const file of readdirSync(dist, {recursive: true})) {
    const absolute = join(dist, file)
    if (lstatSync(absolute).isFile()) check(relative(root, absolute), true)
  }
  for (const name of models) {
    if (!existsSync(join(dist,name,name+'.model3.json'))) errors.push('missing built model ' + name)
  }
}
if (errors.length) {
  console.error([...new Set(errors)].join('\n'))
  process.exitCode = 1
} else console.log('Community boundary checked across ' + files.length + ' tracked files.')
