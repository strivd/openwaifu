# Contributing to OpenWaifu

Start with a small, reproducible change. For a new feature or a protocol change, open an issue first to discuss what users need and which clients it affects. Use the [security policy](SECURITY.md) for anything sensitive.

## Choose a starting point

Install Node 24 and npm. Run the commands below from the repository root in a fresh clone. Each project manages its own dependencies. The shared Vue components are linked from the mobile app.

| Area | Local check |
| --- | --- |
| [App and shared components](mobile/README.md) | `(cd relay && npm ci) && (cd mobile && npm ci && npm test && npm run build)` |
| [Bundled characters](Assets/Avatars/README.md) | Run `cd mobile && npm ci && npm run dev` to inspect the avatar picker. |
| [OpenClaw plugin](plugin/README.md) and [launcher](plugin/launcher/) | Install stable Rust and your platform’s native build tools. Run `cd plugin && npm test`. |
| [Iroh transport](plugin/transport/) | Run `cd plugin/transport && cargo test --locked --release`. Check both ends of the [protocol](PROTOCOL.md) for message changes. |
| [Notification relay](relay/README.md) | Run `cd relay && npm ci && npm test`. The fixtures run locally. |
| [Landing page](website/README.md) | Run `cd website && npm ci && npm run build`. Follow the website guide for browser tests. |

A normal checkout includes Hiyori and Ren, the six Canvas designs, eight spoken introductions and two speech presets. The app currently selects two named Live2D folders. A new folder alone does not register another character. For native builds, follow the [NeuTTS setup](mobile/README.md#native-speech-setup) first. Keep private recordings, personal models and signing credentials outside commits. Use generated fixtures in tests.

## Before opening a pull request

1. Branch from the latest main branch. Keep unrelated formatting and build output out of your diff. If a dependency changes, include the matching lockfile.
2. Add a regression test for the behavior you changed. Run the relevant checks above. For cross-project changes, run `./scripts/verify.sh`. Add `--cli` with OpenClaw 2026.9.9 and Expect installed for isolated install, pairing and removal tests.
3. Review `git diff --cached`, including new files. Run `./scripts/verify-source.sh` to build the staged files with the bundled models and voices. The export uses the Git index and checks the assets against [the asset manifest](scripts/bundled-assets.json). See the [release checklist](OPEN_SOURCE_PLAN.md) for the scanner and packaging requirements.
4. Describe the change, the commands you ran, the platforms tested and any remaining limitations. For visual changes, use synthetic conversations. Cover QR codes, account details and notification contents.

Only contribute material you have permission to share. Project-owned code uses [Apache-2.0](LICENSE). Include attribution and terms with any new dependency or asset. See [NOTICE.md](NOTICE.md) for the separate treatment of artwork, voices and branding.
