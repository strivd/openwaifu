# OpenWaifu website

The landing page is a Vite project that shares the [launcher icon](../mobile/mark.svg) with the mobile app. It uses HTML, CSS and JavaScript with rendered portraits and silent demo videos. You can work on it without OpenClaw, Rust, the mobile SDKs or a Live2D export.

## Run locally

Use Node.js 24 and npm. From the repository root, run

```sh
cd website
npm ci
npm run dev
```

Open the URL printed by Vite. Edit [index.html](index.html) for the copy, links and install commands. **New install** shows the same install command as the app. **Already installed** displays the pairing command for the selected character. Replace the suggested name with your agent ID if needed.

The JavaScript modules handle the [character switcher and parallax](src/hero.js), [app tour](src/screens.js) and [installer tabs and copy buttons](src/install.js).

## Check the production build

From `website/`, run

```sh
npm run build
npx --no-install playwright-core install --only-shell chromium
npm test
npm run preview
```

The build checks the files in `dist/`, including the font licenses, links to local assets and the paths used for the animated portraits and demo clips. The browser tests intercept all requests and load the same built files under both domains, their `www` aliases and the Pages project path. They check the first portrait with the JavaScript bundle delayed, manual switching and the copy buttons. They do not run the displayed commands.

Vite uses a [relative base](https://vite.dev/guide/build.html#relative-base) so the same build works on a project page and a custom domain. Keep portrait loops in `data-loop` relative to the HTML document. Tour links in `href` and `data-video` start with `./screens/` so Vite gives updated media a fresh URL.

## GitHub Pages

1. Review the [asset notes](#site-assets) and confirm the page can be published. For a fork, check the links to the upstream GitHub repository in [index.html](index.html).
2. In the repository's **Settings → Pages**, choose **GitHub Actions** as the publishing source. See [GitHub's Pages workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
3. Once the [website workflow](../.github/workflows/pages.yml) is on `main`, open **Actions → OpenWaifu website → Run workflow** and select `main`. The deployment job reports the published URL.

Pull requests that change the website, app icon or Pages workflow build and test the page. With Pages enabled, pushes to `main` that change those paths deploy only `website/dist/`. The workflow checks out the website directory and the mobile app icon. It has no mobile build or npm publishing steps.

## Domain routing

One build serves both characters. Visitors to `openhusbando.app` and `www.openhusbando.app` start on Ren with the Open Husbando wordmark. Visitors to `openwaifu.app`, `www.openwaifu.app` and the Pages URL start on Hiyori. Both tabs remain available on every host.

The [Cloudflare Worker](cloudflare/site.mjs) serves the GitHub Pages project at both apex domains. It preserves the visitor’s hostname, serves the built site and forwards video range requests. The notification relay has a separate Worker on `push.openwaifu.app`. The `www` aliases are recognized by the page if configured separately.

The usual Pages deployment updates both sites. Only changes to the proxy require a separate deployment. From `website/`, sign in to the account that manages both zones and run `npx wrangler@4.173.1 deploy --config cloudflare/site.toml`. The [configuration](cloudflare/site.toml) declares both custom domains. Keep those routes separate from the notification relay.

Use `?companion=ren` or `?companion=hiyori` to override the initial selection, including in local previews. For example, `/openwaifu/?companion=ren#npm` opens the Ren page with **New install** selected. The app and CLI are named OpenWaifu for both characters.

## Site assets

[public/assets](public/assets/) contains the rendered Hiyori and Ren portraits and icons. [screens](screens/) contains the screenshots and silent demo clips. The app tour uses sample conversations and a simulated camera feed. The mobile app includes the character rigs and voice presets. The Pages deployment includes only the built website.

The [project notices](../NOTICE.md) and [character notes](../Assets/Avatars/README.md) cover the artwork, characters and branding. The local fonts ship with the [Barlow](public/fonts/barlow-license.txt) and [Plus Jakarta Sans](public/fonts/jakarta-license.txt) licenses. Keep private recordings, model exports, credentials and source artwork out of `public/`. Vite copies this directory into the published site.
