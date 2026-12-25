import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdirSync } from 'node:fs'
import { relative, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import site from '../cloudflare/site.mjs'

test('both domains serve only the public Pages build and forward video ranges', async t => {
  const base = 'https://strivd.github.io/openwaifu/'
  const dist = fileURLToPath(new URL('../dist/', import.meta.url))
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => relative(dist, join(file.parentPath, file.name)).split(sep).join('/'))
  const remote = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.has('authorization'), false)
    assert.equal(init.headers.has('cookie'), false)
    assert.equal(init.redirect, 'manual')
    return new Response(null, { status: init.headers.has('Range') ? 206 : 200, headers: { 'Set-Cookie': 'discard' } })
  })
  for (const host of ['openwaifu.app', 'openhusbando.app']) {
    for (const file of ['', ...files]) {
      const res = await site.fetch(new Request('https://' + host + '/' + file + '?companion=ren', {
        headers: { Authorization: 'test', Cookie: 'test' },
      }))
      assert.equal(res.status, 200, file)
      assert.equal(res.headers.has('set-cookie'), false)
      assert.equal(remote.mock.calls.at(-1).arguments[0], base + (file === 'index.html' ? '' : file))
    }
  }
  const get = (path, opts) => site.fetch(new Request('https://openwaifu.app/' + path, opts))
  const videos = files.filter(file => file.endsWith('.mp4'))
  assert.equal(videos.length, 3)
  for (const video of videos) {
    assert.match(video, /^assets\/(?:hiyori|ren|chat)-[\w-]+\.mp4$/)
    assert.equal((await get(video, { headers: { Range: 'bytes=0-99' } })).status, 206)
  }
  assert.equal((await get('', { method: 'HEAD' })).status, 200)
  assert.equal((await get('', { method: 'POST' })).status, 405)
  for (const path of ['//other.example/', 'assets/%2foutside.js', 'assets/../README.md', '.git/config'])
    assert.equal((await get(path)).status, 404)
  assert.equal((await site.fetch(new Request('https://push.openwaifu.app/'))).status, 404)
  assert.equal((await site.fetch(new Request('http://openhusbando.app/'))).headers.get('location'), 'https://openhusbando.app/')
})
