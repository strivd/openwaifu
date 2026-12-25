// Keep fractional vsync time. Pixi's built-in limit rounds a 16.67 ms
// display interval down to 16 ms, periodically skipping a whole refresh.
const interval = 1000 / 60
export function frameClock() {
  let budget = 0
  let elapsed = 0
  return {
    reset() { budget = elapsed = 0 },
    advance(ms: number) {
      budget += ms
      elapsed += ms
      // A late 60 Hz refresh is often followed by a slightly early one.
      // Accept both without carrying debt into the next frame. Faster
      // displays still accumulate fractional intervals (e.g. 90 Hz).
      if (ms >= interval - 2.5) budget = 0
      else {
        if (budget < interval - 1) return 0
        budget -= interval
      }
      const delta = elapsed
      elapsed = 0
      return delta
    },
  }
}
