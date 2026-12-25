import { Capacitor } from '@capacitor/core'
import { shallowRef } from 'vue'
import { drawAvatar } from './avatars.mjs'
import { isCompanion, type VisualChoice } from './companions'
import Hiyori from './setup/Hiyori.png'
import Ren from './setup/Ren.png'

export const portraitIds = shallowRef<Map<string, string>>()

// Base framing shared by the agent picker and system tray.
export const portraits = {
  Hiyori: { src: Hiyori, width: 130, x: 47.8, y: 36.5 },
  Ren: { src: Ren, width: 159, x: 50.7, y: 29.9 },
}

// Local bridge metadata is separate from the request sent to OpenClaw.
export const replyProfiles = new Map<string, string>()
async function render(choice: VisualChoice, badge?: number) {
  const size = 192
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  if (isCompanion(choice.name)) {
    const { src, width, x, y } = portraits[choice.name]
    const image = new Image()
    image.src = src
    await image.decode()
    // Samsung overlays the app badge on the lower right of the sender.
    const offset = Capacitor.getPlatform() === 'android' ? size * .055 : 0
    const gradient = ctx.createLinearGradient(0, 0, size, size * .58)
    gradient.addColorStop(0, '#83858a')
    gradient.addColorStop(1, '#393c43')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, size, size)
    const w = size * width / 100
    const h = w * image.naturalHeight / image.naturalWidth
    ctx.drawImage(image, size / 2 - offset - w * x / 100, size / 2 - offset - h * y / 100, w, h)
  } else {
    drawAvatar(canvas, { name: choice.name, variant: choice.variant, thumbnail: true, cssSize: 56, seconds: .63 })
    ctx.resetTransform()
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#171923'
    ctx.fillRect(0, 0, size, size)
  }
  if (badge) {
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = 'hsl(' + (badge * 137.5 % 360) + ', 58%, 34%)'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.arc(46, 51, 26, 0, 2 * Math.PI)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#fff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 36px sans-serif'
    ctx.fillText(String(badge), 46, 52, 44)
  }
  // The iOS extension can fall back to an unmasked image attachment.
  if (Capacitor.getPlatform() === 'ios') {
    ctx.globalCompositeOperation = 'destination-in'
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, size / 2, 0, 2 * Math.PI)
    ctx.fill()
  }
  return canvas.toDataURL('image/png').split(',')[1]
}

// Bound the cache as agents are reordered. Never fetch remote art.
const images = new Map<string, Promise<string>>()
export function thumbnail(choice: VisualChoice, badge?: number) {
  const key = choice.name + '/' + choice.variant + '/' + (badge ?? '')
  if (images.size >= 32 && !images.has(key)) images.delete(images.keys().next().value!)
  if (!images.has(key)) images.set(key, render(choice, badge).catch(error => { images.delete(key); throw error }))
  return images.get(key)!
}
