import sharp from 'sharp'
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import config from './capacitor.config.ts'
import { installBridge } from './native/bridge.mjs'
import { withoutExtension } from './native/notification-extension.mjs'
import { installAndroidSpeech, installSpeech } from './native/speech.mjs'
import { launchTheme, launchMark } from './native/launch.mjs'
import { portraitManifest, portraitPlist } from './native/orientation.mjs'

process.chdir(import.meta.dirname)
const platform = process.argv[2]
if (!['ios', 'android'].includes(platform)) throw Error('Specify ios or android')
const sync = existsSync(platform)
if (sync) {
  // Capacitor sync reuses native sources and signing settings, including the
  // original application ID. Never mix an unrelated project into this build.
  const project = platform === 'ios' ? 'ios/App/App.xcodeproj/project.pbxproj' : 'android/app/build.gradle'
  const source = existsSync(project) ? await readFile(project, 'utf8') : ''
  const ids = platform === 'ios' ? withoutExtension(source).matchAll(/PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g)
    : source.matchAll(/applicationId "([^"]+)"/g)
  const existing = new Set(Array.from(ids, match => match[1]))
  if (existing.size !== 1 || !existing.has(config.appId))
    throw Error(`Move the existing ${platform}/ project aside and rerun to generate a fresh ${config.appId} project.`)
}
execFileSync('cap', [sync ? 'sync' : 'add', platform], { stdio: 'inherit' })

if (platform === 'ios') {
  await installSpeech()
  // SceneDelegate belongs to the generated target. Replace just our section on sync.
  const scene = 'ios/App/App/SceneDelegate.swift'
  const marker = '// Generated Pocket voice bridge'
  const source = (await readFile(scene, 'utf8')).split(marker)[0].trimEnd()
    .replace('rootViewController = CAPBridgeViewController()', 'rootViewController = PocketController()')
  if (!source.includes('rootViewController = PocketController()')) throw Error('Unexpected Capacitor scene')
  await writeFile(scene, [source, marker, await readFile('native/FishAudio.swift', 'utf8'),
    await readFile('native/PocketVoice.swift', 'utf8'),
    await readFile('native/SpeechAudio.swift', 'utf8'), await readFile('native/LocalSpeech.swift', 'utf8'),
    await readFile('native/PocketMotion.swift', 'utf8'), await readFile('native/PocketHaptics.swift', 'utf8'),
    await readFile('native/DictationSession.swift', 'utf8'), await readFile('native/Dictation.swift', 'utf8'),
    await readFile('native/LaunchScreen.swift', 'utf8'), await readFile('native/ReplyPortrait.swift', 'utf8'),
    await readFile('native/OpenWaifuPlugin.swift', 'utf8')].join('\n'))
  const plist = 'ios/App/App/Info.plist'
  portraitPlist(plist)
  const settings = {
    NSCameraUsageDescription: 'Scan your OpenClaw pairing code and take photos for messages.',
    NSMotionUsageDescription: 'Use phone tilt to gently move your companion on screen.',
    NSMicrophoneUsageDescription: 'Listen while you hold the screen or camera button to dictate a message.',
    NSSpeechRecognitionUsageDescription: 'Transcribe your spoken questions for your companion.',
    UIUserInterfaceStyle: 'Dark',
    UIStatusBarStyle: 'UIStatusBarStyleLightContent',
  }
  for (const [key, value] of Object.entries(settings))
    execFileSync('plutil', ['-replace', key, '-string', value, plist])
} else {
  await installAndroidSpeech()
  const main = 'android/app/src/main'
  // Android WebViews without native safe-area support pad the entire window.
  // Match those bars to the stage so light status icons remain legible.
  const styles = main + '/res/values/styles.xml'
  const theme = launchTheme(await readFile(styles, 'utf8'))
  await writeFile(styles, theme.replace('<item name="android:background">@null</item>',
    '<item name="android:windowBackground">#090a10</item>'))
  const manifest = main + '/AndroidManifest.xml'
  let xml = portraitManifest(await readFile(manifest, 'utf8'))
  for (const permission of ['CAMERA', 'RECORD_AUDIO', 'VIBRATE']) {
    const entry = '<uses-permission android:name="android.permission.' + permission + '" />'
    if (!xml.includes(entry)) xml = xml.replace('</manifest>', '    ' + entry + '\n</manifest>')
  }
  if (!xml.includes('android.hardware.camera.any'))
    xml = xml.replace('</manifest>', '    <uses-feature android:name="android.hardware.camera.any" android:required="false" />\n</manifest>')
  // Android 11+ requires visibility of the system recognition service.
  if (!xml.includes('android.speech.RecognitionService'))
    xml = xml.replace('</manifest>', '    <queries><intent><action android:name="android.speech.RecognitionService" /></intent></queries>\n</manifest>')
  // Remove the old generated system TTS query when upgrading a native project.
  xml = xml.replace('    <queries><intent><action android:name="android.intent.action.TTS_SERVICE" /></intent></queries>\n', '')
  await writeFile(manifest, xml)
}

// Generate native artwork at build time instead of committing generated projects.
const artwork = await readFile('mark.svg', 'utf8')
const icon = size => sharp(Buffer.from(artwork)).resize(size).removeAlpha().png()
// Inset the W for adaptive launcher masks, keeping the gradient full bleed.
const adaptive = size => sharp(Buffer.from(artwork
  .replace('<g transform=', '<g transform="translate(202 202) scale(.605)"><g transform=')
  .replace('</svg>', '</g></svg>'))).resize(size).removeAlpha().png()
// Both native views crop the square artwork to fill the window without stretching.
const splash = size => sharp('public/launch.svg', { density: 72 * size / 1024 }).removeAlpha().png()
if (platform === 'ios') {
  const assets = 'ios/App/App/Assets.xcassets'
  await icon(1024).toFile(assets + '/AppIcon.appiconset/AppIcon-512@2x.png')
  for (const [suffix, size] of [['-2', 768], ['-1', 1536], ['', 2304]])
    await splash(size).toFile(assets + '/Splash.imageset/splash-2732x2732' + suffix + '.png')
} else {
  const res = 'android/app/src/main/res/'
  await writeFile(res + 'drawable/launch_mark.xml', launchMark(await readFile('public/launch.svg', 'utf8')))
  await mkdir(res + 'drawable-nodpi', { recursive: true })
  await splash(2048).toFile(res + 'drawable-nodpi/launch_art.png')
  for (const dir of await readdir(res)) {
    // Retire Capacitor's density-specific copies of the old launch tile on sync.
    if (dir.startsWith('drawable')) await rm(res + dir + '/splash.png', { force: true })
    if (!dir.startsWith('mipmap-') || dir.includes('anydpi')) continue
    for (const file of await readdir(res + dir)) {
      if (!file.endsWith('.png')) continue
      const path = res + dir + '/' + file
      const { width } = await sharp(path).metadata()
      const render = file === 'ic_launcher_foreground.png' ? adaptive : icon
      await render(width).toFile(path)
    }
  }
}

await installBridge(platform, config.appId)
