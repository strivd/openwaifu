// Run from the plugin's isolated CLI test with the phone's real decoder.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import jsQR from 'jsqr'
import sharp from 'sharp'

// Reproduce a 7 x 15 pt Terminal cell with two blank scanlines above
// block glyphs. Cell backgrounds cover all 15 scanlines.
export function terminalFrame(output) {
  const apple = output.includes('\x1b[38;5;16;48;5;231m')
  const white = apple ? '\x1b[38;5;16;48;5;231m' : '\x1b[30;107m'
  const black = apple ? '\x1b[38;5;231;48;5;16m' : '\x1b[97;40m'
  const rows = output.split(/\r?\n/).filter(line => line.startsWith(white))
  // Adding an agent display label can increase the QR version.
  assert.ok(rows.length === 29 || rows.length === 31)
  const width = rows.length * 2 - 1
  const size = rows.length * 15 + 63
  const pixels = Buffer.alloc(size * size, 35)
  rows.forEach((line, row) => {
    let x = 42
    let dark = false
    let underline = false
    for (const [part] of line.matchAll(/\x1b\[[\d;]+m|[ ▄▀█]/gu)) {
      if (part.startsWith('\x1b')) {
        if (part === '\x1b[4m') underline = true
        else if (part === '\x1b[24m') underline = false
        else dark = part === black
        continue
      }
      if (apple) assert.equal(underline, part === '▄', 'Fill the bottom scanline only on half blocks')
      for (let y = 0; y < 15; y++) {
        const ink = y >= 2 && (part === '█' || part === (y < 8 ? '▀' : '▄'))
        const offset = (30 + row * 15 + y) * size + x
        const color = dark !== ink ? (apple ? 0 : 64) : (apple ? 255 : 228)
        pixels.fill(color, offset, offset + 7)
      }
      x += 7
    }
    assert.equal(x, 42 + width * 7)
  })
  return sharp(pixels, { raw: { width: size, height: size, channels: 1 } }).toColourspace('srgb').ensureAlpha()
}

export async function checkScan(terminal, pending) {
  const frame = terminalFrame(terminal)
  for (const sample of [frame.clone(), frame.clone().resize(320).blur(0.65)]) {
    const { data, info } = await sample.raw().toBuffer({ resolveWithObject: true })
    const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height, { inversionAttempts: 'attemptBoth' })
    assert.ok(qr, 'Phone scanner failed to read the CLI pairing code')
    const { host, token, expires, v, push } = JSON.parse(qr.data)
    assert.equal(v, 1)
    assert.equal(push, 1)
    assert.equal(host.toLowerCase(), pending.host)
    assert.equal(expires, pending.expires)
    const prefix = pending.agentId ? pending.agentId + ':' : ''
    assert.equal(createHash('sha256').update(prefix + token.toLowerCase()).digest('hex'), pending.digest)
  }
}

if (import.meta.main) {
  await checkScan(readFileSync(process.argv[2], 'utf8'), JSON.parse(readFileSync(process.argv[3], 'utf8')))
  console.log('Phone decoder read the terminal QR at full and reduced camera resolution.')
}
