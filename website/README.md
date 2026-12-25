# OpenWaifu website

The landing page is a standalone Vite project. It uses HTML, CSS and JavaScript with rendered portraits and silent demo videos. You can work on it without OpenClaw, Rust, the mobile SDKs or a Live2D export.

## Run locally

Use Node.js 24 and npm. From the repository root, run

```sh
cd website
npm ci
npm run dev
```

Open the URL printed by Vite. Edit [index.html](index.html) for the copy, links and install commands. The JavaScript modules handle the [character switcher and parallax](src/hero.js), [app tour](src/screens.js) and [installer tabs and copy buttons](src/install.js).

## Check the production build

From `website/`, run

```sh
npm run build
npx --no-install playwright-core install --only-shell chromium
npm test
npm run preview
```

The build checks the files in `dist/`, including the font licenses, links to local assets and the paths used for the animated portraits and demo clips. The browser tests load the built files at both `/` and `/openwaifu/`. The tests use an isolated browser and do not run the commands displayed by the site.

Vite uses a [relative base](https://vite.dev/guide/build.html#relative-base) so the same build works on a project page and a custom domain. Keep links to public files in `data-loop`, `data-video` and screenshot anchors relative to the HTML document. Vite leaves those attributes unchanged.

## GitHub Pages

1. Review the [asset notes](#site-assets) and confirm the page can be published. For a fork, check the links to the upstream GitHub repository in [index.html](index.html).
2. In the repository's **Settings → Pages**, choose **GitHub Actions** as the publishing source. See [GitHub's Pages workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
3. Once the [website workflow](../.github/workflows/pages.yml) is on `main`, open **Actions → OpenWaifu website → Run workflow** and select `main`. The deployment job reports the published URL.

Pull requests that change the website or its workflow build and test the page. With Pages enabled, pushes to `main` that change those paths deploy only `website/dist/`. The workflow checks out the website directory and has no mobile or npm publishing steps.

## Site assets

[public/assets](public/assets/) contains the rendered Hiyori and Ren portraits, icons, screenshots and silent demo clips. The app tour uses sample conversations and a simulated camera feed. The mobile app includes the character rigs and voice presets. The Pages deployment includes only the built website.

The [project notices](../NOTICE.md) and [character notes](../Assets/Avatars/README.md) cover the artwork, characters and branding. The local fonts ship with the [Barlow](public/fonts/barlow-license.txt) and [Plus Jakarta Sans](public/fonts/jakarta-license.txt) licenses. Keep private recordings, model exports, credentials and source artwork out of `public/`. Vite copies this directory into the published site.
