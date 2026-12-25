// OpenWaifu handoff. Standalone Canvas 2D drawing functions only.
// No scheduling, audio, storage, network, app imports or Live2D dependencies.
// Flat artwork and palette indices stay fixed when the picker order changes.
const flatDesigns = ['Strivd', 'Prism', 'Stack', 'Tide', 'Ink']
export const avatarNames = Object.freeze([flatDesigns[0], 'Jarvis', ...flatDesigns.slice(1)])
export const avatarVariants = Object.freeze(['Original', 'Reduced', 'Outline'])
const { sin, cos, abs, sqrt, PI, max, min, pow } = Math,
  TAU = PI * 2
const finite = (n, fallback = 0) => (Number.isFinite(n) ? n : fallback)
const fluxData = (() => {
  let seed = 179
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const pick = (lo, hi) => lo + (hi - lo) * rnd()
  const shells = [],
    paths = [],
    needles = []
  for (let k = 0; k < 3; k++) {
    const layer = []
    for (let n = 0; n < [520, 220, 132][k]; n++) {
      const h = pick(-1, 1),
        a = rnd() * TAU,
        d = sqrt(1 - h * h)
      const r = k === 0 ? pick(67, 72) : k === 1 ? pick(28, 65) : pick(7, 25)
      layer.push([
        d * cos(a) * r,
        h * r,
        d * sin(a) * r,
        pick(0.15, 0.54),
        pick(0.21, 0.84),
        TAU * rnd(),
      ])
    }
    shells.push(layer)
  }
  // Each orbit has an independent plane, speed, broken trace and streams of specks.
  const build = (r, tilt, angle, speed, kind, count, arcCount) => {
    const grains = [],
      arcs = []
    for (let i = 0; i < arcCount; i++)
      arcs.push([
        rnd() * TAU,
        pick(0.1, kind === 2 ? 1.45 : 0.92),
        pick(0.12, 0.47),
        pick(0.095, 0.26),
      ])
    for (let i = 0; i < count; i++) {
      const a = arcs[i % arcs.length],
        q = rnd(),
        jitter = rnd() < 0.8 ? 0.9 : 3.6
      grains.push([
        a[0] + q * a[1],
        pick(-jitter, jitter),
        pick(-jitter, jitter),
        pick(0.15, 0.54),
        pick(0.35, 0.99),
        rnd() * TAU,
      ])
    }
    paths.push({ r, tilt, angle, speed, kind, grains, arcs })
  }
  for (let i = 0; i < 8; i++) {
    build(
      pick(63, 78),
      i < 3 ? pick(0.25, 0.74) : pick(0.94, 1.52),
      pick(-PI, PI),
      pick(0.14, 0.44) * (i % 2 ? 1 : -1),
      0,
      54,
      4,
    )
  }
  for (let i = 0; i < 4; i++)
    build(pick(33, 59), pick(0.36, 1.46), pick(-PI, PI), pick(-0.56, 0.53), 1, 39, 3)
  for (let i = 0; i < 4; i++)
    build(
      pick(8, 25),
      pick(0.21, 1.47),
      pick(-PI, PI),
      pick(0.58, 1.12) * (i % 2 ? 1 : -1),
      2,
      27,
      3,
    )
  for (let i = 0; i < 2; i++)
    build(86 + i * 3, 0.56 + i * 0.1, -0.82, 0.12 * (i === 1 ? -1 : 1), 3, 50, 3)
  for (let i = 0; i < 26; i++) {
    let a = (i * TAU) / 26
    needles.push({
      a,
      len: pick(6, 21),
      lift: pick(-2, 2),
      shine: pick(0.4, 0.96),
      phase: rnd() * TAU,
      span: pick(0.025, 0.145),
    })
  }
  return { shells, paths, needles }
})()
const fluxSprites = new Map()

function moteSprite(kind, light) {
  let key = kind + (light ? 10 : 0)
  if (fluxSprites.has(key)) return fluxSprites.get(key)
  const el = document.createElement('canvas')
  el.width = el.height = 48
  const ctx = el.getContext('2d'),
    f = ctx.createRadialGradient(24, 24, 0, 24, 24, 24)
  const colors = light
    ? [
        ['#754321', '#a5510c', '#b86a1d55', '#b86a1d18', '#b86a1d00'],
        ['#6c3004', '#aa4600', '#d4732044', '#dd943415', '#d4752200'],
        ['#251c12', '#704124', '#cd701731', '#ed922011', '#ca760000'],
      ]
    : [
        ['#fff3af', '#ffa623', '#ff7c063b', '#f9730310', '#eb660000'],
        ['#ffffdc', '#ffdd79', '#ff9a164b', '#ff790416', '#f9750000'],
        ['#ffffff', '#fffacc', '#ffb33074', '#ff89041d', '#ff830000'],
      ]
  ;[0, 0.135, 0.235, 0.51, 1].forEach((stop, i) => f.addColorStop(stop, colors[kind][i]))
  ctx.fillStyle = f
  ctx.fillRect(0, 0, 48, 48)
  fluxSprites.set(key, el)
  return el
}

/** Draw one complete frame on a dedicated transparent canvas. Times are in seconds. */
export function drawAvatar(canvas, options) {
  const {
    name,
    variant = 'Original',
    state = 'idle',
    light = false,
    thumbnail = false,
    reducedMotion = false,
  } = options
  const index = flatDesigns.indexOf(name),
    style = avatarVariants.indexOf(variant)
  if ((index < 0 && name !== 'Jarvis') || style < 0) throw new RangeError('Unknown avatar or variant')
  const c = canvas.getContext('2d')
  if (!c) throw new Error('Canvas 2D context unavailable')
  const width = canvas.width,
    height = canvas.height,
    w = min(width, height)
  if (!w) return
  const t = reducedMotion ? 0.63 : max(0, finite(options.seconds))
  const s = +(state === 'speaking'),
    h = +(state === 'thinking'),
    l = +(state === 'listening')
  const slow = reducedMotion
    ? 0.51
    : finite(options.slowTime, t * (s ? 1.04 : h ? 1.38 : l ? 0.81 : 0.64))
  const phaseGem = reducedMotion ? 0.8 : finite(options.prismAngle, 0.8 + t * (h ? 1.4 : 0.35))
  const g = s * (reducedMotion ? 0.4 : min(1, max(0, finite(options.level))))
  const yaw = reducedMotion || thumbnail ? 0 : finite(options.yaw)
  const pitch = reducedMotion || thumbnail ? 0 : finite(options.pitch)
  const heroWidth = max(1, finite(options.cssSize, canvas.clientWidth || w))
  const paper = light ? '#f6f7f9' : '#111317',
    pen = light ? '#1c252f' : '#edf1f6'
  const mid = light ? '#697684' : '#87929f',
    low = light ? '#a1abb6' : '#46505b'
  const px = thumbnail ? max(2.18, 222 / heroWidth) : 1.1
  const accent = (
    light
      ? ['#398889', '#988dc1', '#728bb2', '#437999', '#579199']
      : ['#9ecbc7', '#b4a6d4', '#99b6d9', '#a7c6da', '#9dbbc0']
  )[index]
  c.save()
  try {
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, width, height)
    c.translate(width / 2, height / 2)
    const size = name === 'Jarvis' ? (style === 0 ? 226 : 206) : thumbnail ? 210 : 244
    c.scale(w / size, w / size)
    // Project the flat designs on a plane in front of the pivot. Jarvis already
    // rotates its particles in 3D, so keep its outer sparks near the center.
    if (yaw || pitch) {
      const x = sin(yaw), y = sin(pitch)
      if (name === 'Jarvis') c.translate(12 * x, 12 * y)
      else c.transform(cos(yaw), x * y, 0, cos(pitch), 36 * x, 30 * y)
    }
    c.lineCap = c.lineJoin = 'round'
    if (name === 'Jarvis') flux(style, !thumbnail, size)
    else if (style === 0) [ring, prism, stack, tide, ink][index]()
    else if (style === 1) reduced(index)
    else outline(index)
  } finally {
    c.restore()
  }
  function grad(start, ...colors) {
    colors.forEach((v, i) => start.addColorStop(i / (colors.length - 1), v))
    return start
  }
  function linear(x, y, a, b, ...colors) {
    return grad(c.createLinearGradient(x, y, a, b), ...colors)
  }
  function radial(x, y, r, ...colors) {
    return grad(c.createRadialGradient(x, y, 0, x, y, r), ...colors)
  }
  function paint(fill, line, w = 1) {
    if (fill) {
      c.fillStyle = fill
      c.fill()
    }
    if (line) {
      c.lineWidth = w
      c.strokeStyle = line
      c.stroke()
    }
  }
  function dot(x, y, r, f, stroke, w = 1) {
    c.beginPath()
    c.arc(x, y, r, 0, TAU)
    paint(f, stroke, w)
  }
  function oval(x, y, a, b, f, rot = 0, stroke, w = 1) {
    c.beginPath()
    c.ellipse(x, y, a, b, rot, 0, TAU)
    paint(f, stroke, w)
  }
  function path(p, f, line, w = 1) {
    let a = new Path2D(p)
    if (f) {
      c.fillStyle = f
      c.fill(a)
    }
    if (line) {
      c.lineWidth = w
      c.strokeStyle = line
      c.stroke(a)
    }
  }
  function line(pts, col, w = 1, fill) {
    c.beginPath()
    pts.forEach(([x, y], j) => (j ? c.lineTo(x, y) : c.moveTo(x, y)))
    if (fill) c.closePath()
    paint(fill, col, w)
  }
  function halo(x, y, r, color, amount = 0.4) {
    c.save()
    c.globalAlpha *= amount
    dot(x, y, r, radial(x, y, r, color, color + '00'))
    c.restore()
  }
  function star(x, y, r, f) {
    c.save()
    c.translate(x, y)
    c.scale(r, r)
    path('M0 -1Q.12 -.1 .76 0Q.1 .13 0 1Q-.12 .11 -.76 0Q-.1 -.1 0 -1', f)
    c.restore()
  }
  function around(n, cb, phase = 0) {
    for (let i = 0; i < n; i++) {
      c.save()
      c.rotate((i * TAU) / n + phase)
      cb(i)
      c.restore()
    }
  }
  function ring() {
    const k = s ? 1.08 + g * 0.56 : 1 + 0.12 * sin((t * TAU) / 4.6)
    const spin = thumbnail || reducedMotion ? 0 : slow
    dot(0, 0, 87, '#071822', '#2e5362')
    c.save()
    for (let [r, w, col, d, a] of [
      [80, 1.5, '#37848e', [1, 7.38], 0],
      [71, 2.1, '#63e0d7', [83, 9, 7, 12.5], -1.22 + spin * .65],
      [61, 7, '#34515e', [], 0],
      [61, 6 + 3 * g, s ? '#8ef9ef' : '#68b7b6', [48, 13, 9, 26], -1.13 - spin * .44],
      [40, 1.2, '#33717a', [2, 5], 0],
    ]) {
      c.save()
      c.rotate(a)
      c.setLineDash(d)
      dot(0, 0, r, null, col, w)
      c.restore()
    }
    c.restore()
    halo(0, 0, 37 * k, '#50f7e6', .38 + .17 * sin(spin * 2))
    dot(0, 0, 21 * k, '#153d47', '#59cec5')
    dot(0, 0, 9 * k, '#b9fff5')
  }

  function prism() {
    let gap = 2 + 8 * l + g * 16 + h * 7,
      angle = phaseGem + yaw
    c.translate(0, sin(t * 1.5) * 3)
    halo(0, 0, 90, '#8644fe', 0.4 + g * 0.45)
    for (let v of [1, -1]) {
      let a = angle * (h ? v : 1),
        P = (i) => [58 * cos(a + (i * TAU) / 6), v * (gap + 12 + 12 * sin(a + (i * TAU) / 6))]
      for (let i = 0; i < 6; i++) {
        let u = a + ((i + 0.5) * TAU) / 6
        if (sin(u) < 0) continue
        let k = cos(u),
          bright = 60 + 20 * k + g * 15
        line(
          [P(i), P(i + 1), [0, v * (gap + 69)]],
          '#eadbffb0',
          0.85,
          linear(
            0,
            v * gap,
            25,
            v * (gap + 70),
            'hsl(' + (252 - 29 * k) + ' 95% ' + bright + '%)',
            v > 0 ? '#5a35a3' : '#dacdfa',
          ),
        )
      }
      line(
        Array.from({ length: 6 }, (_, i) => P(i)),
        '#e9e0ff',
        1.3,
        v > 0 ? '#b497fe' : '#724ada',
      )
    }
    halo(0, 0, 48, '#e7dfff', 0.6)
    star(0, 0, 8 + g * 14, '#fff')
    star(55, -48, 5 + 2 * sin(t * 2), '#f7ebff')
    star(-54, 45, 4 + sin(t * 2), '#e2ccff')
  }

  function stack() {
    c.translate(0, -2)
    let z = 29 + 12 * l + 15 * g
    for (let i = 1; i >= -1; i--) {
      let y = i * z + sin(1.65 * t + i) * 2,
        x = h ? 17 * sin(t * 3 + i * 1.9) : 0
      c.save()
      c.translate(x, y)
      path(
        'M-63 0L0 29L63 0V10L0 40L-63 10Z',
        linear(-63, 5, 63, 5, '#70c6ff', '#2e63dc', '#153570'),
        '#8acfff',
        1,
      )
      path(
        'M-63 0L0 -29L63 0L0 30Z',
        linear(-51, -12, 54, 12, '#9fe8ffc9', '#447debdc', '#3352d0'),
        '#c5eeff',
        1.8,
      )
      path('M-46 0L0 -21L46 0L0 21Z', null, '#bde8ff88', 1)
      if (i === -1) {
        path('M-17 0L0 -8L17 0L0 8Z', '#d1fbff')
        halo(0, 0, 26, '#8bf5ff', 0.8)
      }
      for (let j = 0; j < 3; j++) dot(-55 + j * 6, 9 + j * 2.8, 1.25, '#ccfcff')
      c.restore()
    }
  }

  function tide() {
    let f = linear(-94, 0, 94, 0, '#50f4e7', '#75d8ff', '#ac94ff', '#ff99da')
    for (let j = -12; j <= 12; j++) {
      let pts = []
      for (let i = -90; i <= 90; i += 2) {
        let v = i / 90,
          b = cos((PI * v) / 2),
          amp = 32 + g * 39
        let y = amp * sin(4.6 * v - t * 2.5 + j * 0.13) * b + j * (1 + 0.4 * sin(v * 4 - t)) * b
        if (l) y = sin(v * 9 - t * 0.8 + j * 0.17) * (54 + 4 * sin(t * 2)) * pow(b, 5) + j * b
        if (h) y = sin(v * 7 - t * 3 + j * 0.2) * 34 * b + cos(t * 3 + v * 3) * 12 * b
        pts.push([i, y])
      }
      c.save()
      c.globalAlpha = 0.24 + abs(j) / 24
      line(pts, f, j % 6 ? 1.1 : 2.1)
      c.restore()
    }
    for (let v of [-1, 1]) {
      halo(90 * v, 0, 11, '#b1f7ff', 0.45)
      dot(v * 90, 0, 2.2, '#e1faff')
    }
  }

  function ink() {
    const form = (scale, offset) => {
      let pts = []
      for (let j = 0; j <= 130; j++) {
        let a = (j * TAU) / 130,
          x = cos(a),
          y = sin(a)
        let r =
          scale *
          (60 +
            7 * sin(a * 2 + 1.38 * t + offset) +
            ((h ? 13 : 5) + g * 7) * sin(3 * a - t * (h ? 2.9 : 0.91)) +
            g * 9 * cos(5 * a + t * 2) +
            l * 19 * pow(max(0, -y), 12))
        pts.push([r * x, r * y])
      }
      return pts
    }
    halo(0, 0, 92, '#62b4f2', 0.36)
    let f = linear(-32, -58, 44, 59, '#c8ffdf', '#2ae5d2', '#266096', '#332078', '#ee8ecf')
    let edge = linear(-50, -50, 53, 45, '#ffffff', '#9afff5', '#8690ff', '#ffd1f5')
    line(form(1, 0), edge, 2.5, f)
    c.save()
    c.clip()
    for (let j = 0; j <= 22; j++) {
      c.globalAlpha = 0.1 + j * 0.009
      line(form(0.63 + 0.016 * j, j * 0.12), edge, 1.4)
    }
    c.globalAlpha = 0.7
    halo(27, 38, 46, '#ffaaef', 0.74)
    halo(-32, -22, 42, '#9ffff0', 0.6)
    c.restore()
    c.save()
    c.rotate(sin(1.65 * t) * 0.23)
    oval(-24, -34, 14, 5, '#edfffcbe', -0.58)
    dot(-7, -45, 3, '#fefffd')
    c.restore()
  }

  function arc(r, a, b, color, w = px, x = 0, y = 0) {
    c.beginPath()
    c.arc(x, y, r, a, b)
    paint(null, color, w)
  }
  function curve(fn, n, color, w = px, fill = null, closed = false) {
    c.beginPath()
    for (let i = 0; i <= n; i++) {
      const [x, y] = fn(i / n)
      i ? c.lineTo(x, y) : c.moveTo(x, y)
    }
    if (closed) c.closePath()
    paint(fill, color, w)
  }
  function wave(p, a, b, cycles = 1.35) {
    let u = p * 2 - 1
    return [-85 + 170 * p, a * pow(max(0, cos((u * PI) / 2)), 1.65) * sin(u * PI * cycles - b)]
  }
  function blob(a, r, k = 1, phase = 0) {
    let d =
      r +
      k *
        ((5 + g * 6) * sin(3 * a - slow * 0.62 + phase) +
          4.1 * cos(2 * a + slow * 0.52 + phase) +
          g * 4 * sin(5 * a + phase + slow * 0.8) +
          10 * l * pow(max(0, -sin(a)), 8))
    return [d * cos(a), d * sin(a)]
  }
  function reduced(i) {
    let a = slow * 0.7,
      pulse = sin(a),
      y = l * 6 + h * 3 + g * 10
    if (i === 0) {
      dot(0, 0, 73, null, low, 2.4)
      for (let j = 0; j < 3; j++) {
        let d = (j * TAU) / 3 - 0.88 + slow * (h ? .87 : .53)
        arc(59, d, d + 1.67 + 0.18 * g, j === 0 ? pen : accent, 5 + g * 2)
      }
      dot(0, 0, 18 + y * 0.8 + pulse * 1.4, accent)
      return
    }
    if (i === 1) {
      let d = 5 + y,
        turn = sin(a) * 10
      for (let v of [-1, 1]) {
        let x = turn * v,
          top = [0, v * (d + 64)],
          waist = [x, v * (d + 11)]
        line([[-50, v * d], top, waist], null, 0, v === 1 ? mid : pen)
        line([waist, top, [50, v * d]], null, 0, v === 1 ? accent : mid)
      }
      return
    }
    if (i === 2) {
      for (let j = 1; j >= -1; j--) {
        let b = j * (29 + y) + 1.8 * sin(a + j),
          x = h ? sin(2 * slow + j * 1.9) * 10 : 0
        line(
          [
            [x - 62, b],
            [x, b - 26],
            [x + 62, b],
            [x, b + 26],
          ],
          paper,
          3,
          [pen, accent, mid][j + 1],
        )
      }
      return
    }
    if (i === 3) {
      let amp = 13 + g * 36 + l * 22 + 9 * h
      for (let j = -2; j <= 2; j++) {
        curve(
          (p) => wave(p, amp, a * 2 + j * 0.56, h ? 1.8 : 1.3),
          84,
          j === 0 ? pen : abs(j) === 1 ? accent : mid,
          3.1,
        )
      }
      return
    }
    curve(
      (p) => blob(TAU * p, 61, 1.08),
      104,
      null,
      0,
      linear(-45, -57, 55, 57, pen, accent, mid),
      true,
    )
  }
  function outline(i) {
    let y = g * 15 + 6 * l + 3 * h,
      b = sin(slow) * 1.7
    if (i === 0) {
      dot(0, 0, 65, null, mid, px)
      around(2, () => arc(53, -0.95 - g * 0.32, 1.23, pen, px * 1.28), h ? slow : .6 + slow * .62)
      dot(0, 0, 18 + y + b, null, pen, px)
    } else if (i === 1) {
      let q = 5 + y * 0.65,
        x = 17 * sin(slow * 0.44)
      for (let v of [-1, 1]) {
        let m = [0, v * (q + 60)],
          f = [x * v, v * (q + 13)],
          e = [-51, v * q],
          u = [51, v * q]
        line([e, u], mid, px * 0.88)
        line([m, f], mid, px * 0.88)
        line([m, e, f, u, m], pen, px)
      }
    } else if (i === 2) {
      for (let j = -1; j <= 1; j++) {
        let z = (31 + y * 0.72) * j,
          x = h ? 7 * sin(slow * 2 + j) : 0
        line(
          [
            [x - 63, z],
            [x, z - 23],
            [x + 63, z],
            [x, z + 23],
            [x - 63, z],
          ],
          j ? mid : pen,
          px,
        )
      }
    } else if (i === 3) {
      for (let j = -1; j <= 1; j++)
        curve(
          (p) => wave(p, 14 + g * 31 + 12 * l, 0.98 * slow + j * 1.04, h ? 1.85 : 1.24),
          96,
          j ? mid : pen,
          px,
        )
    } else {
      for (let j = 0; j < 3; j++)
        curve((p) => blob(TAU * p, 65 - j * 10, 1, 0.76 * j), 100, j ? mid : pen, px, null, true)
    }
  }

  function flux(j, large, extent) {
    const zt = slow,
      voice = g
    const detail = j === 0,
      quiet = j === 1
    const smallScreen = large ? min(1, heroWidth / 440) : 0.34
    // Fewer, slightly larger lights preserve the silhouette at phone sizes.
    const pointScale = large ? 1.32 / sqrt(max(0.46, smallScreen)) : 2.6
    const angle = zt * 0.21 + yaw,
      tilt = -0.14 + sin(zt * 0.25) * 0.19 + pitch
    const cY = cos(angle),
      sY = sin(angle),
      cX = cos(tilt),
      sX = sin(tilt)
    const breath = sin(zt * 1.27),
      expansion = 1 + 0.014 * breath + voice * 0.058 - l * 0.034
    const gold = light ? '#a75a0f' : '#ffab38',
      amber = light ? '#974812' : '#ff8313',
      warm = light ? '#783803' : '#ffdd89'
    const sparkle = detail ? [0, 1, 2].map((kind) => moteSprite(kind, light)) : []
    // Only additive lights can be composited out of order with the orbit lines.
    const particles = detail && large && !light && !reducedMotion
      ? options.beginParticles?.(sparkle, w, extent) : null
    const all = large ? 1 : 3
    let X, Y, Z
    function project(x, y, z, ca = cY, sa = sY) {
      let u = x * ca + z * sa,
        v = z * ca - x * sa
      Z = v * cX + y * sX
      let k = (expansion * 440) / (440 - Z)
      X = k * u
      Y = k * (y * cX - v * sX)
    }
    function mote(x, y, z, size, energy, kind = 0) {
      let alpha = min(1, max(0.025, energy * (0.79 + z * 0.0048)))
      let r = size * (1 + z * 0.0024) * pointScale * (light ? 4.5 : 4.84)
      if (particles) return particles.add(x, y, r, alpha, kind)
      c.globalAlpha = alpha
      c.drawImage(sparkle[kind], x - r, y - r, r * 2, r * 2)
    }
    function segment(x, y, U, V, color, alpha, weight) {
      c.globalAlpha = min(1, max(0.01, alpha))
      c.beginPath()
      c.moveTo(x, y)
      c.lineTo(U, V)
      paint(null, color, weight)
    }
    function mist(radius, strength, color) {
      c.globalAlpha = strength
      dot(0, 0, radius, radial(0, 0, radius, color, color + '00'))
    }
    c.save()
    if (!light) c.globalCompositeOperation = 'lighter'
    if (j === 2) {
      for (let q = 0; q < 5; q++) {
        const phase = zt * (q % 2 ? 0.53 : -0.38) + q * 1.92,
          inc = 0.65 + q * 0.18,
          rot = q * 1.26 + yaw * 0.32
        const camera = yaw + 0.22 * sin(zt * 0.42)
        for (let i = 0; i < 64; i++) {
          const a = phase + (i / 64) * TAU
          const r = 65 + voice * (5 + 4 * sin(3 * a - 2 * zt)) + l * 5 + breath * 1.6
          const x = r * cos(a),
            y = r * sin(a) * cos(inc),
            z = r * sin(a) * sin(inc)
          project(
            x * cos(rot) - y * sin(rot),
            x * sin(rot) + y * cos(rot),
            z,
            cos(camera),
            sin(camera),
          )
          const b = 0.5 + 0.5 * cos(a * 2 - 2.2 * zt - q)
          c.globalAlpha = min(1, (0.58 + 0.32 * b + 0.005 * Z) * 0.83)
          const radius = (0.58 + b * 0.42 + Z * 0.004) * (large ? 1 : 1.64) * 0.79
          dot(X, Y, max(0.2, radius), warm)
        }
      }
      c.restore()
      return
    }
    if (detail) {
      mist(103, 0.065 + voice * 0.018, amber)
      mist(42, 0.12 + voice * 0.085, gold)
    }
    for (let k = 0; k < (detail ? 3 : 1); k++) {
      let layer = fluxData.shells[k],
        spin = angle + zt * (k === 0 ? 0.03 : k === 1 ? -0.46 : 0.77),
        ca = cos(spin),
        sa = sin(spin)
      for (let n = 0; n < layer.length; n += all) {
        let [x, y, z, size, glow, offset] = layer[n]
        let f = sin(offset + zt * 1.86),
          ripple = sin(y * 0.128 - zt * 1.42 + offset * 0.2)
        let e = 1 + 0.035 * ripple + voice * 0.1 * sin(zt * 1.37 + z * 0.089) + 0.015 * f
        if (l) e -= 0.06 * (0.5 + 0.5 * cos(zt * 2 + offset))
        project(x * e, y * e, z * e, ca, sa)
        if (quiet) {
          let hot = sin(0.1 * Y + zt * 1.71)
          c.globalAlpha = max(0.12, min(1, 0.56 + Z * 0.005 + hot * 0.15 + voice * 0.17))
          dot(
            X,
            Y,
            max(0.24, size * (1.77 + 0.005 * Z + 0.36 * hot) * pointScale),
            light ? '#9b5715' : '#ffd690',
          )
        } else
          mote(
            X,
            Y,
            Z,
            size * (1.08 + 0.17 * f),
            glow * (0.86 + 0.2 * f + voice * 0.46),
            k === 2 ? 1 : 0,
          )
      }
    }
    if (quiet) {
      c.restore()
      return
    }
    // Project the moving tracks to the same camera as the point clouds.
    for (let k = 0; k < fluxData.paths.length; k++) {
      const { r, tilt, angle: node, speed, kind, grains, arcs } = fluxData.paths[k]
      if (!large && k % 2 === 1) continue
      const omega = node + zt * (kind === 3 ? 0.08 : 0.052) * (k % 2 ? 1 : -1)
      const ci = cos(tilt),
        si = sin(tilt),
        cn = cos(omega),
        sn = sin(omega)
      const a0 = zt * speed,
        rad = r * (1 + (kind === 2 ? 0.27 : 0.032) * voice + 0.022 * sin(zt * 1.5 + k))
      const gain = kind === 2 ? 1.25 : kind === 3 ? 0.86 : 1
      function onTrack(a, dr = 0, dz = 0) {
        const u = cos(a) * (rad + dr),
          v = sin(a) * (rad + dr),
          w = v * ci - dz * si
        project(u * cn - w * sn, u * sn + w * cn, v * si + dz * ci)
      }
      for (let m = 0; m < arcs.length; m++) {
        const [start, span, opacity, weight] = arcs[m]
        let count = Math.ceil(span * rad * 0.3) + 2,
          depth = 0
        c.beginPath()
        for (let n = 0; n <= count; n++) {
          onTrack(start + a0 + (n * span) / count)
          if (!n) c.moveTo(X, Y)
          else c.lineTo(X, Y)
          depth += Z
        }
        c.globalAlpha = min(
          1,
          opacity * gain * (1.22 + (depth / (count + 1)) * 0.008 + voice * 0.27),
        )
        paint(null, m % 2 ? amber : gold, weight * (large ? 1.2 : 1.75))
        if (large && kind === 1 && m === 0) {
          onTrack(start + a0)
          let a = X,
            b = Y
          onTrack(start + a0, min(0.6 * rad, 80 - rad))
          segment(a, b, X, Y, amber, 0.29, 0.15)
          segment(a * 0.4, b * 0.4, a, b, gold, 0.26, 0.18)
        }
        if (m === 0 || m === 3) {
          onTrack(start + a0 + span * (0.5 + 0.5 * sin(zt * 1.38 + k + m)))
          mote(X, Y, Z, 0.77 + 0.19 * sin(zt * 3 + k + m), 0.87, 2)
        }
      }
      for (let n = 0; n < grains.length; n += all) {
        const [a, dr, dz, size, energy, offset] = grains[n]
        const wave = sin(offset + zt * 2.17)
        onTrack(a + a0 + 0.032 * wave, dr * (1 + voice) + wave * 0.32, dz)
        mote(
          X,
          Y,
          Z,
          size * (1.15 + 0.19 * wave),
          energy * (0.88 + 0.28 * wave + 0.28 * voice) * gain,
          n % 7 === 0 ? 2 : 1,
        )
      }
    }
    // Short radial traces break up the perimeter. Moving sparks run along each trace.
    for (let k = 0; k < fluxData.needles.length; k += large ? 1 : 2) {
      const { a, len, lift, shine, phase, span } = fluxData.needles[k]
      const A = a + zt * 0.117,
        off = -0.14 + sin(0.38 * zt) * 0.15
      const wave = 0.5 + 0.5 * sin(zt * 2.2 + phase)
      let outer = 74 + len + 3 * wave + voice * 3
      function ray(d, b = A) {
        let x = d * cos(b),
          y = d * sin(b) * 0.91
        project(
          x * cos(off) - y * sin(off),
          x * sin(off) + y * cos(off),
          d * sin(b) * 0.414 + lift,
          cos(yaw - 0.32),
          sin(yaw - 0.32),
        )
      }
      ray(70)
      let u = X,
        v = Y
      ray(outer)
      let U = X,
        V = Y
      let power = shine * (0.68 + 0.005 * Z + 0.3 * wave)
      segment(u, v, U, V, gold, power * 0.73, 0.24)
      if (large && k % 3 !== 0) {
        ray(67 - 0.84 * len)
        segment(X, Y, u, v, amber, power * 0.52, 0.23)
        if (k % 3 === 1) {
          let x = X,
            y = Y
          ray(67 - 0.84 * len, A + span)
          segment(x, y, X, Y, gold, power * 0.45, 0.2)
          mote(x, y, Z, 0.41, power, 1)
        }
      }
      ray(outer, A + span)
      segment(U, V, X, Y, amber, power * 0.76, 0.27)
      mote(U, V, Z, 0.47 + 0.29 * wave, power, 1)
      let f = (zt * 0.59 + phase) % 1
      if (l) f = 1 - f
      for (let m = 0; m < 3; m++) {
        let q = (f + 0.972 * m) % 1
        mote(u + (U - u) * q, v + (V - v) * q, Z, 0.49 - m * 0.055, power * (1 - m * 0.13), 1)
      }
    }
    // Hot center with asymmetric spirals and a faint horizontal lens streak.
    let glow = 1 + voice * 0.45
    mist(24 * glow, 0.27 * glow, gold)
    mist(11 * glow, 0.41 * glow, warm)
    for (let n = 0; n < 3; n++) {
      let b = zt * (n === 1 ? -0.98 : 0.84) + (TAU * n) / 3
      for (let i = 0; i < 58; i += large ? 1 : 2) {
        let q = i / 58,
          a = b + q * 5.3,
          d = (3.3 + q * q * 31) * glow
        let X = d * cos(a),
          Y = d * sin(a) * 0.8
        mote(X, Y, 0, 0.21 + 0.29 * (1 - q), 0.81 - 0.56 * q, 2)
      }
    }
    c.globalAlpha = 0.58
    const streak = linear(-52, 0, 52, 0, amber + '00', warm + '55', warm, warm + '55', amber + '00')
    oval(0, 0, 52, 0.34 + 0.24 * voice, streak)
    c.globalAlpha = 0.82
    dot(0, 0, 2.3 + voice * 1.27, radial(0, 0, 4, warm, amber + '00'))
    if (particles) {
      c.globalAlpha = 1
      particles.draw(c)
    }
    c.restore()
  }
}
