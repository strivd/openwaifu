import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export const OpenWaifu = registerPlugin<{
  request(data: { host: string; request: string; streamId?: string; portrait?: string; pushConfirmed?: boolean }): Promise<{ response: string }>
  addListener(event: 'replyUpdate', listener: (data: { id: string; frame: string }) => void): Promise<PluginListenerHandle>
  fishKeyStatus(): Promise<{ configured: boolean }>
  saveFishKey(data: { fishKey: string }): Promise<void>
  readHost(): Promise<{ host: string }>
  saveHost(data: { host: string }): Promise<void>
  readPush(): Promise<{ push: string }>
  savePush(data: { push: string }): Promise<void>
  readNotificationHistory(data: { peer: string; before?: string; limit: number }): Promise<{ entries: { id: string; text: string }[] }>
  saveNotificationHistory(data: { peer: string; entries: { id: string; text: string }[] }): Promise<{ changed: boolean }>
  deleteNotificationHistory(data: { peer: string }): Promise<void>
  listNotificationHistories(): Promise<{ peers: string[] }>
  pushEnabled(): Promise<{ enabled: boolean; permissionRequired?: boolean; portraits?: boolean }>
  savePortraits(data: { portraits: string }): Promise<void>
}>('OpenWaifu')
