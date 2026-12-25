// Check the exact folder uploaded to Pages. Vite copies public/ wholesale,
// including unreferenced files, and doesn't rewrite custom data attributes.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const directory = join(import.meta.dirname, '../dist')
const files = new Set()
function collect(folder = '') {
  for (const entry of readdirSync(join(directory, folder), { withFileTypes: true })) {
    const name = folder + entry.name
    if (entry.isDirectory()) collect(name + '/')
    else {
      assert(entry.isFile(), 'Unexpected link or special file in the site: ' + name)
      files.add(name)
    }
  }
}
collect()

const base = new URL('https://example.invalid/repository/')
const html = readFileSync(join(directory, 'index.html'), 'utf8')
const expected = new Set(['index.html', 'fonts/barlow-license.txt', 'fonts/jakarta-license.txt'])
function asset(path, parent = 'index.html') {
  const url = new URL(path, new URL(parent, base))
  assert(url.href.startsWith(base.href), 'Asset escapes the project URL: ' + path)
  const name = decodeURIComponent(url.pathname.slice(base.pathname.length))
  assert(/^(assets|fonts)\/[\w./-]+\.(js|css|svg|webp|avif|mp4|woff2)$/.test(name), 'Unexpected site asset: ' + name)
  expected.add(name)
}

for (const [, attr, path] of html.matchAll(/\s(href|src|data-loop|data-video)="([^"]+)"/g)) {
  if (attr === 'href' && path.startsWith('#')) {
    assert(html.includes('id="' + path.slice(1) + '"'), 'Broken fragment: ' + path)
  } else if (attr !== 'href' || !path.startsWith('https://')) asset(path)
}
for (const name of files) {
  if (!name.endsWith('.css')) continue
  const css = readFileSync(join(directory, name), 'utf8')
  for (const [, path] of css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) asset(path, name)
}
for (const name of expected) assert(files.has(name), 'Missing site file: ' + name)
for (const name of files) assert(expected.has(name), 'Unreferenced file in the Pages upload: ' + name)
console.log('Verified ' + files.size + ' site files and project-relative references.')
