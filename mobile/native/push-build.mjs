import hosted from '../../relay/hosted.json' with { type: 'json' }

// Select the official build explicitly. A Firebase file and the default app
// ID alone do not establish a relationship with the hosted sender.
export function hostedOrigin(env, override) {
  const official = env.OPENWAIFU_HOSTED_FIREBASE_PROJECT
  if (override !== undefined) {
    const matches = [hosted.origin, hosted.previousOrigin].some(origin => override === origin || override === origin + '/')
    if (!matches) return
    if (!official) return hosted.origin
  } else if (!official) return
  if (!env.OPENWAIFU_FIREBASE_DIR || (env.OPENWAIFU_APP_ID ?? 'com.strivd.openwaifu') !== 'com.strivd.openwaifu')
    throw Error('Hosted notifications require the official app ID and OPENWAIFU_FIREBASE_DIR.')
  return hosted.origin
}

export function checkProject(project) {
  const expected = process.env.OPENWAIFU_HOSTED_FIREBASE_PROJECT
  if (expected && project !== expected) throw Error('Firebase client does not match the hosted sender project.')
}
