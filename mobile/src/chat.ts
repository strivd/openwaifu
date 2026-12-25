import { Capacitor } from '@capacitor/core'
import { createChannel, type ReplyUpdate } from '@openwaifu/companion/chat'
import { OpenWaifu } from './native'

import { replyProfiles } from './portraits'
import { confirmedHosts } from './notifications'

const channel = createChannel({
  request(data) {
    const portrait = data.streamId && replyProfiles.get(data.host)
    return OpenWaifu.request(portrait ? { ...data, portrait, pushConfirmed: confirmedHosts.value.has(data.host) } : data)
  },
  async addListener(event, callback) {
    // Capacitor queues native calls in order. Don't wait for a round trip
    // through a WebView that can freeze as soon as the user switches apps.
    const handle = OpenWaifu.addListener(event, callback).catch(() => undefined)
    return { async remove() { void handle.then(listener => listener?.remove()).catch(() => {}) } }
  },
}, Capacitor.getPlatform())
export const openClaw = {
  pair: channel.pair,
  identity: channel.identity,
  history: channel.history,
  image: channel.image,
  send: (host: string, text: string, photos?: string | string[], onUpdate?: (update: ReplyUpdate) => void) =>
    channel.send(host, text, photos, undefined, onUpdate),
}
