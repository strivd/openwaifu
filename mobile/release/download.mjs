// Only this step receives a short-lived read token. curl drops Authorization
// on cross-origin redirects. Native sync validates every file against SHA-256.
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { modelFiles, snapshot } from '../native/speech.mjs'

const token = process.env.HF_TOKEN
delete process.env.HF_TOKEN
if (!token || /\s/.test(token)) throw Error('Set HF_TOKEN to a read token for NeuTTS Mini 1.')
const folder = process.env.OPENWAIFU_NEUTTS_DIR
mkdirSync(join(folder, 'japanese'), { recursive: true, mode: 0o700 })
for (const file of Object.keys(modelFiles)) {
  const url = 'https://huggingface.co/neuphonic/neutts-mini-1/resolve/' + snapshot + '/' + file
  const { status } = spawnSync('curl', ['-q', '--fail', '--silent', '--location', '--proto', '=https',
    '--retry', '3', '--max-time', '600', '--header', '@-', '--output', join(folder, file), url],
  { input: 'Authorization: Bearer ' + token + '\n' })
  if (status !== 0) throw Error('Could not download ' + file + '. Check HF_TOKEN and gated model access.')
}
