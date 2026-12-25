import { readFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

// Only touch our additions to the Capacitor project. Preserve the app's signing
// settings and remove the extension when returning to a build without push.
export function withoutExtension(project) {
  return project.replace(/\n\/\/ OpenWaifu portraits begin\n[\s\S]*?\/\/ OpenWaifu portraits end\n/g, '\n')
}

export function addExtension(project, appId) {
  const insert = (where, body) => {
    if (!project.includes(where)) throw Error('Unexpected Capacitor project layout: ' + where)
    project = project.replace(where, where + '// OpenWaifu portraits begin\n' + body + '\n// OpenWaifu portraits end\n')
  }
  const version = key => {
    const match = project.match(new RegExp('\\b' + key + ' = ([^;]+);'))
    if (!match) throw Error('Missing app version: ' + key)
    return match[1]
  }
  const settings = name => `{
    isa = XCBuildConfiguration; name = ${name};
    buildSettings = {
      APPLICATION_EXTENSION_API_ONLY = YES;
      CODE_SIGN_ENTITLEMENTS = ReplyNotification/Reply.entitlements;
      CURRENT_PROJECT_VERSION = ${version('CURRENT_PROJECT_VERSION')};
      INFOPLIST_FILE = ReplyNotification/Info.plist;
      MARKETING_VERSION = ${version('MARKETING_VERSION')};
      PRODUCT_BUNDLE_IDENTIFIER = ${appId}.ReplyNotification;
      PRODUCT_NAME = ReplyNotification;
      SKIP_INSTALL = YES;
      SWIFT_VERSION = 5.0;
      TARGETED_DEVICE_FAMILY = "1,2";
    };
  }`
  insert('children = (\n', '                A01000000000000000000001,')
  insert('/* App.app */,\n', '                A01000000000000000000002,')
  insert('targets = (\n', '                A01000000000000000000003,')
  insert('dependencies = (\n', '                A01000000000000000000004,')
  insert('/* Resources */,\n', '                A01000000000000000000005,')
  insert('objects = {\n', `
    A01000000000000000000001 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ReplyNotification/NotificationService.swift; sourceTree = SOURCE_ROOT; };
    A01000000000000000000002 = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; path = ReplyNotification.appex; sourceTree = BUILT_PRODUCTS_DIR; };
    A01000000000000000000003 = {
      isa = PBXNativeTarget; name = ReplyNotification; productName = ReplyNotification;
      productType = "com.apple.product-type.app-extension"; productReference = A01000000000000000000002;
      buildConfigurationList = A01000000000000000000006;
      buildPhases = (A01000000000000000000007,); buildRules = (); dependencies = ();
    };
    A01000000000000000000004 = {isa = PBXTargetDependency; target = A01000000000000000000003; };
    A01000000000000000000005 = {
      isa = PBXCopyFilesBuildPhase; name = "Embed App Extensions"; dstPath = ""; dstSubfolderSpec = 13;
      buildActionMask = 2147483647; files = (A01000000000000000000008,); runOnlyForDeploymentPostprocessing = 0;
    };
    A01000000000000000000006 = {
      isa = XCConfigurationList; buildConfigurations = (A01000000000000000000010, A01000000000000000000011,);
      defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;
    };
    A01000000000000000000007 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (A01000000000000000000009,); runOnlyForDeploymentPostprocessing = 0; };
    A01000000000000000000008 = {isa = PBXBuildFile; fileRef = A01000000000000000000002; settings = {ATTRIBUTES = (RemoveHeadersOnCopy,); }; };
    A01000000000000000000009 = {isa = PBXBuildFile; fileRef = A01000000000000000000001; };
    A01000000000000000000010 = ${settings('Debug')};
    A01000000000000000000011 = ${settings('Release')};`)
  return project
}

export async function notificationExtension(project, appId, enabled, xml) {
  const root = 'ios/App/ReplyNotification'
  const info = 'ios/App/App/Info.plist'
  const plist = (...args) => execFileSync('plutil', [...args, info], { encoding: 'utf8' })
  const settings = JSON.parse(plist('-convert', 'json', '-o', '-'))
  const types = (settings.NSUserActivityTypes || []).filter(type => type !== 'INSendMessageIntent')
  if (enabled) types.push('INSendMessageIntent')
  if (types.length) plist('-replace', 'NSUserActivityTypes', '-json', JSON.stringify(types))
  else if (settings.NSUserActivityTypes) plist('-remove', 'NSUserActivityTypes')
  if (!enabled) {
    if (settings.OpenWaifuPortraitGroup) plist('-remove', 'OpenWaifuPortraitGroup')
    for (const file of ['NotificationService.swift', 'Info.plist', 'Reply.entitlements'])
      await rm(root + '/' + file, { force: true })
    return { project, entitlements: '' }
  }
  const group = 'group.' + appId + '.portraits'
  const shared = `<key>com.apple.security.application-groups</key><array><string>${group}</string></array>`
  plist('-replace', 'OpenWaifuPortraitGroup', '-string', group)
  await mkdir(root, { recursive: true })
  await writeFile(root + '/NotificationService.swift', [
    await readFile('native/ReplyPortrait.swift', 'utf8'),
    await readFile('native/NotificationService.swift', 'utf8'),
  ].join('\n'))
  await writeFile(root + '/Reply.entitlements', xml(shared))
  await writeFile(root + '/Info.plist', xml(`
    <key>CFBundleDisplayName</key><string>OpenWaifu</string>
    <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
    <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
    <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
    <key>CFBundlePackageType</key><string>XPC!</string>
    <key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string>
    <key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>
    <key>OpenWaifuPortraitGroup</key><string>${group}</string>
    <key>NSExtension</key><dict>
      <key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
      <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>
    </dict>`))
  return {
    project: addExtension(project, appId),
    entitlements: shared + '<key>com.apple.developer.usernotifications.communication</key><true/>',
  }
}
