import { fileURLToPath } from 'node:url'
import { defineConfig, normalizePath } from 'vite'

const appIcon = fileURLToPath(new URL('../mobile/mark.svg', import.meta.url))

export default defineConfig({
  // One artifact works at the domain root and at /<repository>/ on Pages.
  base: './',
  // Use the app's icon for the header, footer and favicon on every build.
  server: { fs: { allow: [import.meta.dirname, appIcon] } },
  build: { assetsInlineLimit: 0 },
  plugins: [{
    name: 'local-app-icon',
    apply: 'serve',
    // On the dev server, the browser resolves ../ at the website root.
    transformIndexHtml(html) {
      return html.replaceAll('../mobile/mark.svg', '/@fs/' + normalizePath(appIcon))
    },
  }],
})
