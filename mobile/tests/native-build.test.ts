import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import hosted from '../../relay/hosted.json'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error The native project generator is plain ESM.
import { hostedOrigin, checkProject } from '../native/push-build.mjs'
// @ts-expect-error The native project generator is plain ESM.
import { addExtension, withoutExtension } from '../native/notification-extension.mjs'
// @ts-expect-error The native project generator is plain ESM.
import { portraitManifest, portraitPlist } from '../native/orientation.mjs'
// @ts-expect-error The native project generator is plain ESM.
import { voicePreset } from '../native/speech.mjs'

// @ts-expect-error The native project generator is plain ESM.
import { launchTheme, launchMark } from '../native/launch.mjs'

const mobile = resolve(import.meta.dirname, '..')

describe('Community native configuration', () => {
  beforeEach(() => {
    vi.resetModules()
    for (const name of ['OPENWAIFU_APP_ID', 'OPENWAIFU_FIREBASE_DIR', 'OPENWAIFU_APNS', 'OPENWAIFU_HIYORI_VOICE_DIR'])
      vi.stubEnv(name, undefined)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('uses the OpenWaifu app ID and an explicit plugin list without push by default', async () => {
    const { default: config } = await import('../capacitor.config')
    expect(config.appId).toBe('com.strivd.openwaifu')
    expect(config.appName).toBe('OpenWaifu')
    for (const platform of [config.android, config.ios])
      expect(platform.includePlugins).toEqual(['@capacitor/app', '@capacitor/keyboard'])
    expect(config.plugins).not.toHaveProperty('FirebaseMessaging')
  })

  it('selects the hosted origin only for the matching release build and respects explicit overrides', () => {
    const env = { OPENWAIFU_FIREBASE_DIR: './client', OPENWAIFU_HOSTED_FIREBASE_PROJECT: 'example-project' }
    expect(hostedOrigin({})).toBeUndefined()
    expect(hostedOrigin({ OPENWAIFU_FIREBASE_DIR: './client' })).toBeUndefined()
    expect(hostedOrigin(env)).toBe('https://push.openwaifu.app')
    for (const origin of [hosted.origin, hosted.previousOrigin]) {
      expect(hostedOrigin({}, origin)).toBe(hosted.origin)
      expect(hostedOrigin({}, origin + '/')).toBe(hosted.origin)
      expect(hostedOrigin(env, origin + '/v1')).toBeUndefined()
      expect(hostedOrigin(env, origin + '.example.org')).toBeUndefined()
      expect(() => hostedOrigin({ ...env, OPENWAIFU_APP_ID: 'org.example.app' }, origin)).toThrow('official app ID')
    }
    for (const override of ['https://relay.test', '', 'invalid']) expect(hostedOrigin(env, override)).toBeUndefined()
    expect(() => hostedOrigin({ ...env, OPENWAIFU_APP_ID: 'org.example.app' })).toThrow('official app ID')
    expect(() => hostedOrigin({ ...env, OPENWAIFU_FIREBASE_DIR: undefined })).toThrow('OPENWAIFU_FIREBASE_DIR')
    vi.stubEnv('OPENWAIFU_HOSTED_FIREBASE_PROJECT', 'example-project')
    expect(() => checkProject('unrelated')).toThrow('hosted sender')
    expect(() => checkProject('example-project')).not.toThrow()
  })

  it('allows a custom ID and requires explicit APNs selection for iOS notifications', async () => {
    vi.stubEnv('OPENWAIFU_APP_ID', 'org.example.companion')
    vi.stubEnv('OPENWAIFU_FIREBASE_DIR', './client')
    const { default: config } = await import('../capacitor.config')
    expect(config.appId).toBe('org.example.companion')
    expect(config.android.includePlugins).toContain('@capacitor-firebase/messaging')
    expect(config.ios.includePlugins).not.toContain('@capacitor-firebase/messaging')
    vi.stubEnv('OPENWAIFU_APNS', 'development')
    vi.resetModules()
    const ios = (await import('../capacitor.config')).default
    expect(ios.ios.includePlugins).toContain('@capacitor-firebase/messaging')
    expect(ios.plugins.FirebaseMessaging?.presentationOptions).toEqual(['alert', 'sound'])
  })

  it.each(['openwaifu', 'org.example/escape', 'bad-id', 'org.1app'])('rejects app ID %s', async id => {
    vi.stubEnv('OPENWAIFU_APP_ID', id)
    await expect(import('../capacitor.config')).rejects.toThrow('OPENWAIFU_APP_ID')
  })

  it('limits the native bridge to requests, paired hosts, push and Fish key storage without key export', () => {
    const allowed = ['deleteNotificationHistory', 'fishKeyStatus', 'listNotificationHistories', 'pushEnabled', 'readHost',
      'readNotificationHistory', 'readPush', 'request', 'saveFishKey', 'saveHost', 'saveNotificationHistory', 'savePortraits', 'savePush']
    const java = readFileSync(join(mobile, 'native/OpenWaifuPlugin.java'), 'utf8')
    const swift = readFileSync(join(mobile, 'native/OpenWaifuPlugin.swift'), 'utf8')
    expect([...java.matchAll(/@PluginMethod\s+public void (\w+)/g)].map(match => match[1]).sort()).toEqual(allowed)
    expect([...swift.matchAll(/@objc func (\w+)/g)].map(match => match[1]).sort()).toEqual(allowed)
  })

  it('keeps both native request limits aligned with the Iroh photo frame', () => {
    const java = readFileSync(join(mobile, 'native/OpenWaifuPlugin.java'), 'utf8')
    const swift = readFileSync(join(mobile, 'native/OpenWaifuPlugin.swift'), 'utf8')
    const rust = readFileSync(join(mobile, '../plugin/transport/src/protocol.rs'), 'utf8')
    expect(java).toContain('payload.length() > 6 * 1024 * 1024')
    expect(swift).toContain('request.utf8.count <= 6 * 1024 * 1024')
    expect(rust).toContain('REQUEST_LIMIT: usize = 6 * 1024 * 1024')
  })

  it('uses the same iOS sender portrait for local replies and remote pushes', () => {
    for (const target of ['OpenWaifuPlugin', 'NotificationService']) {
      const swift = readFileSync(join(mobile, 'native', target + '.swift'), 'utf8')
      expect(swift).toContain('ReplyPortrait.apply(to: alert')
      expect(swift).not.toContain('UNNotificationAttachment(')
    }
    const portrait = readFileSync(join(mobile, 'native/ReplyPortrait.swift'), 'utf8')
    expect(portrait).toContain('interaction.direction = .incoming')
    expect(portrait).toContain('alert.updating(from: intent)')
  })

  it('embeds one notification extension and can remove it without changing the original project', () => {
    const app = [
      'objects = {', 'children = (', '  product /* App.app */,', 'targets = (', 'dependencies = (',
      '  resources /* Resources */,', 'PRODUCT_BUNDLE_IDENTIFIER = org.example.app;',
      'CURRENT_PROJECT_VERSION = 7;', 'MARKETING_VERSION = 1.2;', 'DEVELOPMENT_TEAM = EXAMPLE;',
    ].join('\n')
    const push = addExtension(app, 'org.example.app')
    expect(push).toContain('PRODUCT_BUNDLE_IDENTIFIER = org.example.app.ReplyNotification;')
    expect(push).toContain('Embed App Extensions')
    expect(push.match(/CURRENT_PROJECT_VERSION = 7;/g)).toHaveLength(3)
    expect(withoutExtension(push)).toBe(app)
    expect(addExtension(withoutExtension(push), 'org.example.app')).toBe(push)
  })

  it('limits rotation only on the Android main activity across repeated syncs', () => {
    const other = '<activity android:name="example.Extra" android:screenOrientation="sensor" />'
    const template = '<application>' + other +
      '<activity android:name=".MainActivity" android:screenOrientation="landscape" /></application>'
    const xml = portraitManifest(template)
    expect(xml).toContain(other)
    expect(xml).toContain('<activity android:screenOrientation="portrait" android:name=".MainActivity"')
    expect(xml).toContain('PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY')
    expect(portraitManifest(xml)).toBe(xml)
  })

  it.skipIf(process.platform !== 'darwin')('keeps the iPhone and iPad orientation policies in sync', () => {
    const root = mkdtempSync(join(tmpdir(), 'portrait-'))
    try {
      const file = join(root, 'Info.plist')
      execFileSync('plutil', ['-create', 'xml1', file])
      portraitPlist(file)
      portraitPlist(file)
      const result = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
      expect(result).toEqual({
        UISupportedInterfaceOrientations: ['UIInterfaceOrientationPortrait'],
        'UISupportedInterfaceOrientations~ipad': ['UIInterfaceOrientationPortrait'],
        UIRequiresFullScreen: true,
      })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform !== 'darwin')('keeps iOS dictation across utterances and tasks until release', () => {
    const source = readFileSync(join(mobile, 'native/DictationSession.swift'), 'utf8')
    const checks = readFileSync(join(mobile, 'tests/dictation.swift'), 'utf8')
    execFileSync('xcrun', ['swift', '-'], { input: source + '\n' + checks, timeout: 20000 })
  }, 25000)

  it.skipIf(process.platform !== 'darwin')('checks speech boundaries and rejects broken native audio', () => {
    const source = readFileSync(join(mobile, 'native/SpeechAudio.swift'), 'utf8')
    const checks = readFileSync(join(mobile, 'tests/speech-audio.swift'), 'utf8')
    execFileSync('xcrun', ['swift', '-'], { input: source + '\n' + checks, timeout: 20000 })
  }, 25000)

  it.skipIf(process.platform !== 'darwin')('decodes split and buffered Fish PCM and rejects invalid responses', () => {
    const source = readFileSync(join(mobile, 'native/FishAudio.swift'), 'utf8')
    const checks = readFileSync(join(mobile, 'tests/fish-audio.swift'), 'utf8')
    execFileSync('xcrun', ['swift', '-'], { input: source + '\n' + checks, timeout: 20000 })
  }, 25000)

  it('loads exactly the two selected NeuTTS voices and matching transcripts', async () => {
    const folder = join(mobile, 'native/speech')
    const presets = readdirSync(folder).filter(file => file.endsWith('.mtv')).sort()
    expect(presets).toEqual(['Hiyori.mtv', 'Ren.mtv'])
    const source = readFileSync(join(mobile, 'native/LocalSpeech.swift'), 'utf8')
    const voices = [...source.matchAll(/case \w+ = "(\w+)"/g)].map(match => match[1])
    expect(voices.map(name => name + '.mtv').sort()).toEqual(presets)
    const [hiyori, ren] = await Promise.all(voices.map(name => voicePreset(name, folder)))
    expect(hiyori.data.equals(ren.data)).toBe(false)
    expect(hiyori.transcript).toContain('coffee shop by the river')
    expect(ren.transcript).toEqual(hiyori.transcript)
  })

  it('rejects incomplete overrides and malformed voice headers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voice-'))
    try {
      const path = join(dir, 'Hiyori.mtv')
      const other = readFileSync(join(mobile, 'native/speech/Ren.mtv'))
      writeFileSync(path, other)
      await expect(voicePreset('Hiyori', dir)).rejects.toThrow('ENOENT')
      writeFileSync(join(dir, 'Hiyori.txt'), '  ')
      await expect(voicePreset('Hiyori', dir)).rejects.toThrow('Invalid Hiyori transcript')
      writeFileSync(join(dir, 'Hiyori.txt'), 'A different voice.')
      expect((await voicePreset('Hiyori', dir)).data.equals(other)).toBe(true)
      writeFileSync(path, other.subarray(0, -4))
      await expect(voicePreset('Hiyori', dir)).rejects.toThrow('Invalid Hiyori.mtv')
      other.writeUInt32LE(0, 8)
      writeFileSync(path, other)
      await expect(voicePreset('Hiyori', dir)).rejects.toThrow('Invalid Hiyori.mtv')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('Launch artwork', () => {
  it('replaces the default Android launch tile on add and remains stable on sync', () => {
    const original = '<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen"><item name="android:background">@drawable/splash</item></style>'
    const theme = launchTheme(original + '<style name="Other"/>')
    expect(launchTheme(theme)).toBe(theme)
    expect(theme).toContain('@drawable/launch_mark')
    expect(theme).not.toContain('@drawable/splash')
    expect(theme).toContain('<style name="Other"/>')
    const mark = readFileSync(join(mobile, 'mark.svg'), 'utf8')
    const background = readFileSync(join(mobile, 'launch-background.svg'), 'utf8')
    const vector = launchMark(background + mark)
    expect(vector.match(/android:pathData=/g)).toHaveLength(2)
    expect(mark).not.toContain('byline')
    expect(vector).toContain('android:pathData="M32 83')
    expect(vector).not.toContain('ic_launcher')
  })
})

describe('App asset staging', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'community-assets-'))
    for (const file of ['prepare.mjs', 'mark.svg', 'launch-background.svg'])
      copyFileSync(join(mobile, file), join(root, file))
    for (const name of ['Hiyori', 'Ren', 'Other']) {
      const folder = join(root, 'models', name)
      mkdirSync(join(folder, 'motions'), { recursive: true })
      writeFileSync(join(folder, name + '.model3.json'), JSON.stringify({
        FileReferences: { Moc: 'model.moc3', Textures: ['atlas.png'], Motions: { Idle: [{ File: 'motions/idle.motion3.json' }] } },
      }))
      for (const file of ['model.moc3', 'atlas.png', 'motions/idle.motion3.json', 'unused.png', 'draft.cmo3'])
        writeFileSync(join(folder, file), name)
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const prepare = (assets = './models') => execFileSync(process.execPath, [join(root, 'prepare.mjs')], {
    env: { ...process.env, OPENWAIFU_LIVE2D_DIR: assets }, stdio: 'pipe',
  })

  it('replaces the generated public tree and only ships referenced files from the allowed models', () => {
    prepare()
    const output = join(root, 'public')
    writeFileSync(join(output, 'retired.wav'), 'stale')
    writeFileSync(join(output, 'Ren', 'old.png'), 'stale')
    prepare()
    expect(readdirSync(output).sort()).toEqual(['Hiyori', 'Ren', 'launch.svg'])
    const splash = readFileSync(join(output, 'launch.svg'), 'utf8')
    expect(splash).toContain('OpenWaifu by Strivd')
    expect(splash).toContain('id="byline"')
    expect(splash).toContain('fill="url(#sky)"')
    expect(splash).toContain('clip-path="url(#w)"')
    expect(splash).not.toContain('fill="url(#twilight)"')
    for (const name of ['Hiyori', 'Ren']) {
      expect(readdirSync(join(output, name)).sort()).toEqual([name + '.model3.json', 'atlas.png', 'model.moc3', 'motions'])
      expect(readFileSync(join(output, name, 'motions/idle.motion3.json'), 'utf8')).toBe(name)
    }
  })

  it('rejects a model that references files from another directory', () => {
    writeFileSync(join(root, 'models/Ren/Ren.model3.json'), JSON.stringify({
      FileReferences: { Moc: 'model.moc3', Textures: ['../Other/atlas.png'] },
    }))
    expect(prepare).toThrow('Invalid Live2D file reference')
  })

  it('protects the input when pointed at the generated output by mistake', () => {
    prepare()
    expect(() => prepare('./public')).toThrow('outside the generated public directory')
    expect(readFileSync(join(root, 'public/Hiyori/model.moc3'), 'utf8')).toBe('Hiyori')
  })
})
