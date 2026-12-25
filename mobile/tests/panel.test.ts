// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import Panel from '../src/Panel.vue'
import Scanner from '@openwaifu/companion/Scanner.vue'

vi.mock('@ionic/vue', () => ({ IonIcon: { template: '<i/>' } }))

enableAutoUnmount(afterEach)
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('dismisses through Close, backdrop or cancel only while idle', async () => {
  const panel = mount(Panel, { props: { title: 'Remove connection', busy: true } })
  const dialog = panel.get('dialog')
  const close = panel.get('[aria-label="Close"]')
  expect(dialog.element.open).toBe(true)
  expect(close.attributes('disabled')).toBeDefined()
  await dialog.trigger('click')
  const cancel = new Event('cancel', { cancelable: true })
  dialog.element.dispatchEvent(cancel)
  expect(cancel.defaultPrevented).toBe(true)
  expect(panel.emitted('close')).toBeUndefined()
  await panel.setProps({ busy: false })
  await panel.get('.sheet').trigger('click')
  expect(panel.emitted('close')).toBeUndefined()
  await close.trigger('click')
  await dialog.trigger('click')
  await dialog.trigger('cancel')
  expect(panel.emitted('close')).toHaveLength(3)
})

it('transitions keyed sheets in both directions and stops the QR camera at the start of leave', async () => {
  const stop = vi.fn()
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
  })
  vi.spyOn(HTMLVideoElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  function finishTransition() {
    // Vue waits two frames before removing the transition classes in jsdom.
    while (frames.length) frames.shift()!(0)
  }
  const host = mount({
    components: { Panel, Scanner },
    props: { title: String },
    template: `<div><Transition name="panel">
      <Panel v-if="title" :key="title" :title="title" :busy="false">
        <Scanner v-if="title === 'Scan QR code'" />
      </Panel>
    </Transition></div>`,
  }, { global: { stubs: { transition: false } } })
  await host.setProps({ title: 'Settings' })
  expect(host.get('dialog.panel-enter-active').text()).toBe('Settings')
  finishTransition()
  await host.setProps({ title: 'Scan QR code' })
  await flushPromises()
  const outgoing = host.get('dialog.panel-leave-active')
  const incoming = host.get('dialog.panel-enter-active')
  expect(outgoing.attributes('aria-labelledby')).not.toBe(incoming.attributes('aria-labelledby'))
  expect(incoming.attributes('aria-labelledby')).toBe(incoming.get('h2').attributes('id'))
  expect(incoming.get('video').element.srcObject).toBeTruthy()
  finishTransition()
  expect(host.findAll('dialog')).toHaveLength(1)
  expect(stop).not.toHaveBeenCalled()
  await host.setProps({ title: '' })
  const leaving = host.get('dialog.panel-leave-active').element as HTMLDialogElement
  expect(leaving.open).toBe(true)
  expect(leaving.inert).toBe(true)
  expect(stop).toHaveBeenCalledOnce()
  finishTransition()
  expect(host.find('dialog').exists()).toBe(false)
})

it.each(['Settings', 'Notifications'])('pulls %s down from its header or the top of the list without activating a row', async title => {
  const tapped = vi.fn()
  const panel = mount(Panel, { props: { title, busy: false, swipe: true },
    slots: { default: '<button class="row">Row</button>' } })
  const sheet = panel.get('.sheet')
  const row = panel.get('.row')
  row.element.addEventListener('click', tapped)
  const pointer = { pointerId: 1, isPrimary: true, button: 0, clientX: 15, clientY: 80 }
  const el = sheet.element as HTMLElement
  el.setPointerCapture = vi.fn()
  const move = async (y: number, x = 15) => {
    await row.trigger('pointerdown', pointer)
    await sheet.trigger('pointermove', { ...pointer, clientX: x, clientY: y })
  }
  const finish = () => sheet.trigger('pointerup', pointer)
  await move(100)
  expect(panel.get('dialog').classes()).toContain('pulling')
  await finish()
  expect(panel.get('dialog').classes()).not.toContain('pulling')
  await move(15)
  await finish()
  await move(186, 245)
  await finish()
  const content = panel.get('.content').element
  content.scrollTop = 20
  await move(210)
  await finish()
  expect(panel.emitted('close')).toBeUndefined()
  await panel.get('header').trigger('pointerdown', pointer)
  await sheet.trigger('pointermove', { ...pointer, clientY: 234 })
  await finish()
  expect(panel.emitted('close')).toHaveLength(1)
  content.scrollTop = 0
  await move(199)
  await finish()
  await row.trigger('click', { detail: 1 })
  expect(tapped).not.toHaveBeenCalled()
  expect(panel.emitted('close')).toHaveLength(2)
})

it('handles native touch scroll arbitration, canceled pulls and busy panels', async () => {
  const panel = mount(Panel, { props: { title: 'Settings', busy: false, swipe: true } })
  const sheet = panel.get('.sheet')
  const start = () => sheet.trigger('touchstart', { touches: [{ clientX: 30, clientY: 90 }] })
  const move = () => sheet.trigger('touchmove', { touches: [{ clientX: 30, clientY: 225 }] })
  await start()
  await move()
  await sheet.trigger('touchcancel')
  expect(panel.get('dialog').classes()).not.toContain('pulling')
  await start()
  await move()
  await panel.setProps({ busy: true })
  await sheet.trigger('touchend')
  await start()
  await move()
  await sheet.trigger('touchend')
  await panel.setProps({ busy: false, swipe: false })
  await start()
  await move()
  await sheet.trigger('touchend')
  expect(panel.emitted('close')).toBeUndefined()
  await panel.setProps({ swipe: true })
  await start()
  await sheet.trigger('pointercancel', { pointerId: 2 })
  await move()
  await sheet.trigger('touchend')
  expect(panel.emitted('close')).toHaveLength(1)
})
