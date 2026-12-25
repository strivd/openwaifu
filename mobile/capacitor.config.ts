import type { CapacitorConfig } from '@capacitor/cli'

const appId = process.env.OPENWAIFU_APP_ID ?? 'com.strivd.openwaifu'
// Use a common subset of Java package names, JNI identifiers and iOS bundle IDs.
if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(appId))
  throw Error('Set OPENWAIFU_APP_ID to a reverse-domain ID with alphanumeric segments.')

const plugins = ['@capacitor/app', '@capacitor/keyboard']
const messaging = '@capacitor-firebase/messaging'
const hasFirebaseDir = !!process.env.OPENWAIFU_FIREBASE_DIR
const iosPush = hasFirebaseDir && !!process.env.OPENWAIFU_APNS

export default {
  appId,
  appName: 'OpenWaifu',
  webDir: 'dist',
  backgroundColor: '#090a10',
  loggingBehavior: 'none',
  android: { includePlugins: hasFirebaseDir ? [...plugins, messaging] : plugins },
  ios: { includePlugins: iosPush ? [...plugins, messaging] : plugins },
  ...(iosPush && {
    experimental: { ios: { spm: { packageOptions: { [messaging]: { symlink: true } } } } },
  }),
  plugins: {
    ...(hasFirebaseDir && { FirebaseMessaging: { presentationOptions: iosPush ? ['alert', 'sound'] : [] } }),
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
} satisfies CapacitorConfig
