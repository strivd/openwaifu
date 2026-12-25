import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { notificationExtension, withoutExtension } from './notification-extension.mjs'
import { checkProject } from './push-build.mjs'

const mobile = resolve(import.meta.dirname, '..')
const transport = resolve(mobile, process.env.OPENWAIFU_TRANSPORT_DIR || '../plugin/transport')
const target = resolve(mobile, process.env.CARGO_TARGET_DIR || join(transport, 'target'))
const run = (cmd, args, extra = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...extra })
const read = path => readFile(path, 'utf8')
const firebase = process.env.OPENWAIFU_FIREBASE_DIR

function replaceRequired(text, anchor, replacement) {
  if (!text.includes(anchor)) throw Error('Unexpected native template, missing ' + anchor)
  return text.replaceAll(anchor, replacement)
}

async function android(appId) {
  const ndk = process.env.ANDROID_NDK_HOME
  if (!ndk) throw Error('Set ANDROID_NDK_HOME to an Android NDK r28 or newer')
  const main = 'android/app/src/main'
  const libs = join(main, 'jniLibs/arm64-v8a')
  const java = join(main, 'java', ...appId.split('.'))
  await mkdir(libs, { recursive: true })
  run('cargo', ['ndk', '-t', 'arm64-v8a', '--platform', '26', 'build', '--release', '--locked', '--lib', '--target-dir', target],
    { cwd: transport })
  await copyFile(join(target, 'aarch64-linux-android/release/libopenwaifu_iroh.so'), join(libs, 'libopenwaifu_iroh.so'))
  const toolchains = join(ndk, 'toolchains/llvm/prebuilt')
  const clang = join(toolchains, readdirSync(toolchains)[0], 'bin/aarch64-linux-android26-clang')
  run(clang, ['-fPIC', '-shared', '-O2', '-Wl,-z,max-page-size=16384', '-Wl,--no-undefined',
    '-DOPENWAIFU_EXCHANGE=Java_' + appId.replaceAll('.', '_') + '_OpenWaifuPlugin_exchange',
    'native/iroh-jni.c', '-L' + libs, '-lopenwaifu_iroh', '-o', join(libs, 'libopenwaifu_bridge.so')])
  const speechPrefix = 'Java_' + appId.replaceAll('_', '_1').replaceAll('.', '_') + '_LocalSpeech_'
  run(clang, ['-fPIC', '-shared', '-O2', '-Wl,-z,max-page-size=16384', '-Wl,--no-undefined',
    ...['open', 'render', 'close'].map(name => '-DSPEECH_' + name.toUpperCase() + '=' + speechPrefix + name),
    '-I.cache/neutts/runtime/include', 'native/neutts-jni.c', '-L' + libs, '-lneutts',
    '-o', join(libs, 'libopenwaifu_speech.so')])
  await rm(join(java, 'AndroidVoice.java'), { force: true })
  for (const name of ['OpenWaifuPlugin.java', 'ChatTransfer.java', 'Dictation.java', 'LocalSpeech.java', 'PocketVoice.java', 'FishAudio.java',
    'PocketHaptics.java', 'LaunchScreen.java', 'MainActivity.java']) {
    let source = await read('native/' + name)
    if (!firebase && name === 'OpenWaifuPlugin.java')
      source = replaceRequired(source, '                ReplyService.direct(getContext(), call.getString("portrait"), call.getBoolean("pushConfirmed", false), response);\n', '')
    await writeFile(join(java, name), source.replace(/^package [\w.]+;/, 'package ' + appId + ';'))
  }
  const tests = join('android/app/src/androidTest/java', ...appId.split('.'))
  await mkdir(tests, { recursive: true })
  await writeFile(join(tests, 'LocalSpeechTest.java'),
    (await read('tests/LocalSpeechTest.java')).replace(/^package [\w.]+;/, 'package ' + appId + ';'))
  const manifest = join(main, 'AndroidManifest.xml')
  let xml = (await read(manifest)).replace('android:allowBackup="true"', 'android:allowBackup="false"')
  if (!xml.includes('android:windowSoftInputMode='))
    xml = replaceRequired(xml, '<activity', '<activity android:windowSoftInputMode="adjustResize"')
  // Remove generated push settings when switching back to the default build.
  const permission = '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n'
  const metadata = `        <meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_notification" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="openwaifu_messages" />
`
  xml = xml.replace(permission, '').replace(metadata, '')
  const transferPermission = '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n'
  const transferService = '        <service android:name=".ChatTransfer" android:exported="false" android:foregroundServiceType="shortService" />\n'
  xml = xml.replace(transferPermission, '').replace(transferService, '')
  const json = 'android/app/google-services.json'
  const icon = join(main, 'res/drawable/ic_notification.xml')
  const service = join(java, 'ReplyService.java')
  const serviceTest = join(tests, 'ReplyServiceTest.java')
  const handlers = `        <service xmlns:tools="http://schemas.android.com/tools"
            android:name="io.capawesome.capacitorjs.plugins.firebase.messaging.MessagingService" tools:node="remove" />
        <service android:name=".ReplyService" android:exported="false">
            <intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter>
        </service>
`
  xml = xml.replace(handlers, '')
  if (firebase) {
    const client = resolve(firebase, 'google-services.json')
    const services = JSON.parse(await read(client))
    checkProject(services.project_info?.project_id)
    if (!services.client?.some(entry => entry.client_info?.android_client_info?.package_name === appId))
      throw Error('google-services.json must include the configured application ID')
    await copyFile(client, json)
    xml = replaceRequired(xml, '</manifest>', permission + transferPermission + '</manifest>')
    xml = replaceRequired(xml, '    </application>', metadata + handlers + transferService + '    </application>')
    await writeFile(service, (await read('native/ReplyService.java')).replace(/^package [\w.]+;/, 'package ' + appId + ';'))
    await writeFile(serviceTest, (await read('tests/ReplyServiceTest.java')).replace(/^package [\w.]+;/, 'package ' + appId + ';'))
    await writeFile(icon, `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M12,22 L3,13 C-3,5 6,-1 12,6 C18,-1 27,5 21,13 Z" />
</vector>`)
  } else {
    await rm(json, { force: true })
    await rm(icon, { force: true })
    await rm(service, { force: true })
    await rm(serviceTest, { force: true })
  }
  await writeFile(manifest, xml)
  const gradle = 'android/app/build.gradle'
  // The Capacitor plugin's implementation dependency is private to its module.
  const dependency = '    implementation "com.google.firebase:firebase-messaging:25.0.1"\n'
  let script = (await read(gradle)).replace(dependency, '')
  if (firebase) script = replaceRequired(script, 'dependencies {\n', 'dependencies {\n' + dependency)
  script = script.replace("    implementation files('libs/sherpa-onnx.aar')\n", '')
  if (!script.includes('abiFilters')) script = replaceRequired(script,
    'minSdkVersion rootProject.ext.minSdkVersion', 'ndk { abiFilters "arm64-v8a" }\n        minSdkVersion 26')
  await writeFile(gradle, script)
}

async function ios(appId) {
  const apns = process.env.OPENWAIFU_APNS || ''
  if (process.env.OPENWAIFU_HOSTED_FIREBASE_PROJECT && !apns) throw Error('Hosted iOS builds require OPENWAIFU_APNS')
  if (apns && !['development', 'production'].includes(apns)) throw Error('Invalid OPENWAIFU_APNS')
  if (apns && !firebase) throw Error('Set OPENWAIFU_FIREBASE_DIR for APNs builds')
  const sdk = process.env.OPENWAIFU_IOS_TARGET || 'both'
  if (!['both', 'device', 'simulator'].includes(sdk)) throw Error('Invalid OPENWAIFU_IOS_TARGET')
  for (const [flavor, triple] of [['simulator', 'aarch64-apple-ios-sim'], ['device', 'aarch64-apple-ios']]) {
    if (sdk !== 'both' && sdk !== flavor) continue
    run('cargo', ['build', '--lib', '--locked', '--release', '--target', triple, '--target-dir', target], {
      cwd: transport, env: { ...process.env, IPHONEOS_DEPLOYMENT_TARGET: '15.0' },
    })
    await mkdir('ios/App/Iroh/' + flavor, { recursive: true })
    await copyFile(join(target, triple, 'release/libopenwaifu_iroh.a'), 'ios/App/Iroh/' + flavor + '/libopenwaifu_iroh.a')
  }
  const info = 'ios/App/App/Info.plist'
  run('plutil', ['-replace', 'NSLocalNetworkUsageDescription', '-string', 'Connect directly to your paired OpenClaw on the local network.', info])
  run('plutil', ['-replace', 'FirebaseMessagingAutoInitEnabled', '-bool', 'false', info])
  run('plutil', ['-replace', 'OpenWaifuPush', '-bool', String(!!apns), info])
  const pbx = 'ios/App/App.xcodeproj/project.pbxproj'
  let project = withoutExtension(await read(pbx))
    .replaceAll('IPHONEOS_DEPLOYMENT_TARGET = 15.0;', 'IPHONEOS_DEPLOYMENT_TARGET = 16.0;')
    .replace(/\t+\/\/ OpenWaifu begin[\s\S]*?\/\/ OpenWaifu end\n/g, '')
    .replace(/^.*\/\* (GoogleService-Info.plist|LocalSpeech).*\n/gm, '')
  // Keep model files in a native resource folder outside the web root.
  const resources = project.split('\n').filter(line => line.includes('/* public '))
  if (resources.length !== 4) throw Error('Unexpected iOS folder layout')
  for (const line of resources) project = project.replace(line, line + '\n' + line
    .replaceAll('public', 'LocalSpeech').replaceAll('50B271D', 'CA5721D'))
  const xml = body => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${body}</dict></plist>\n`
  const portraits = await notificationExtension(project, appId,
    !!apns && process.env.OPENWAIFU_NOTIFICATION_PORTRAITS !== '0', xml)
  project = portraits.project
  // A simulator can receive real sandbox APNs when signed for the registered team.
  const simTeam = apns === 'development' ? process.env.OPENWAIFU_SIM_TEAM_ID : undefined
  if (simTeam && !/^[A-Z0-9]{10}$/.test(simTeam)) throw Error('Invalid OPENWAIFU_SIM_TEAM_ID')
  const group = (simTeam || 'OPENWAIFU0') + '.' + appId
  const sandbox = simTeam ? `<key>com.apple.developer.team-identifier</key><string>${simTeam}</string>
<key>aps-environment</key><string>development</string>` : ''
  await writeFile('ios/App/App/Simulator.entitlements', xml(`<key>application-identifier</key><string>${group}</string>
<key>keychain-access-groups</key><array><string>${group}</string></array>${sandbox}${portraits.entitlements}`))
  const plist = 'ios/App/App/GoogleService-Info.plist'
  if (apns) {
    const client = resolve(firebase, 'GoogleService-Info.plist')
    if (execFileSync('plutil', ['-extract', 'BUNDLE_ID', 'raw', client], { encoding: 'utf8' }).trim() !== appId)
      throw Error('GoogleService-Info.plist must match the configured bundle ID')
    if (process.env.OPENWAIFU_HOSTED_FIREBASE_PROJECT)
      checkProject(execFileSync('plutil', ['-extract', 'PROJECT_ID', 'raw', client], { encoding: 'utf8' }).trim())
    await copyFile(client, plist)
    await writeFile('ios/App/App/Push.entitlements', xml(`<key>aps-environment</key><string>${apns}</string>${portraits.entitlements}`))
    // Mirror the generated Capacitor JSON resource, including the Resources build phase.
    const lines = project.split('\n').filter(line => line.includes('/* capacitor.config.json'))
    if (lines.length !== 4) throw Error('Unexpected iOS resource layout')
    for (const line of lines) project = project.replace(line, line + '\n' + line
      .replaceAll('capacitor.config.json', 'GoogleService-Info.plist').replaceAll('text.json', 'text.plist.xml')
      .replaceAll('50379B23', 'AC199B23').replaceAll('50379B22', 'AC199B22'))
  } else {
    await rm(plist, { force: true })
    await rm('ios/App/App/Push.entitlements', { force: true })
    await rm('ios/App/CapApp-SPM/symlinks/CapacitorFirebaseMessaging', { force: true })
  }
  const anchor = 'INFOPLIST_FILE = App/Info.plist;'
  project = replaceRequired(project, anchor, `${anchor}
                // OpenWaifu begin
                "LIBRARY_SEARCH_PATHS[sdk=iphonesimulator*]" = "$(PROJECT_DIR)/Iroh/simulator";
                "LIBRARY_SEARCH_PATHS[sdk=iphoneos*]" = "$(PROJECT_DIR)/Iroh/device";
                OTHER_LDFLAGS = ("$(inherited)", "-lopenwaifu_iroh", "-framework", "SystemConfiguration", "-framework", "Security", "-lresolv");
                "CODE_SIGN_ENTITLEMENTS[sdk=iphonesimulator*]" = App/Simulator.entitlements;
                ${apns ? '"CODE_SIGN_ENTITLEMENTS[sdk=iphoneos*]" = App/Push.entitlements;' : ''}
                // OpenWaifu end`.replaceAll('                ', '\t\t\t\t'))
  await writeFile(pbx, project)
  const delegate = 'ios/App/App/AppDelegate.swift'
  const app = (await read(delegate)).split('// OpenWaifu remote notifications')[0].trimEnd()
  await writeFile(delegate, app + '\n' + (apns ? await read('native/Push.swift') : ''))
}

export async function installBridge(platform, appId) {
  if (platform === 'ios') await ios(appId)
  else if (platform === 'android') await android(appId)
  else throw Error('Unknown native platform')
}
