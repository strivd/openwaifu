import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
// @ts-expect-error The native project generator is plain ESM.
import { hostedOrigin } from './native/push-build.mjs'
import hosted from '../relay/hosted.json' with { type: 'json' }
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { DownloadLive2DSDK } from '@proj-airi/unplugin-live2d-sdk/vite'

// Pair the private build's greeting with its mouth movements. Only the WAV
// and the amplitude track belong in the WebView, never the voice embedding.
const voice = process.env.OPENWAIFU_HIYORI_VOICE_DIR
const levels = voice ? readFileSync(resolve(voice, 'Hiyori-levels.txt'), 'utf8').trim() : ''
if (voice && !/^\d+$/.test(levels)) throw Error('Expected digits in Hiyori-levels.txt')

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd())
  const origin = hostedOrigin(process.env, env.VITE_OPENWAIFU_PUSH_RELAY)
  return {
    define: {
      ...(voice && { 'import.meta.env.HIYORI_PREVIEW_LEVELS': JSON.stringify(levels) }),
      ...(origin && {
        'import.meta.env.VITE_OPENWAIFU_PUSH_RELAY': JSON.stringify(origin),
        // Never take a migration alias from a VITE_ variable or a pairing code.
        'import.meta.env.OPENWAIFU_PREVIOUS_HOSTED_ORIGIN': JSON.stringify(hosted.previousOrigin),
        // Only official upgrades can assume the origin of an unscoped profile 1 grant.
        'import.meta.env.VITE_OPENWAIFU_LEGACY_PUSH_RELAY': JSON.stringify(env.VITE_OPENWAIFU_LEGACY_PUSH_RELAY ??
          (process.env.OPENWAIFU_HOSTED_FIREBASE_PROJECT ? hosted.previousOrigin : '')),
      }),
    },
    // Local source package resolves its peers (including Vue) from the app.
    resolve: {
      preserveSymlinks: true, dedupe: ['vue'],
      alias: voice ? { '../voices/Hiyori-preview.wav': resolve(voice, 'Hiyori-preview.wav') } : undefined,
    },
    plugins: [vue(), process.env.VITEST ? null : DownloadLive2DSDK()],
    build: { target: 'es2022' },
  }
})
