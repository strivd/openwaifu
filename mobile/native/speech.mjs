import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const revision = '4041ce56190932e061ba9103e3175ddc9f29e868'
export const snapshot = '0d00c58515ae2063ef41a9781a64005a0bab6ed0'
const source = '.cache/neutts'
const runtime = source + '/runtime'
export const modelFiles = {
  'neutts-backbone-q8_0.gguf': '03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119',
  'neutts-decoder-q8_0.gguf': '3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d',
  'japanese/COPYING': 'f4eca42ebd930e2c6e57fca58319d989bebcd1510cb7714b149c50f5425135ea',
  'japanese/char.bin': '888ee94c5a8a7a26d24ab3f1b7155441351954fd51ea06b4a2f78bd742492b2f',
  'japanese/left-id.def': 'db1adac8a7f9e5854cd82ea044c85115249206c8181b9d88cf92ae2ee5e87b84',
  'japanese/matrix.bin': '62fd16b4f64c851d5dc352ef0d5740c5fc83ddc7c203b2b0b1fc5271969a14ce',
  'japanese/pos-id.def': '3460aa742053085af47cdfc889a1e0e6f557e89b406e501ba81c9ccc286de0c7',
  'japanese/rewrite.def': '7f7c8dfbfe24092e8a149a9b6e0a3a7f1c2cf37d6c3dc29d1cccc6c004da9c1c',
  'japanese/right-id.def': 'db1adac8a7f9e5854cd82ea044c85115249206c8181b9d88cf92ae2ee5e87b84',
  'japanese/sys.dic': 'ca57d9029691a70a5dfb99afc2844180256161d7130da65b1a867510e129b9a6',
  'japanese/unk.dic': 'ce97851ecda075914fa3ffe7294a1ab34ee4f6d56ba6bf9197d74143b5dffbfe',
}

export async function voicePreset(name, directory = 'native/speech') {
  const data = await readFile(join(directory, name + '.mtv'))
  if (data.length < 16 || data.toString('ascii', 0, 4) !== 'MTV1' || data.readUInt32LE(8) !== 512 ||
      !data.readUInt32LE(4) || !data.readUInt32LE(12) ||
      data.length !== 16 + 4 * (data.readUInt32LE(4) * 512 + data.readUInt32LE(12)))
    throw Error('Invalid ' + name + '.mtv voice preset')
  const transcript = (await readFile(join(directory, name + '.txt'), 'utf8')).trim()
  if (!transcript || transcript.includes('\0')) throw Error('Invalid ' + name + ' transcript')
  return { data, transcript }
}

async function installModel(assets, custom) {
  const folder = process.env.OPENWAIFU_NEUTTS_DIR || join(process.env.HF_HOME || join(homedir(), '.cache/huggingface'),
    'hub/models--neuphonic--neutts-mini-1/snapshots', snapshot)
  for (const [file, expected] of Object.entries(modelFiles)) {
    const path = join(folder, file)
    if (!existsSync(path)) throw Error('Missing ' + path + '. See mobile/README.md for NeuTTS model setup.')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('hex') !== expected) throw Error('Checksum mismatch for ' + file)
  }
  const voices = { Hiyori: await voicePreset('Hiyori', custom), Ren: await voicePreset('Ren') }
  await rm(assets, { recursive: true, force: true })
  await mkdir(assets, { recursive: true })
  for (const file of Object.keys(modelFiles)) await cp(join(folder, file), join(assets, file), { dereference: true })
  for (const [name, voice] of Object.entries(voices)) {
    await writeFile(join(assets, name + '.mtv'), voice.data)
    await writeFile(join(assets, name + '.txt'), voice.transcript)
  }
  await cp('native/speech/NOTICE.txt', join(assets, 'NOTICE.txt'))
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses'])
    await cp(join(runtime, file), join(assets, file), { recursive: true })
}

async function build(platform) {
  await mkdir('.cache', { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim()
  if (!existsSync(source)) execFileSync('git', ['clone', '--no-checkout', 'https://github.com/neuphonic/neutts.git', source])
  git('checkout', '--detach', revision)
  git('submodule', 'update', '--init', '--recursive')
  const output = runtime + '/dist/' + platform
  const marker = output + '/.openwaifu-revision'
  if (!existsSync(marker) || await readFile(marker, 'utf8') !== revision) {
    const args = platform === 'apple' ? ['--slices', 'ios-sim ios'] : []
    execFileSync('bash', [runtime + '/scripts/build_' + platform + '.sh', ...args], {
      stdio: 'inherit', env: { ...process.env, NEUTTS_TELEMETRY_URL: '', NEUTTS_TELEMETRY_DEFAULT: '0' },
    })
    await writeFile(marker, revision)
  }
  return output
}

export async function installAndroidSpeech() {
  const output = await build('android')
  const assets = 'android/app/src/main/assets/LocalSpeech'
  await installModel(assets)
  await cp(output + '/neutts-data', assets + '/neutts-data', { recursive: true })
  await rm('android/app/libs/sherpa-onnx.aar', { force: true })
  await cp(output + '/libs/arm64-v8a/libneutts.so', 'android/app/src/main/jniLibs/arm64-v8a/libneutts.so')
}

export async function installSpeech() {
  const output = await build('apple')
  await installModel('ios/App/App/LocalSpeech', process.env.OPENWAIFU_HIYORI_VOICE_DIR || undefined)
  await rm('ios/App/Speech', { recursive: true, force: true })
  const spm = 'ios/App/CapApp-SPM'
  const framework = spm + '/NeuTTS.xcframework'
  await rm(framework, { recursive: true, force: true })
  await cp(output + '/NeuTTS.xcframework', framework, { recursive: true })
  const manifest = spm + '/Package.swift'
  const pkg = (await readFile(manifest, 'utf8')).replace('.iOS(.v15)', '.iOS(.v16)')
    .replace('        .target(', '        .binaryTarget(name: "NeuTTS", path: "NeuTTS.xcframework"),\n        .target(')
    .replace('                .product(name: "Capacitor",', '                "NeuTTS",\n                .product(name: "Capacitor",')
  if (!pkg.includes('"NeuTTS",\n')) throw Error('Unexpected Capacitor package layout')
  await writeFile(manifest, pkg)
}
