const oauth = 'https://oauth2.googleapis.com/token'
const utf8 = new TextEncoder()
const now = () => Math.floor(Date.now() / 1000)

function message(token, platform, appId, reply, portrait) {
  const alert = { title: 'OpenWaifu', body: reply?.text ?? 'You have a new message.' }
  // Android tap intents carry custom data, while active tray entries expose
  // the tag and body. iOS exposes userInfo and the body in both cases.
  const data = reply && {
    openwaifu: reply.ref,
    ...(portrait && { openwaifuPortrait: portrait }),
    ...(platform === 'android' && { openwaifuText: reply.text }),
  }
  // Only opted-in Android clients can post their own background notification.
  // FCM auto-displays a notification payload before the service can add a face.
  if (platform === 'android' && reply && portrait)
    return { token, data, android: { priority: 'HIGH', ttl: '3600s', restricted_package_name: appId } }
  const config = platform === 'ios' ? {
    apns: {
      headers: {
        'apns-topic': appId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(now() + 3600),
      },
      payload: { aps: { alert, sound: 'default', ...(reply && portrait && { 'mutable-content': 1 }) } },
    },
  } : {
    android: {
      priority: 'HIGH',
      ttl: '3600s',
      restricted_package_name: appId,
      notification: {
        ...(reply && { tag: reply.ref }),
        channel_id: 'openwaifu_messages',
        sound: 'default',
        notification_priority: 'PRIORITY_HIGH',
      },
    },
  }
  return { token, notification: alert, data, ...config }
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function exchange(account) {
  const der = account.private_key.replace(/-----[^-]+-----|\s/g, '')
  const key = await crypto.subtle.importKey(
    'pkcs8', Uint8Array.from(atob(der), c => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  )
  const iat = now()
  const claims = {
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: oauth,
    iat,
    exp: iat + 3600,
  }
  const unsigned = [{ alg: 'RS256', typ: 'JWT' }, claims]
    .map(part => base64url(utf8.encode(JSON.stringify(part)))).join('.')
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8.encode(unsigned))
  const response = await fetch(oauth, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + base64url(new Uint8Array(signature)),
    }),
  })
  if (!response.ok) throw new Error('OAuth unavailable')
  const { access_token, expires_in } = await response.json()
  if (!access_token || !(expires_in > 0)) throw new Error('Invalid OAuth response')
  return { value: access_token, expires: iat + Math.min(expires_in, 3600) - 60 }
}

// One in-memory OAuth cache per live registry. Never persist Google credentials.
export class Firebase {
  #appIds
  #account
  #access
  #refresh

  constructor(env) {
    // The deployment fixes each app identity, including for validation-only sends.
    // Missing configuration must never produce an unrestricted FCM message.
    const ios = env.IOS_BUNDLE_ID
    const android = env.ANDROID_PACKAGE_NAME
    this.#appIds = {
      ios: typeof ios === 'string' && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(ios) && ios,
      android: typeof android === 'string' && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(android) && android,
    }
    // An invalid secret must not log a JSON parse error or prevent revocation.
    try {
      const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT)
      if (account.client_email && account.private_key && typeof account.project_id === 'string' &&
          /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(account.project_id)) {
        this.#account = account
      }
    } catch {
      this.#account = null
    }
  }

  async send(token, platform, validateOnly, reply, portrait) {
    const appId = this.#appIds[platform]
    if (!this.#account || !appId) return 503
    try {
      if (!this.#access || this.#access.expires <= now()) {
        this.#refresh ??= exchange(this.#account).finally(() => { this.#refresh = null })
        this.#access = await this.#refresh
      }
      const access = this.#access
      const url = 'https://fcm.googleapis.com/v1/projects/' + this.#account.project_id + '/messages:send'
      const response = await fetch(url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + access.value, 'Content-Type': 'application/json' },
        body: JSON.stringify({ validate_only: validateOnly, message: message(token, platform, appId, reply, portrait) }),
      })
      if (response.ok) return 200
      if (response.status === 401 && this.#access === access) this.#access = null

      const { error } = await response.json()
      const code = error?.details?.find(item =>
        item['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError'
      )?.errorCode
      if (response.status === 404 && code === 'UNREGISTERED') return validateOnly ? 422 : 410
      if (validateOnly && (code === 'INVALID_ARGUMENT' || code === 'SENDER_ID_MISMATCH')) return 422
    } catch {
      // Network, credentials and provider errors are not proof a token is dead.
    }
    return 502
  }
}
