import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { damp } from './hiyori'

type Attitude = { x: number; y: number; z: number; w: number; initial?: boolean }
const motion = registerPlugin<{
  setStageVisible(options: { visible: boolean }): Promise<void>
  addListener(event: 'attitude', receive: (sample: Attitude) => void): Promise<PluginListenerHandle>
}>('PocketMotion')

export function setStageVisible(visible: boolean) {
  if (Capacitor.getPlatform() === 'ios')
    void motion.setStageVisible({ visible }).catch(() => { /* Older builds use normal Auto-Lock. */ })
}

// DeviceOrientation uses intrinsic Z-X-Y rotations in degrees.
function orientation(alpha: number, beta: number, gamma: number): Attitude {
  const half = Math.PI / 360
  const a = alpha * half, b = beta * half, g = gamma * half
  const ca = Math.cos(a), cb = Math.cos(b), cg = Math.cos(g)
  const sa = Math.sin(a), sb = Math.sin(b), sg = Math.sin(g)
  return {
    x: ca * sb * cg - sa * cb * sg, y: ca * cb * sg + sa * sb * cg,
    z: sa * cb * cg + ca * sb * sg, w: ca * cb * cg - sa * sb * sg,
  }
}

export function watchMotion(receive: (sample: Attitude) => void) {
  let stopped = false
  function onOrientation({ alpha, beta, gamma }: DeviceOrientationEvent) {
    // A compass heading isn't required for relative tilt.
    if (beta != null && gamma != null) receive(orientation(alpha ?? 0, beta, gamma))
  }
  async function start() {
    if (Capacitor.getPlatform() === 'ios') {
      try {
        return await motion.addListener('attitude', sample => {
          if (!stopped) receive(sample)
        })
      } catch { /* Older builds can still supply browser orientation. */ }
    }
    // Use only already available sensor data. Never request permission here.
    if (!stopped) window.addEventListener('deviceorientation', onOrientation)
  }
  const handle = start()
  return () => {
    stopped = true
    window.removeEventListener('deviceorientation', onOrientation)
    void handle.then(listener => listener?.remove()).catch(() => {})
  }
}

function response(value: number) {
  // Ignore half a degree of tremor. Most of the travel fits a 15° tilt.
  return Math.sign(value) * Math.tanh(Math.max(0, Math.abs(value) - 0.009) / 0.20)
}

export class Parallax {
  x = 0
  y = 0
  private targetX = 0
  private targetY = 0
  private neutral?: Attitude
  private angle = 0
  private last = -Infinity

  reset() {
    this.neutral = undefined
    this.x = this.y = this.targetX = this.targetY = 0
  }

  sample(q: Attitude, angle: number, now: number) {
    const norm = Math.hypot(q.x, q.y, q.z, q.w)
    if (!(norm > 0.99 && norm < 1.01) || !Number.isFinite(angle)) return
    const dt = (now - this.last) / 1000
    this.last = now
    const n = this.neutral
    const dot = n && (n.w * q.w + n.x * q.x + n.y * q.y + n.z * q.z)
    // Re-center after an interruption, a screen rotation or picking up a flat phone.
    if (!n || q.initial || dot === undefined || dt > 0.4 || angle !== this.angle || Math.abs(dot) < 0.9) {
      this.neutral = { ...q }
      this.angle = angle
      this.targetX = this.targetY = 0
      return
    }

    // Vector part of inverse(neutral) * current. Device-local axes avoid
    // pitch singularities when held upright. q and -q are the same rotation.
    const sign = Math.sign(dot)
    const pitch = 2 * sign * (n.w * q.x - n.x * q.w - n.y * q.z + n.z * q.y)
    const roll = 2 * sign * (n.w * q.y + n.x * q.z - n.y * q.w - n.z * q.x)
    const twist = 2 * sign * (n.w * q.z - n.x * q.y + n.y * q.x - n.z * q.w)
    const radians = angle * Math.PI / 180
    const c = Math.cos(radians), s = Math.sin(radians)
    this.targetX = response(roll * c + pitch * s - twist * 0.45)
    this.targetY = response(pitch * c - roll * s)

    // Slowly follow changes in grip and correct unreferenced gyro drift.
    const weight = 1 - Math.exp(-dt / 12)
    for (const axis of ['x', 'y', 'z', 'w'] as const) n[axis] += (sign * q[axis] - n[axis]) * weight
    const length = Math.hypot(n.x, n.y, n.z, n.w)
    n.x /= length
    n.y /= length
    n.z /= length
    n.w /= length
  }

  update(dt: number, now: number) {
    const stale = now - this.last > 400
    this.x = damp(this.x, stale ? 0 : this.targetX, dt, 0.10)
    this.y = damp(this.y, stale ? 0 : this.targetY, dt, 0.12)
  }
}

// Each renderer drives this with its own clock. Move just the decorative layer
// opposite the artwork, leaving the swipe surface and controls in screen space.
export function stageMotion(backdrop: () => HTMLElement | undefined) {
  const tilt = new Parallax()
  let stop: (() => void) | undefined
  let x = 0, y = 0

  function clear() {
    x = y = 0
    const style = backdrop()?.style
    if (!style) return
    for (const property of ['transform', '--tilt-x', '--tilt-y', '--shine']) style.removeProperty(property)
  }

  function update(dt: number, now: number) {
    if (!stop) return
    tilt.update(dt, now)
    const layer = backdrop()
    if (!layer) return
    // The reflected light travels farther than the backdrop. Keep enough
    // precision for a smooth sweep, without updating a stationary layer.
    const dx = Math.round(tilt.x * 1000) / 1000
    const dy = Math.round(tilt.y * 1000) / 1000
    if (x === dx && y === dy) return
    if (!dx && !dy) return clear()
    x = dx
    y = dy
    const style = layer.style
    style.transform = `translate3d(${(-11 * x).toFixed(2)}px,${(-8 * y).toFixed(2)}px,0)`
    style.setProperty('--tilt-x', String(x))
    style.setProperty('--tilt-y', String(y))
    // Ease into the glint outside the resting grip, up to full reflection.
    const amount = Math.min(1, Math.max(0, (Math.hypot(x, y) - .06) / .84))
    style.setProperty('--shine', (amount * amount * (3 - 2 * amount)).toFixed(3))
  }

  function setActive(active: boolean) {
    if (active && !stop) {
      stop = watchMotion(sample => {
        tilt.sample(sample, window.screen?.orientation?.angle ?? window.orientation ?? 0, performance.now())
      })
    } else if (!active && stop) {
      stop()
      stop = undefined
      tilt.reset()
      clear()
    }
  }
  return { tilt, update, setActive }
}
