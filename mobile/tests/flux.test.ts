// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { drawAvatar, type AvatarOptions } from '../src/avatars.mjs'

afterEach(() => vi.restoreAllMocks())

function surface() {
  const noop = () => {}
  const gradient = () => ({ addColorStop: noop })
  const ctx = {
    save: noop, restore: noop, setTransform: noop, clearRect: noop, translate: noop, scale: noop,
    createLinearGradient: gradient, createRadialGradient: gradient, beginPath: noop, moveTo: noop, lineTo: noop,
    fill: noop, stroke: noop, arc: noop, ellipse: noop, fillRect: noop, drawImage: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 768
  return { canvas, ctx }
}

it('batches every Jarvis spark once and keeps a full Canvas fallback when the GPU is unavailable', () => {
  const { canvas, ctx } = surface()
  const options = { name: 'Jarvis', state: 'speaking', level: .6, yaw: .2, seconds: 1.2 } as const
  drawAvatar(canvas, { ...options, beginParticles: () => null })
  const original = ctx.drawImage.mock.calls
  expect(original.length).toBeGreaterThan(1500)
  expect(original.length).toBeLessThanOrEqual(2048)
  ctx.drawImage.mockClear()
  let count = 0
  const draw = vi.fn()
  const beginParticles: AvatarOptions['beginParticles'] = (sprites, pixels, extent) => {
    expect([sprites.length, pixels, extent]).toEqual([3, 768, 226])
    return {
      add(x, y, radius, alpha, kind) {
        const [image, left, top, width, height] = original[count++]
        if (sprites[kind] !== image || left !== x - radius || top !== y - radius ||
          width !== 2 * radius || height !== width || !(alpha > 0 && alpha <= 1)) throw Error('Spark mismatch')
      },
      draw,
    }
  }
  drawAvatar(canvas, { ...options, beginParticles })
  expect(count).toBe(original.length)
  expect(ctx.drawImage).not.toHaveBeenCalled()
  expect(draw).toHaveBeenCalledExactlyOnceWith(ctx)
})

it('skips GPU initialization for thumbnails, stills, light mode and alternate variants', () => {
  const { canvas } = surface()
  const beginParticles = vi.fn(() => null)
  const modes = [{ thumbnail: true }, { reducedMotion: true }, { light: true },
    { variant: 'Reduced' }, { variant: 'Outline' }] as const
  for (const mode of modes) drawAvatar(canvas, { name: 'Jarvis', ...mode, beginParticles })
  expect(beginParticles).not.toHaveBeenCalled()
})
