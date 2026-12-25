// Every chapter links to a full screenshot when scripting is unavailable.
const chapters = [...document.querySelectorAll('.chapters a')]
const screenshot = document.querySelector('.screen')
const enlarge = document.querySelector('.enlarge')
const viewer = document.querySelector('dialog')
const preview = viewer.querySelector('.preview')
const footage = screenshot.querySelector('.footage')
const demo = footage.querySelector('video')
const still = footage.querySelector('img')
const full = document.createElement('img')
const playback = document.querySelectorAll('.playback')
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)')
let enabled = !motionPreference.matches && !navigator.connection?.saveData
let onScreen = false
let chapter = 0

// WebKit can rewind a paused video when it moves between the phone and dialog.
function moveDemo(container) {
  const position = demo.currentTime
  container.append(demo)
  if (position) demo.currentTime = position
}

// Keep the screenshot underneath until the first frame is actually playing.
function updateDemo() {
  const action = enabled ? 'Pause demo' : 'Play demo'
  for (const button of playback) {
    button.hidden = !!demo.error
    button.setAttribute('aria-label', action)
    button.title = action
    button.querySelector('use').setAttribute('href', enabled ? '#pause' : '#play')
  }
  if (!enabled || document.hidden || (!onScreen && !viewer.open) || demo.error) {
    demo.pause()
    return
  }
  if (!demo.hasAttribute('src')) demo.src = chapters[chapter].dataset.video
  demo.play().catch((error) => {
    // Low power mode can require a tap even for muted videos.
    if (error.name === 'NotAllowedError') {
      enabled = false
      updateDemo()
    }
  })
}

demo.addEventListener('playing', () => demo.classList.add('ready'))
demo.addEventListener('error', () => {
  demo.classList.remove('ready')
  updateDemo()
})
for (const button of playback) {
  button.addEventListener('click', () => {
    enabled = !enabled
    updateDemo()
  })
}
motionPreference.addEventListener('change', () => {
  enabled = !motionPreference.matches && !navigator.connection?.saveData
  updateDemo()
})
document.addEventListener('visibilitychange', updateDemo)
new IntersectionObserver(([entry]) => {
  onScreen = entry.isIntersecting
  updateDemo()
}).observe(screenshot)

function show(index) {
  const next = (index + chapters.length) % chapters.length
  if (chapter !== next) {
    demo.classList.remove('ready')
    demo.removeAttribute('src')
    demo.load()
    chapter = next
  }
  const active = chapters[chapter]
  chapters.forEach((link) => link.setAttribute('aria-current', link === active))
  still.src = screenshot.href = enlarge.href = active.href
  still.alt = active.dataset.alt
  screenshot.setAttribute('aria-label', 'Enlarge demo. ' + active.dataset.alt)
  enlarge.setAttribute('aria-label', 'Enlarge ' + active.dataset.title + ' demo')
  enlarge.querySelector('span').textContent = active.dataset.title
  if (viewer.open) {
    full.src = still.src
    full.alt = still.alt
    viewer.querySelector('.controls span').textContent = active.dataset.title
  }
  updateDemo()
}

for (const [index, link] of chapters.entries()) {
  link.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (index === chapter) {
      screenshot.click()
      return
    }
    show(index)
    if (screenshot.getBoundingClientRect().top < 0) screenshot.scrollIntoView({ block: 'start' })
  })
}
function showCompanion(name) {
  const index = chapters.findIndex((link) => link.dataset.title.toLowerCase() === name)
  if (index >= 0) show(index)
}
showCompanion(document.querySelector('[data-select][aria-pressed=true]').dataset.select)
document.querySelector('.poster').addEventListener('companion', (event) => showCompanion(event.detail))

function enableSwipe(element) {
  let touch
  element.addEventListener(
    'touchstart',
    (event) => {
      touch = event.touches.length === 1 ? event.touches[0] : null
    },
    { passive: true },
  )
  element.addEventListener('touchend', (event) => {
    if (!touch || window.visualViewport?.scale > 1) return
    const dx = event.changedTouches[0].clientX - touch.clientX
    const dy = event.changedTouches[0].clientY - touch.clientY
    touch = null
    if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) {
      event.preventDefault()
      show(chapter - Math.sign(dx))
    }
  })
}

const [back, forward] = document.querySelectorAll('.demo > button')
back.hidden = forward.hidden = false
back.addEventListener('click', () => show(chapter - 1))
forward.addEventListener('click', () => show(chapter + 1))
enlarge.querySelector('span').setAttribute('aria-live', 'polite')
enableSwipe(screenshot)

if (viewer.showModal) {
  for (const link of [screenshot, enlarge]) {
    link.setAttribute('aria-haspopup', 'dialog')
    link.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      viewer.showModal()
      preview.append(full)
      moveDemo(preview)
      show(chapter)
    })
  }
  viewer.addEventListener('close', () => {
    moveDemo(footage)
    updateDemo()
  })
  const [previous, next] = viewer.querySelectorAll('.controls button:not(.playback)')
  previous.addEventListener('click', () => show(chapter - 1))
  next.addEventListener('click', () => show(chapter + 1))
  viewer.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') show(chapter - 1)
    if (event.key === 'ArrowRight') show(chapter + 1)
  })
  viewer.addEventListener('click', (event) => {
    if (event.target === viewer) viewer.close()
  })
  enableSwipe(preview)
}
