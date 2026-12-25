// @vitest-environment jsdom
import { historyStore } from './notification-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import NotificationHistory from '../src/NotificationHistory.vue'
import { clearNotificationHistory, notificationHistory, recordVerifiedAlerts } from '../src/notificationHistory'

const bridge = vi.hoisted(() => ({
  readNotificationHistory: vi.fn(), saveNotificationHistory: vi.fn(), deleteNotificationHistory: vi.fn(),
}))
vi.mock('../src/native', () => ({ OpenWaifu: bridge }))
vi.mock('@ionic/vue', () => ({ IonIcon: { template: '<i/>' } }))

const first = 'ab'.repeat(32)
const second = 'cd'.repeat(32)
const start = 1780000000000
const entry = (time: number, text: string) => ({
  id: String(start + time) + '.0000000000000001', text,
})

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(bridge, historyStore())
})

it('loads only one page at a time and uses a stable cursor when a new alert arrives', async () => {
  await recordVerifiedAlerts(first, Array.from({ length: 31 }, (_, i) => entry(i, 'Alert ' + i)))
  const panel = mount(NotificationHistory, { props: { host: first, name: 'First' } })
  await flushPromises()
  expect(panel.findAll('li')).toHaveLength(25)
  expect(panel.get('li span').text()).toBe('Alert 30')
  expect(panel.get('.page').text()).toContain('Older')
  await panel.get('.page').trigger('click')
  await flushPromises()
  expect(panel.findAll('li')).toHaveLength(6)
  expect(panel.get('li span').text()).toBe('Alert 5')
  await recordVerifiedAlerts(first, [entry(31, 'Newest')])
  await flushPromises()
  expect(panel.get('li span').text()).toBe('Alert 5')
  expect(panel.get('.page').text()).toContain('Newer')
  await panel.get('.page').trigger('click')
  await flushPromises()
  expect(panel.get('li span').text()).toBe('Newest')
  expect(bridge.readNotificationHistory.mock.calls.every(([page]) => page.limit === 26)).toBe(true)
})

it('retries a failed removal before the same host can read or receive alerts on a fresh pairing', async () => {
  await recordVerifiedAlerts(first, [entry(1, 'Previous pairing')])
  bridge.saveNotificationHistory.mockRejectedValueOnce(new Error('locked'))
  await expect(recordVerifiedAlerts(first, [entry(2, 'Waiting for unlock')])).rejects.toThrow('locked')
  bridge.deleteNotificationHistory.mockRejectedValueOnce(new Error('locked'))
  await expect(clearNotificationHistory(first)).rejects.toThrow('locked')
  await recordVerifiedAlerts(first, [entry(3, 'New pairing')])
  expect((await notificationHistory(first)).entries).toEqual([entry(3, 'New pairing')])
})

it('shows live, newest-first plain text and local times and opens the current address for this peer', async () => {
  const host = first.toUpperCase() + '@192.0.2.1:1234'
  const panel = mount(NotificationHistory, { props: { host, name: 'Jasper' } })
  await flushPromises()
  expect(panel.text()).toContain('No notifications yet')
  await recordVerifiedAlerts(first, [entry(1, 'Earlier'), entry(2, '<img src=private>')])
  await recordVerifiedAlerts(second, [entry(3, 'Other host')])
  await flushPromises()
  expect(panel.text()).toContain('Jasper')
  expect(panel.findAll('li span').map(row => row.text())).toEqual(['<img src=private>', 'Earlier'])
  expect(panel.find('img').exists()).toBe(false)
  expect(panel.get('time').attributes('datetime')).toBe(new Date(start + 2).toISOString())
  expect(panel.get('time').text()).toBeTruthy()
  await panel.get('li button').trigger('click')
  expect(panel.emitted('open')).toEqual([[host]])
  await clearNotificationHistory(first)
  await flushPromises()
  expect(panel.text()).toContain('No notifications yet')
  expect(panel.text()).not.toContain('Earlier')
})

it('never displays a late read for the previous host or native error details', async () => {
  let finish!: () => void
  bridge.readNotificationHistory.mockImplementationOnce(() => new Promise(resolve => {
    const entries = [entry(1, 'Old private preview')]
    finish = () => resolve({ entries })
  })).mockRejectedValueOnce(new Error('Private storage details'))
  const panel = mount(NotificationHistory, { props: { host: first, name: 'First' } })
  await flushPromises()
  await panel.setProps({ host: second, name: 'Second' })
  await flushPromises()
  finish()
  await flushPromises()
  expect(panel.get('[role="alert"]').text()).toContain('Couldn’t read')
  expect(panel.text()).not.toMatch(/private/i)
  await panel.get('button').trigger('click')
  await flushPromises()
  expect(panel.text()).toContain('No notifications yet')
})
