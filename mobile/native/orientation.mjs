import { execFileSync } from 'node:child_process'

// All current pages share a single portrait-only Capacitor window. Keep this
// separate from device motion, which still drives the avatar in portrait.
export function portraitPlist(plist) {
  for (const key of ['UISupportedInterfaceOrientations', 'UISupportedInterfaceOrientations~ipad'])
    execFileSync('plutil', ['-replace', key, '-json', '["UIInterfaceOrientationPortrait"]', plist])
  execFileSync('plutil', ['-replace', 'UIRequiresFullScreen', '-bool', 'true', plist])
}

export function portraitManifest(xml) {
  const activity = /<activity\s[^>]*android:name="(?:[\w.]*\.)?MainActivity"[^>]*>/
  if (!activity.test(xml)) throw Error('Missing Capacitor main activity')
  xml = xml.replace(activity, tag => tag.replace(/\s+android:screenOrientation="[^"]*"/, '')
    .replace('<activity', '<activity android:screenOrientation="portrait"'))
  // Request the Android 16 large-screen compatibility mode as well.
  const compatibility = 'android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY'
  if (!xml.includes(compatibility))
    xml = xml.replace('</application>', '    <property android:name="' + compatibility + '" android:value="true" />\n    </application>')
  return xml
}
