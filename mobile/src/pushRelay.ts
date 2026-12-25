// Only the build may select an HTTPS origin. Pairing codes and saved bindings
// must never supply a destination for a device token or previous credential.
function relayOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const { origin, protocol } = new URL(value)
    if (protocol === 'https:' && (value === origin || value === origin + '/')) return origin
  } catch { /* Missing or invalid settings leave chat available without push. */ }
}

export const relay = relayOrigin(import.meta.env.VITE_OPENWAIFU_PUSH_RELAY)
// The build supplies this exact alias only for the two names of our Worker.
export const previousRelay = relayOrigin(import.meta.env.OPENWAIFU_PREVIOUS_HOSTED_ORIGIN)

export function canonicalRelay(origin: string) {
  return relay && previousRelay && origin === previousRelay ? relay : origin
}

// Only upgrade builds identify the origin of a profile 1 grant with no URL.
const legacy = relayOrigin(import.meta.env.VITE_OPENWAIFU_LEGACY_PUSH_RELAY)
export const legacyRelay = legacy && canonicalRelay(legacy)
