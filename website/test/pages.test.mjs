import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const dist = join(import.meta.dirname, '../dist')
const files = new Set(readdirSync(dist, { recursive: true }).map(name => name.replaceAll('\\', '/')))

// Serve the built bytes directly to the browser. No running development
// server, external network or SPA fallback can conceal a broken Pages URL.
for (const [entry, width, initial] of [
  ['https://openwaifu.app/', 1440, 'Hiyori'],
  ['https://www.openwaifu.app/', 320, 'Hiyori'],
  ['https://openhusbando.app/', 1440, 'Ren'],
  ['https://www.openhusbando.app/', 390, 'Ren'],
  ['https://strivd.github.io/openwaifu/', 390, 'Hiyori'],
  ['https://strivd.github.io/openwaifu/?companion=ren', 390, 'Ren'],
  ['https://openhusbando.app/?companion=hiyori', 390, 'Hiyori'],
]) {
  test('Pages at ' + entry, async t => {
    const base = new URL('.', entry).href
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      reducedMotion: width < 500 ? 'reduce' : 'no-preference',
      hasTouch: width < 500,
    })
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('requestfailed', request => {
      if (!request.failure()?.errorText.includes('ERR_ABORTED')) errors.push(request.url())
    })
    const bundle = Promise.withResolvers()
    await page.route('**/*', async route => {
      const url = route.request().url().split('?')[0]
      const path = url.slice(base.length) || 'index.html'
      if (!url.startsWith(base) || !files.has(path)) {
        errors.push(url)
        return route.fulfill({ status: 404 })
      }
      if (route.request().resourceType() === 'script') await bundle.promise
      return route.fulfill({ path: join(dist, path) })
    })

    async function checkHero(name) {
      const key = name.toLowerCase()
      assert.equal(await page.title(), name === 'Ren' ? 'Open Husbando' : 'OpenWaifu')
      assert.equal(await page.locator('body').getAttribute('data-skin'), name === 'Ren' ? 'moonrise' : 'carbon')
      assert.equal(await page.locator('.portrait:visible').getAttribute('data-person'), key)
      assert.equal(await page.locator('.logotype:visible').getAttribute('data-title'), key)
    }
    // Hold back the module to catch a flash of the other portrait or logo.
    try {
      await page.goto(entry, { waitUntil: 'commit' })
      await page.locator('footer').waitFor({ state: 'attached' })
      await checkHero(initial)
    } finally {
      bundle.resolve()
    }
    const button = name => page.getByRole('button', { name, exact: true })
    async function checkChoice(name) {
      await button(name).waitFor()
      await page.locator(`[data-person="${name === 'Ren' ? 'hiyori' : 'ren'}"]`).waitFor({ state: 'hidden' })
      await checkHero(name)
      assert.equal(await page.locator('h1 .sr').textContent(), await page.title())
      assert.equal(await page.locator('footer .brand').innerText(), await page.title())
      assert.equal(await page.locator('[data-select][aria-pressed=true]').innerText(), name)
      assert.equal(await page.locator('.chapters [aria-current=true]').getAttribute('data-title'), name)
    }
    await checkChoice(initial)
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (width > 500) await page.locator(`[data-person="${initial.toLowerCase()}"].playing`).waitFor()
    else assert.equal(await page.locator('.loop').count(), 0)
    const icon = await page.locator('link[rel=icon]').getAttribute('href')
    assert.deepEqual(readFileSync(join(dist, icon)), readFileSync(join(dist, '../../mobile/mark.svg')))
    for (const selector of ['.home img', 'footer .brand img']) {
      assert.equal(await page.locator(selector).getAttribute('src'), icon)
      assert.equal(await page.locator(selector).isVisible(), true)
    }
    const mark = await page.locator('.home').boundingBox()
    const switcher = await page.locator('.people').boundingBox()
    assert(mark.x + mark.width <= switcher.x)
    const code = page.locator('.cmd code')
    const status = page.locator('.cmd [role=status]')
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    assert.equal(await button('New install').getAttribute('aria-pressed'), 'true')
    assert.equal(await code.textContent(), 'npx openwaifu install')
    await button('Copy install command').click()
    assert.equal(await clipboard(), 'npx openwaifu install')
    await button('Already installed').click()
    assert.equal(await status.innerText(), '')
    async function checkPair(name) {
      assert.equal(await button('Already installed').getAttribute('aria-pressed'), 'true')
      assert.equal(await code.textContent(), 'openwaifu pair ' + name)
      assert.equal(await code.locator('b').textContent(), name)
      await button('Copy pairing command').click()
      assert.equal(await clipboard(), 'openwaifu pair ' + name)
      await status.getByText('Copied').waitFor()
    }
    await checkPair(initial.toLowerCase())
    if (initial === 'Ren') {
      await button('Hiyori').click()
      await checkChoice('Hiyori')
      await checkPair('hiyori')
    }
    await button('Ren').click()
    await checkChoice('Ren')

    await checkPair('ren')
    await button('Already installed').press('ArrowLeft')
    assert.equal(await code.textContent(), 'npx openwaifu install')
    await button('New install').press('ArrowRight')
    assert.equal(await code.textContent(), 'openwaifu pair ren')
    await page.goto(entry + '#npm')
    await button('Copy install command').waitFor()
    assert.equal(await code.textContent(), 'npx openwaifu install')
    await page.goto(entry + '#pairing')
    await page.locator('#pairing[open]').waitFor()

    if (width > 500) {
      await page.locator('.screen').scrollIntoViewIfNeeded()
      // Some Chromium distributions lack H.264. The still remains usable there.
      if (await page.locator('video').evaluate(video => video.canPlayType('video/mp4; codecs="avc1.42e01e"'))) {
        await page.waitForFunction(() => document.querySelector('video').currentTime > 0)
        await button('Pause demo').click()
      }
      await page.getByRole('heading', { name: 'Pick up the conversation' }).click()
    } else await button('Next feature').click()
    await page.getByRole('link', { name: 'Enlarge Chat demo' }).click()
    await page.locator('dialog[open]').waitFor()
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.locator('dialog .controls span').innerText(), 'Hiyori')
    await page.keyboard.press('Escape')
    await page.locator('dialog').waitFor({ state: 'hidden' })
    await page.evaluate(async () => Promise.all(Array.from(document.images, image => image.decode())))
    assert.deepEqual(errors, [])
  })
}
