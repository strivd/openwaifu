// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import VisualPicker from '../src/VisualPicker.vue'
import VariantTabs from '../src/VariantTabs.vue'
import { avatarNames, avatarVariants, drawAvatar } from '../src/avatars.mjs'
import { companions, defaultChoice } from '../src/companions'

vi.mock('../src/avatars.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('../src/avatars.mjs')>(), drawAvatar: vi.fn(),
}))

let resize: () => void
const disconnect = vi.fn()
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  vi.stubGlobal('devicePixelRatio', 3)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(52)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('puts one named button per design in the strip and exposes variants only for abstract designs', async () => {
  const picker = mount(VisualPicker, { props: { modelValue: defaultChoice } })
  const tabs = mount(VariantTabs, { props: { modelValue: defaultChoice } })
  expect(picker.attributes('aria-label')).toBe('Avatar')
  const buttons = picker.findAll('.thumbnails button')
  expect(avatarNames).toEqual(['Strivd', 'Jarvis', 'Prism', 'Stack', 'Tide', 'Ink'])
  expect(buttons.map(b => b.attributes('aria-label'))).toEqual([...companions, ...avatarNames])
  expect(picker.findAll('.thumbnails img')).toHaveLength(companions.length)
  expect(picker.findAll('.thumbnails canvas')).toHaveLength(avatarNames.length)
  expect(tabs.find('.variants').exists()).toBe(false)
  for (const name of [...companions, ...avatarNames]) {
    const choice = { name, variant: 'Original' as const }
    await picker.get(`[aria-label="${name}"]`).trigger('click')
    expect(picker.emitted('update:modelValue')?.at(-1)).toEqual([choice])
    await picker.setProps({ modelValue: choice })
    await tabs.setProps({ modelValue: choice })
    expect(picker.findAll('.thumbnails [aria-pressed=true]').map(b => b.text())).toEqual([name])
    if (name === 'Hiyori' || name === 'Ren') {
      expect(tabs.find('.variants').exists()).toBe(false)
      continue
    }
    const variants = tabs.findAll('.variants button')
    expect(variants.map(b => b.text())).toEqual(avatarVariants)
    for (const [index, variant] of avatarVariants.entries()) {
      await variants[index].trigger('click')
      expect(tabs.emitted('update:modelValue')?.at(-1)).toEqual([{ name, variant }])
    }
  }
})

it('uses static high-resolution thumbnails, carries styles between designs and resets portraits to Original', async () => {
  const draw = vi.mocked(drawAvatar)
  const audio = vi.spyOn(window, 'Audio')
  const picker = mount(VisualPicker, { props: { modelValue: defaultChoice } })
  await picker.setProps({ modelValue: { name: 'Tide', variant: 'Original' } })
  expect(draw).toHaveBeenCalledTimes(avatarNames.length)
  await picker.setProps({ modelValue: { name: 'Tide', variant: 'Outline' } })
  expect(draw).toHaveBeenCalledTimes(2 * avatarNames.length)
  draw.mock.calls.slice(avatarNames.length).forEach(([canvas, options], index) => {
    expect(options).toMatchObject({ name: avatarNames[index], variant: 'Outline', thumbnail: true, cssSize: 52 })
    expect([canvas.width, canvas.height]).toEqual([156, 156])
  })
  await picker.get('[aria-label="Jarvis"]').trigger('click')
  await picker.get('[aria-label="Ren"]').trigger('click')
  expect(picker.emitted('update:modelValue')).toEqual([
    [{ name: 'Jarvis', variant: 'Outline' }], [{ name: 'Ren', variant: 'Original' }],
  ])
  expect(audio).not.toHaveBeenCalled()
})

it('reveals the saved selection on open, resize and changes without moving a visible selection', async () => {
  const picker = mount(VisualPicker, { props: { modelValue: { name: 'Ink', variant: 'Reduced' } } })
  const strip = picker.get('.thumbnails').element
  let width = 300
  Object.defineProperty(strip, 'clientWidth', { get: () => width })
  for (const [i, button] of picker.findAll('.thumbnails button').entries()) {
    Object.defineProperties(button.element, { offsetLeft: { value: 8 + i * 70 }, offsetWidth: { value: 54 } })
  }
  resize()
  expect(strip.scrollLeft).toBe(260)
  width = 240
  resize()
  expect(strip.scrollLeft).toBe(320)
  await picker.setProps({ modelValue: { name: 'Tide', variant: 'Reduced' } })
  expect(strip.scrollLeft).toBe(320)
  await picker.setProps({ modelValue: defaultChoice })
  expect(strip.scrollLeft).toBe(0)
  picker.unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('keeps swipes starting between thumbnails out of page navigation and respects disabled controls', async () => {
  const down = vi.fn()
  const host = mount({
    components: { VisualPicker, VariantTabs },
    setup: () => ({ down, choice: { name: 'Tide', variant: 'Outline' } }),
    template: '<div @pointerdown="down"><VariantTabs :model-value="choice" disabled /><VisualPicker :model-value="choice" disabled /></div>',
  })
  await host.get('.thumbnails').trigger('pointerdown')
  await host.get('.variants').trigger('pointerdown')
  expect(down).not.toHaveBeenCalled()
  expect(host.findAll('button').every(b => b.element.disabled)).toBe(true)
})
