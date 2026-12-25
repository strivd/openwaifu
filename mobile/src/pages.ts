import { ref } from 'vue'
import { preference } from './stack'

type Page = 'chat' | 'stage'
type Drag = { id: number; x: number; y: number; time: number; axis?: 'x' | 'y' }

export function usePages(blocked: () => boolean, cancelHold: () => void, step: (delta: number) => void,
  paired: () => boolean, first: () => boolean, moveAvatar: (delta: number) => void) {
  const page = ref<Page>(preference('page') === 'chat' ? 'chat' : 'stage')
  const dx = ref(0)
  const dy = ref(0)
  let start: Drag | undefined

  function reset() {
    start = undefined
    dx.value = dy.value = 0
  }

  function show(next: Page) {
    reset()
    if (next === page.value || (next === 'chat' && !paired())) return
    page.value = next
    try { localStorage.setItem('openwaifu.page', next) } catch { /* Session only. */ }
  }

  function down(event: PointerEvent) {
    reset()
    if (!event.isPrimary || event.button !== 0 || blocked()) return
    const target = event.target as Element
    if (!target.closest(page.value === 'chat' ? '.history-pane' : '.stage-pane') ||
        target.closest('button:not(.voice-area), input, a, pre, table, .katex-display')) return
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp }
  }

  function move(event: PointerEvent) {
    if (!start || event.pointerId !== start.id) return
    if (blocked()) return reset()
    const x = event.clientX - start.x
    const y = event.clientY - start.y
    if (!start.axis) {
      if (Math.max(Math.abs(x), Math.abs(y)) < 10) return
      cancelHold()
      if (Math.abs(x) > 1.25 * Math.abs(y)) start.axis = 'x'
      else if (Math.abs(y) > 1.25 * Math.abs(x) && page.value === 'stage') start.axis = 'y'
      else return reset()
      const surface = event.currentTarget as HTMLElement
      surface.setPointerCapture(event.pointerId)
    }
    if (start.axis === 'x') {
      if (paired()) dx.value = page.value === 'stage' ? Math.max(0, x) : Math.min(0, x)
    }
    else {
      const edge = (y > 0 && first()) || (y < 0 && !paired())
      const offset = edge ? Math.sign(y) * Math.sqrt(Math.abs(y)) : y
      dy.value = Math.max(-innerHeight * .85, Math.min(innerHeight * .85, offset))
    }
  }

  function up(event: PointerEvent) {
    if (!start || event.pointerId !== start.id) return
    const { x, y, time, axis } = start
    const delta = axis === 'y' ? event.clientY - y : event.clientX - x
    const distance = Math.abs(delta)
    const size = axis === 'y' ? innerHeight : innerWidth
    reset()
    if (!axis || blocked()) return
    if (distance < Math.min(size * .23, 120) && (distance < 36 || distance / Math.max(1, event.timeStamp - time) <= .5)) return
    if (axis === 'y') step(delta < 0 ? 1 : -1)
    else if (!paired()) moveAvatar(delta < 0 ? 1 : -1)
    else show(delta > 0 ? 'chat' : 'stage')
  }

  return { page, dx, dy, show, reset, down, move, up }
}
