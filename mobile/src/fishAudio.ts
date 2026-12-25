import type { InjectionKey } from 'vue'
import type { VisualChoice } from './companions'
import { speechParts } from './sentences'

export type VoiceName = VisualChoice['name']
export type FishMode = 'off' | 'stream' | 'buffer'

// Keep the original hosted Hiyori and Ren presets. Styles of the same
// avatar always share a voice, including when previewed before applying.
export const fishReferences = {
  Hiyori: 'e88a19e65b6d46719e1fa19f1a6e52a9',
  Ren: 'f983ef416c87413f986e1a5a000c385e', // Miles
  Strivd: '536d3a5e000945adb7038665781a4aca', // Ethan
  Prism: '933563129e564b19a115bedd57b7406a', // Sarah
  Stack: 'bf322df2096a46f18c579d0baa36f41d', // Adrian
  Tide: 'b347db033a6549378b48d00acb0d06cd', // Selene
  Ink: 'e3cd384158934cc9a01029cd7d278634', // Laura
  Jarvis: '79d0bd3e4e5444b18f7b6d89b5927bf1', // Jordan
} satisfies Record<VoiceName, string>

// Use a single request for ordinary replies. Bound long requests and their
// audio buffers, and never wait for future draft sentences to fill a batch.
export function fishParts(text: string) {
  const batches: string[] = []
  for (const part of speechParts(text)) {
    const previous = batches.at(-1)
    if (previous && previous.length + part.length < 360) batches[batches.length - 1] += ' ' + part
    else batches.push(part)
  }
  return batches
}

export const fishPreview: InjectionKey<(name: VoiceName, signal: AbortSignal,
  meter: (value: number) => void) => Promise<void> | undefined> = Symbol('fishPreview')
