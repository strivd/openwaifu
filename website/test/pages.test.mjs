import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const dist = join(import.meta.dirname, '../dist')
const files = new Set(readdirSync(dist, { recursive: true }).map(name => name.replaceAll('\\', '/')))

// Serve the built bytes directly to the browser at two origins. No running
// development server or SPA fallback can conceal a broken project-page URL.
for (const [base, width] of [['https://site.invalid/', 1440], ['https://user.invalid/openwaifu/', 390]]) {
  test('Pages at ' + base, async t => {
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
    await page.route('**/*', route => {
      const url = route.request().url()
      const path = url.slice(base.length) || 'index.html'
      if (!url.startsWith(base) || !files.has(path)) {
        errors.push(url)
        return route.fulfill({ status: 404 })
      }
      return route.fulfill({ path: join(dist, path) })
    })

    await page.goto(base)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('Hiyori').waitFor()
    assert.equal(await page.title(), 'OpenWaifu')
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (width > 500) await page.locator('[data-person="hiyori"].playing').waitFor()
    else assert.equal(await page.locator('.loop').count(), 0)
    await button('Ren').click()
    await page.locator('[data-person="ren"]:visible').waitFor()
    assert.equal(await page.locator('body').getAttribute('data-skin'), 'moonrise')
    assert.equal(await page.locator('.chapters [aria-current="true"]').getAttribute('data-title'), 'Ren')

    await button('npm').click()
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await button('Copy npm install command').click()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'npx openwaifu install')
    await button('Source').click()
    await button('Copy source install commands').waitFor()
    await page.goto(base + '#pairing')
    await page.locator('#pairing[open]').waitFor()

    if (width > 500) {
      await page.locator('.screen').scrollIntoViewIfNeeded()
      // Some Chromium distributions lack H.264. The still remains usable there.
      if (await page.locator('video').evaluate(video => video.canPlayType('video/mp4; codecs="avc1.42e01e"'))) {
        await page.waitForFunction(() => document.querySelector('video').currentTime > 0)
        await button('Pause demo').click()
      }
      await page.getByRole('heading', { name: 'Read the full answer' }).click()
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
