# OpenWaifu release checklist

## Source and app

1. Use a clean checkout of the release commit. Review the [license and notices](NOTICE.md), all tracked assets, contributor credits and commit identities. Confirm permission for raw model and voice distribution before making any source or archive public.
2. With Node 24, npm, Git, curl and tar installed, run `node scripts/scan-secrets.mjs` on a full clone, then `node --test scripts/release.test.mjs`. The scanner downloads a checksum-pinned Gitleaks 8.30.1 release. For offline scans, set `GITLEAKS_BIN` to a trusted executable. Follow [SECURITY.md](SECURITY.md) for any findings.
3. Run `./scripts/verify-source.sh` to build the website and mobile app in an isolated copy of the Git index. This runs relay and app tests, checks the exported assets and scans the generated bundles. Run `./scripts/verify.sh --cli` with stable Rust, OpenClaw 2026.9.9 and Expect installed to also exercise local installation, pairing and revocation in a disposable profile.
4. For a history-free review directory, stage the intended files and run `node scripts/export-source.mjs ../openwaifu-source` with a new destination. This keeps both Live2D folders, preview WAVs, metadata, preset files and transcripts. [The manifest](scripts/bundled-assets.json) records the SHA-256 digest of each input. Review changed files and their provenance before updating hashes.
5. Follow the [native app guide](mobile/README.md). The NeuTTS weights and SDKs are obtained separately. Check iOS and Android on real devices, including avatar selection, speech, pairing, notifications and upgrades, before shipping an app build.
6. Review rendered artwork, clips and fonts separately before enabling [GitHub Pages](website/README.md). Only the website build belongs in the Pages deployment. Verify the repository URL, security contact, protected branches, required checks, secret scanning and dependency alerts in the destination repository.

## Verify hosted notifications

Use the [official app build settings](mobile/README.md#optional-notifications) for the target device. From the same shell, run `node scripts/check-boundary.mjs --built` after native sync. This checks the web bundle for the hosted origin when `OPENWAIFU_HOSTED_FIREBASE_PROJECT` is set. The generic source check deliberately clears push settings. Neither check contacts a device.

On each signed test build, pair with a Gateway configured for the same origin, grant notification permission, background the app and confirm receipt and tap routing using synthetic messages. Turn off networking separately to test local speech with both voices. Keep Firebase client files outside Git and server credentials in the relay.

## Verify npm packages

- Use an isolated clean checkout of the exact release commit. Run the following from the repository root for one native platform.

  ```sh
  node scripts/build-npm-host.mjs
  (cd plugin && npm run pack:plugin && npm run pack:host && npm run test:packages)
  node scripts/check-npm.mjs
  ```

- The release build remaps local Rust paths. The package check reads the archives, scans text and printable native strings, checks for local home paths and prints SHA-256 digests. A normal development build can embed the builder’s username. Never reuse archives from earlier builds.
- Keep source packages private. Build the [platform matrix](.github/workflows/plugin-packages.yml) and inspect the eight registry archives in `plugin/dist/`. Six contain native hosts for macOS, glibc Linux and Windows on ARM64 and x64. The plugin pins those optional dependencies. The unscoped launcher exposes the `openwaifu` command for [npx](https://docs.npmjs.com/cli/v11/commands/npx/).
- The manual matrix runs package checks on each platform. Its final job runs `node scripts/check-npm.mjs --all` on the eight downloaded archives. The checks inspect versions, license text, notices, repository metadata, file lists and executable formats. Keep the self-contained archives in `plugin/dist/local/` private. Compare the digests with the reviewed files before release.
- Verify ownership of the package names and scope, review native dependency notices and confirm fresh installation on each target. Publish only reviewed, version-matched artifacts, with hosts first, plugin next and launcher last. None of the build or verification scripts publish packages.
- Run `npm publish --dry-run --ignore-scripts --access public <archive.tgz>` on each approved file in isolation. For automation, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) per package and restrict publication to an approved release workflow. Keep registry tokens and write permissions out of pull request and build jobs.

[Apache-2.0](LICENSE) covers project-owned code. Read [NOTICE.md](NOTICE.md) for exclusions. Confirm redistribution rights for every asset and the [Cubism SDK](https://www.live2d.com/en/sdk/license/) before sharing a Live2D build.
