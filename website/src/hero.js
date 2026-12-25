function damp(value, target, dt, seconds) {
  return target + (value - target) * Math.exp(-dt / seconds)
}
function orientation(alpha, beta, gamma) {
  const half = Math.PI / 360
  const a = alpha * half,
    b = beta * half,
    g = gamma * half
  const ca = Math.cos(a),
    cb = Math.cos(b),
    cg = Math.cos(g)
  const sa = Math.sin(a),
    sb = Math.sin(b),
    sg = Math.sin(g)
  return {
    x: ca * sb * cg - sa * cb * sg,
    y: ca * cb * sg + sa * sb * cg,
    z: sa * cb * cg + ca * sb * sg,
    w: ca * cb * cg - sa * sb * sg,
  }
}

function response(value) {
  // Ignore half a degree of tremor. Most of the travel fits a 15° tilt.
  return Math.sign(value) * Math.tanh(Math.max(0, Math.abs(value) - 0.009) / 0.2)
}

class Parallax {
  x = 0
  y = 0
  targetX = 0
  targetY = 0
  neutral
  angle = 0
  last = -Infinity

  reset() {
    this.neutral = undefined
    this.x = this.y = this.targetX = this.targetY = 0
  }

  sample(q, angle, now) {
    const norm = Math.hypot(q.x, q.y, q.z, q.w)
    if (!(norm > 0.99 && norm < 1.01) || !Number.isFinite(angle)) return
    const dt = (now - this.last) / 1000
    this.last = now
    const n = this.neutral
    const dot = n && n.w * q.w + n.x * q.x + n.y * q.y + n.z * q.z
    // Re-center after an interruption, a screen rotation or picking up a flat phone.
    if (!n || dt > 0.4 || angle !== this.angle || Math.abs(dot) < 0.9) {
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
    const radians = (angle * Math.PI) / 180
    const c = Math.cos(radians),
      s = Math.sin(radians)
    this.targetX = response(roll * c + pitch * s - twist * 0.45)
    this.targetY = response(pitch * c - roll * s)

    // Slowly follow changes in grip and correct unreferenced gyro drift.
    const weight = 1 - Math.exp(-dt / 12)
    for (const axis of ['x', 'y', 'z', 'w']) n[axis] += (sign * q[axis] - n[axis]) * weight
    const length = Math.hypot(n.x, n.y, n.z, n.w)
    n.x /= length
    n.y /= length
    n.z /= length
    n.w /= length
  }

  update(dt, now) {
    const stale = now - this.last > 400
    this.x = damp(this.x, stale ? 0 : this.targetX, dt, 0.1)
    this.y = damp(this.y, stale ? 0 : this.targetY, dt, 0.12)
  }
}

const poster = document.querySelector('.poster')
const get = (selector) => poster.querySelector(selector)
const buttons = [...poster.querySelectorAll('[data-select]')]
const tiltButton = get('.tilt')
const notice = get('.notice')
const preference = matchMedia('(prefers-reduced-motion: reduce)')
const sensor = new Parallax()
const supportsTilt =
  !!window.DeviceOrientationEvent &&
  (navigator.maxTouchPoints > 0 || matchMedia('(any-pointer: coarse)').matches || 'ontouchstart' in window)
let choice = document.body.dataset.skin === 'moonrise' ? 'ren' : 'hiyori'
let visible = true
let enabled = !preference.matches && !navigator.connection?.saveData
let running = false
let tilt = false
let frame = 0,
  lastTime = 0,
  waiting = 0,
  dismiss = 0
let pointerX = 0,
  pointerY = 0,
  x = 0,
  y = 0
let recentSensor = -Infinity
let touch
let activePortrait
const clamp = (n) => Math.max(-1, Math.min(1, n))

// The project exports transparent eight-second loops rendered from the actual models.
// Keep the still underneath until the corresponding animation decodes successfully.
function playPortrait() {
  const next = running ? get('[data-person="' + choice + '"]') : null
  if (next === activePortrait) return
  if (activePortrait) {
    activePortrait.classList.remove('playing')
    activePortrait.querySelector('.loop')?.remove()
  }
  activePortrait = next
  if (!next) return
  const base = next.querySelector('img')
  const loop = new Image()
  loop.className = 'figure loop'
  loop.alt = base.alt
  loop.onload = () => {
    if (loop.parentElement === next && loop.naturalWidth) next.classList.add('playing')
  }
  loop.onerror = () => loop.remove()
  next.append(loop)
  loop.src = base.dataset.loop
}

// Keep the constellation in the same position when a visitor switches back.
function drawStars() {
  let seed = 1025712414
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const sky = get('.cosmos')
  for (let i = 0; i < 116; i++) {
    const star = document.createElement('i')
    if (i % 12 === 0) star.className = 'north'
    star.style.setProperty('--x', (40 + 60 * random()).toFixed(2) + '%')
    star.style.setProperty('--y', (6 + 76 * random()).toFixed(2) + '%')
    star.style.setProperty('--d', (-7 * random()).toFixed(2) + 's')
    star.style.setProperty('--r', (0.07 + 0.19 * random()).toFixed(2) + 'cqw')
    sky.append(star)
  }
}
drawStars()

function updateIdentity() {
  const title = choice === 'ren' ? 'Open Husbando' : 'OpenWaifu'
  document.title = title
  for (const label of document.querySelectorAll('[data-brand]')) label.textContent = title
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.select === choice)
}
updateIdentity()

// An interrupted switch always settles on the last chosen character first.
let finishSwitch = () => {}
function select(name) {
  if (name === choice) return
  finishSwitch()
  const ren = name === 'ren'
  const sign = ren ? 1 : -1
  const identity = document.body
  const outgoing = get('[data-person="' + choice + '"]')
  const incoming = get('[data-person="' + name + '"]')
  const oldSky = get('[data-sky="' + identity.dataset.skin + '"]')
  const oldWord = get('[data-title="' + choice + '"]')
  const newWord = get('[data-title="' + name + '"]')
  const oldButton = get('[data-select="' + choice + '"]')
  const newButton = get('[data-select="' + name + '"]')
  const dist = oldButton.offsetLeft - newButton.offsetLeft
  choice = name
  identity.dataset.skin = ren ? 'moonrise' : 'carbon'
  const newSky = get('[data-sky="' + identity.dataset.skin + '"]')
  updateIdentity()
  // Retain the outgoing live frame until the portrait has faded.
  activePortrait = null
  playPortrait()
  poster.dispatchEvent(new CustomEvent('companion', { detail: name }))

  const moves = []
  const tween = (element, frames, duration, easing = 'cubic-bezier(.4,0,.16,1)') => {
    moves.push(element.animate(frames, { duration, easing, fill: 'both' }))
  }
  const finish = () => {
    for (const move of moves) move.cancel()
    for (const layer of [oldSky, outgoing, oldWord]) layer.style.removeProperty('display')
    outgoing.classList.remove('playing')
    outgoing.querySelector('.loop')?.remove()
    finishSwitch = () => {}
  }
  if (!running || !poster.animate) return finish()
  finishSwitch = finish
  const t = 660
  for (const layer of [oldSky, outgoing, oldWord]) layer.style.display = 'block'
  tween(oldSky, [{ opacity: 1 }, { opacity: 0.52, offset: 0.45 }, { opacity: 0 }], t)
  tween(newSky, [{ opacity: 0 }, { opacity: 1 }], t)
  // The two faces never share the same frame. Only the backdrop blends.
  const exit = 'translateX(' + sign * 7 + '%) scale(.961)'
  const enter = 'translateX(' + -sign * 7 + '%) scale(.961)'
  tween(
    outgoing,
    [
      { opacity: 1, transform: 'none', easing: 'cubic-bezier(.5,0,.77,.55)' },
      { opacity: 0, transform: exit, offset: 0.399 },
      { opacity: 0, transform: exit },
    ],
    t,
    'linear',
  )
  tween(
    incoming,
    [
      { opacity: 0, transform: enter },
      { opacity: 0, transform: enter, offset: 0.4, easing: 'cubic-bezier(.13,.6,.14,1)' },
      { opacity: 1, transform: 'none' },
    ],
    t,
    'linear',
  )
  const glint = get('.bridge')
  tween(
    glint,
    [{ opacity: 0 }, { opacity: 0.96, offset: 0.31 }, { opacity: 1, offset: 0.47 }, { opacity: 0 }],
    t,
    'linear',
  )
  tween(
    get('.bridge i'),
    [{ rotate: sign * -98 + 'deg' }, { rotate: sign * 98 + 'deg' }],
    t,
    'cubic-bezier(.43,.02,.36,1)',
  )
  const disc = newSky.querySelector('.hand')
  if (disc) tween(disc, [{ rotate: sign * -38 + 'deg' }, { rotate: '0deg' }], t)
  // Keep OPEN registered while the second line travels through a fixed slot.
  // Preserve a solid cap underneath the new colour in either stacking order.
  const optical = [
    { opacity: 0 },
    { opacity: 0, offset: 0.13 },
    { opacity: 1, offset: 0.69 },
    { opacity: 1 },
  ]
  tween(
    (ren ? newWord : oldWord).querySelector('.cap'),
    ren ? optical : optical.map((x) => ({ ...x, opacity: 1 - x.opacity })),
    t,
    'linear',
  )
  tween(
    oldWord.querySelector('.motif'),
    [
      { opacity: 1, scale: 1 },
      { opacity: 0, scale: 0.4, offset: 0.39 },
      { opacity: 0, scale: 0.4 },
    ],
    t,
    'linear',
  )
  tween(
    newWord.querySelector('.motif'),
    [
      { opacity: 0, scale: 0.4 },
      { opacity: 0, scale: 0.4, offset: 0.37, easing: 'cubic-bezier(.14,.7,.22,1.32)' },
      { opacity: 1, scale: 1, offset: 0.84 },
      { opacity: 1, scale: 1 },
    ],
    t,
    'linear',
  )
  const exitY = '0 ' + sign * 109 + 'px'
  const entranceY = '0 ' + -sign * 109 + 'px'
  tween(
    oldWord.querySelector('.lower'),
    [
      { translate: '0 0', opacity: 1, easing: 'cubic-bezier(.56,.02,.84,.65)' },
      { translate: exitY, opacity: 0.1, offset: 0.432 },
      { translate: exitY, opacity: 0 },
    ],
    t,
    'linear',
  )
  tween(
    newWord.querySelector('.lower'),
    [
      { translate: entranceY, opacity: 0 },
      { translate: entranceY, opacity: 0.2, offset: 0.366, easing: 'cubic-bezier(.11,.68,.25,1)' },
      { translate: '0 0', opacity: 1, offset: 0.96 },
      { translate: '0 0', opacity: 1 },
    ],
    t,
    'linear',
  )
  tween(
    get('.flare'),
    [
      { opacity: 0, scale: '.1 1' },
      { opacity: 0.06, offset: 0.24 },
      { opacity: 0.93, scale: '1 1', offset: 0.402 },
      { opacity: 0, scale: '.9 1', offset: 0.6 },
      { opacity: 0 },
    ],
    t,
    'linear',
  )
  tween(
    get('.slide'),
    [
      {
        transform:
          'translateX(' + dist + 'px) scaleX(' + oldButton.offsetWidth / newButton.offsetWidth + ')',
      },
      { transform: 'none' },
    ],
    t * 0.8,
    'cubic-bezier(.46,0,.14,1)',
  )

  Promise.allSettled(moves.map((move) => move.finished)).then(() => {
    if (finishSwitch === finish) finish()
  })
}

for (const button of buttons) {
  button.addEventListener('click', () => select(button.dataset.select))
  button.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const next = buttons.find((b) => b !== button)
    next.focus()
    next.click()
  })
}

function paint(a, b) {
  const amount = Math.max(0, Math.min(1, (Math.hypot(a, b) - 0.06) / 0.84))
  poster.style.setProperty('--tx', a.toFixed(4))
  poster.style.setProperty('--ty', b.toFixed(4))
  poster.style.setProperty('--shine', (amount * amount * (3 - 2 * amount)).toFixed(4))
}

function step(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
  lastTime = now
  if (tilt) sensor.update(dt, now)
  const a = tilt ? sensor.x : damp(x, pointerX, dt, 0.1)
  const b = tilt ? sensor.y : damp(y, pointerY, dt, 0.12)
  if (Math.abs(a - x) + Math.abs(b - y) > 0.00005) paint(a, b)
  x = a
  y = b
  const moving = tilt ? now - recentSensor <= 400 : Math.abs(pointerX - x) + Math.abs(pointerY - y) > 0.0005
  frame =
    running && (moving || (tilt && Math.abs(x) + Math.abs(y) > 0.0005)) ? requestAnimationFrame(step) : 0
}
function wake() {
  if (!running || frame) return
  lastTime = performance.now() - 16
  frame = requestAnimationFrame(step)
}
function announce(message) {
  clearTimeout(dismiss)
  notice.textContent = message
  dismiss = setTimeout(() => {
    notice.textContent = ''
  }, 3400)
}
function sample(event) {
  const { alpha, beta, gamma } = event
  if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return
  clearTimeout(waiting)
  recentSensor = performance.now()
  sensor.sample(
    orientation(Number.isFinite(alpha) ? alpha : 0, beta, gamma),
    screen.orientation?.angle ?? window.orientation ?? 0,
    recentSensor,
  )
  wake()
}
function watch() {
  clearTimeout(waiting)
  window.removeEventListener('deviceorientation', sample)
  recentSensor = -Infinity
  sensor.reset()
  if (running && tilt) {
    window.addEventListener('deviceorientation', sample, { passive: true })
    waiting = setTimeout(() => {
      setTilt(false)
      announce('No tilt data. Drag the portrait to move the light.')
    }, 2600)
  }
}
function setTilt(value) {
  tilt = value
  tiltButton.setAttribute('aria-pressed', value)
  pointerX = pointerY = 0
  watch()
  wake()
}
tiltButton.addEventListener('click', async () => {
  if (tilt) return setTilt(false)
  tiltButton.disabled = true
  try {
    const api = window.DeviceOrientationEvent
    if (
      !api ||
      (typeof api.requestPermission === 'function' && (await api.requestPermission()) !== 'granted')
    ) {
      announce('Tilt is off. Drag the portrait to move the light.')
      return
    }
    notice.textContent = ''
    if (preference.matches) return
    if (!enabled) {
      enabled = true
      sync()
    }
    setTilt(true)
  } catch {
    announce('Tilt is unavailable. Drag the portrait to move the light.')
  } finally {
    tiltButton.disabled = false
  }
})

poster.addEventListener('pointermove', (event) => {
  if (!running || tilt || !event.isPrimary) return
  if (event.pointerType === 'touch') {
    if (!touch) return
    pointerX = clamp((event.clientX - touch.x) / 90)
    pointerY = clamp((event.clientY - touch.y) / 90)
  } else {
    const rect = poster.getBoundingClientRect()
    pointerX = clamp((2 * (event.clientX - rect.left)) / rect.width - 1)
    pointerY = clamp((2 * (event.clientY - rect.top)) / rect.height - 1)
  }
  wake()
})
function settle() {
  touch = null
  pointerX = pointerY = 0
  wake()
}
poster.addEventListener('pointerleave', settle)
poster.addEventListener('pointercancel', settle)
const character = get('.character')
character.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'touch' || event.target.closest('button') || !event.isPrimary) return
  touch = { x: event.clientX, y: event.clientY }
  character.setPointerCapture(event.pointerId)
})
character.addEventListener('pointerup', (event) => {
  if (!touch || !event.isPrimary) return
  const dx = Math.abs(event.clientX - touch.x)
  if (!(window.visualViewport?.scale > 1) && dx > 74 && dx > 1.6 * Math.abs(event.clientY - touch.y))
    select(choice === 'ren' ? 'hiyori' : 'ren')
  settle()
})

function sync() {
  const active = enabled && visible && !document.hidden
  poster.classList.toggle('rest', !active)
  if (active === running) return
  running = active
  if (!running) {
    finishSwitch()
    cancelAnimationFrame(frame)
    frame = 0
    touch = null
    x = y = pointerX = pointerY = 0
    paint(0, 0)
  }
  watch()
  playPortrait()
}
get('.people').hidden = false
tiltButton.hidden = !supportsTilt || preference.matches
preference.addEventListener('change', () => {
  enabled = !preference.matches && !navigator.connection?.saveData
  tiltButton.hidden = !supportsTilt || preference.matches
  if (!enabled) setTilt(false)
  sync()
})
document.addEventListener('visibilitychange', sync)
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  sync()
}).observe(poster)
sync()
