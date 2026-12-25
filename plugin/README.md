# OpenWaifu for OpenClaw

OpenWaifu is a direct-message channel for paired phones. The plugin runs a local Iroh host, keeps one OpenClaw session per phone and can send signed notification previews through the hosted relay or your own relay. The launcher sets up the official relay when it first installs the plugin. Phones receive alerts only after enabling notifications. Pairing, chat, photos, proactive messages and history work without Firebase.

OpenClaw controls the agent’s identity, model and tools. The plugin adds no tools, personalities, system prompts, browser controls or scheduler. A phone’s character choice stays local. The bridge ignores the optional `companion` field from older clients.

## Build and install

Use the same computer, account and profile as your OpenClaw Gateway. OpenWaifu supports OpenClaw 2026.9.9 or later on macOS, Windows and glibc Linux, including Omarchy, on x64 and ARM64. Use the architecture of the Node process running OpenClaw. Check it with `node -p "process.platform + '-' + process.arch"`.

For a named profile, use it on **every** command. For example, run `npx openwaifu install --profile work`, then `openwaifu --profile work pair`. The launcher also accepts `OPENCLAW_PROFILE=work`. The equivalent direct command is `openclaw --profile work openwaifu pair`. If custom state or config paths conflict, check `OPENCLAW_STATE_DIR` and `OPENCLAW_CONFIG_PATH` before continuing.

### Private builds

With a matching self-contained archive, install it from a private terminal. For example, on Omarchy x64 run

```sh
openclaw plugins install ./openwaifu-linux-x64.tgz
# For a running local Gateway, wait for the restart to finish before pairing.
openclaw gateway restart --safe
openclaw openwaifu doctor
openclaw openwaifu pair
```

Choose `openwaifu-linux-arm64.tgz` for ARM64 Linux. The other filenames use `darwin` for macOS and `win32` for Windows with the same CPU suffixes. Review the install prompts. If the Gateway is stopped, start it instead of restarting it. Check Gateway health before pairing.

For both private archives and source builds, some OpenClaw versions require `--force` for local files. Verify the archive and check `openclaw plugins inspect openwaifu` first. For a first install from a trusted archive, add `--force` after `plugins install` if required. If the plugin is already installed, follow the upgrade instructions below to avoid replacing it accidentally.

### npm launcher

The npm commands require published packages or a test registry serving this build. With Node.js 24 or later, install on the Gateway computer.

```sh
npx openwaifu install
```

Review the OpenClaw prompts. The installer keeps the `openwaifu` command, adds its directory to PATH if missing, registers the plugin in your selected OpenClaw profile, and checks that its native host runs on this OS and CPU. On a fresh profile, choose ChatGPT or Grok, verify your subscription and optionally display a pairing QR. Existing profiles skip baseline setup, login and pairing. Run `npx openwaifu help`, `npx openwaifu --help` or `npx openwaifu -h` for help.

If PATH changed, open a new terminal. On Windows the installer updates the user PATH. On macOS and Linux, including Omarchy, it supports Bash, Zsh, Fish and sh and falls back to `~/.local/bin` when npm's global directory is protected.

| Next step | Command |
| --- | --- |
| Check the native host, live replies and search route | `openwaifu doctor` |
| Manage subscriptions, pairing, search, live replies and Gateway startup | `openwaifu configure` |
| Choose or create an agent in a terminal | `openwaifu pair` |
| Pair an existing ID or confirm creation of a new one | `openwaifu pair alice` |
| Sign in to ChatGPT and test a reply | `openwaifu oauth chatgpt` or `openwaifu oauth openai` |
| Sign in to Grok and test a reply | `openwaifu oauth grok` or `openwaifu oauth xai` |
| Resume guided setup and choose an agent to pair | `openwaifu onboard` |
| List phones or session keys | `openwaifu devices` or `openwaifu devices --sessions` |
| Choose a connection and confirm revocation | `openwaifu revoke` |
| Show all options | `openwaifu help` |

Use `openclaw agents list` to find the exact ID. An agent displayed as Alice may have the ID `main`. Use `openwaifu pair main` to select that ID. The launcher also accepts `openwaifu pair agent=alice`, `openwaifu pair --agent alice` and `openwaifu pair --agent=alice`.

Run `openwaifu revoke` in a terminal. Use the arrow keys and Enter to choose one connection, then confirm with **Yes**. The default is **No**. For scripts, `openwaifu revoke PHONE_TARGET` immediately revokes the exact target from `openwaifu devices`, including any agent prefix.

Alternatively, `npm install -g openwaifu` installs just the launcher using npm's existing PATH setup. Run `openwaifu install` to register the plugin. You can go straight to `openwaifu pair` or `openwaifu onboard` to register it and continue setup.

**If OpenClaw is missing**, run `openwaifu install openclaw` from the installed launcher. It uses the [official OpenClaw installer](https://docs.openclaw.ai/install) only when the executable and existing state are absent. It initializes `main` only on an empty profile. Existing agents and their default selection are preserved. Sign in with one of the OAuth commands above, then run `openwaifu pair`. Guided first-time setup installs and starts the persistent local Gateway service automatically. Existing profiles require confirmation before startup.

OpenClaw handles sign-in and credential storage for its default agent. The launcher reuses a single saved OAuth profile. Use `--login` to sign in again. It backs up the selected config before shared changes. Review OpenClaw’s capability prompt before installing the plugin. This uses a small amount of the account’s quota. A successful check identifies the verified model and agent. It sets a missing default model after verification. Add `--set-default` to prefer the verified account, switch the global default model and replace conflicting model and harness overrides on the default agent with the native OpenClaw runtime. Other agents retain explicit overrides. See the [launcher guide](https://github.com/strivd/openwaifu/blob/main/plugin/launcher/README.md#sign-in-and-test-a-model) for model choices and troubleshooting.

The launcher calls `openclaw plugins install npm:@strivd/openwaifu` if the plugin is missing. Keep npm optional dependencies enabled for the native host. The full OpenClaw commands below also work after registration.

### From source

Build on the Gateway’s OS and CPU architecture with stable Rust, Node 24, npm and OpenClaw. From the repository root on macOS or Linux run

```sh
cd plugin
npm run build
package_dir=$(mktemp -d)
archive=$(npm pack --silent --pack-destination "$package_dir")
openclaw plugins install "$package_dir/$archive"
openclaw plugins inspect openwaifu --runtime
```

On Windows with the Rust MSVC toolchain and Visual Studio C++ build tools, use PowerShell.

```powershell
Set-Location plugin
npm run build
$archive = npm pack --silent --pack-destination $env:TEMP
openclaw plugins install (Join-Path $env:TEMP $archive)
openclaw plugins inspect openwaifu --runtime
```

When upgrading from 0.1.x, first remove any old `plugins.entries.openwaifu.config.model` and `plugins.entries.openwaifu.config.imageModel` settings with `openclaw config unset <path>`. The current optional settings are `agentId`, `pushRelay`, `streaming`, `spokenProgress` and `heartbeat`. Keeping the same state directory preserves pairings.

## Search and live replies

Use `openwaifu configure` to review both settings. Search applies to the whole OpenClaw profile. Live replies affect only OpenWaifu. The [launcher guide](https://github.com/strivd/openwaifu/blob/main/plugin/launcher/README.md#web-search-and-live-replies) covers ChatGPT, Grok, Parallel Free, Exa and the search diagnostics.

Fresh guided onboarding and confirmed default provider changes (`oauth chatgpt --set-default`, `oauth grok --set-default` or the numbered menu) enable `streaming: true` for the selected OpenClaw model and set OpenWaifu live replies to `full`. Drafts can change and optional activity summaries may use quota. Reconnecting or verifying an existing account leaves your choices alone.

The app follows each agent automatically. A model with `streaming: false` or an OpenWaifu mode of `off` delivers only the final reply. Agent-specific settings override inherited model settings. Changes take effect on subsequent turns once the Gateway reloads. No phone setting or new QR is required.

The default `simple` mode reports visible tool starts immediately. Ordinary progress starts after five seconds and subsequent ordinary updates wait at least eight seconds. Each conversation cycles through 20 thinking lines in memory. Choose `openwaifu configure streaming full` to see provisional text in Chat on supported turns and let the phone read complete sentences as they arrive. **Settings → Early speech** is on by default. Turn it off to wait for confirmation because drafts can change. Choose `smart` for generated activity updates without drafts or `off` for final replies only. A source installation can also set `plugins.entries.openwaifu.config.streaming` in OpenClaw.

Spoken progress is on by default. Use `openwaifu configure progress off` to keep updates silent for all phones on this profile or `openwaifu configure progress on` to allow them again. Each phone can silence progress independently in **Settings → Speak progress updates**. The phone speaks built-in phrases and tool announcements. A confirmed answer takes priority.

The host offers speech once per tool name per turn. Repeats and calls made with spoken progress disabled still show the name. A call during another tool announcement gets a visual cue only. Chat groups the visible names above the corresponding answer. Hidden calls stay private. Unsupported names use a generic activity label. Tool arguments and results never go into an announcement.

In `smart` and `full`, the host checks for new tool or approval activity every 18 seconds. It can ask OpenClaw for one short summary using OAuth quota. The summary input contains only generic activity labels. Prompts, private reasoning, tool arguments and results stay out of that request. Simple updates continue if the model is unavailable. Neither a draft nor a status update creates a notification or a saved message.

## Upgrade or remove OpenWaifu

Keep the same profile and state directory to preserve existing grants. Review `openclaw plugins inspect openwaifu` to identify the install source and version. Remove legacy 0.1.x model overrides as described above.

- **Launcher**. Run `npx openwaifu@latest install` to avoid selecting an old launcher on PATH. Repeating installation checks the existing plugin and leaves its version unchanged.
- **npm plugin**. Run `openwaifu update` with optional dependencies enabled. A version change or first plugin installation requests a safe restart of the running local Gateway. The launcher checks the new process and channel before pairing. A stopped existing Gateway stays stopped unless you approve startup. If the plugin is disabled, review its settings before using `openclaw plugins enable openwaifu`.
- **Local archive or source build**. Build or obtain the matching reviewed replacement. For example, on Linux x64 run `openclaw plugins install --force ./openwaifu-linux-x64.tgz`. This replaces the installed plugin. Check the source and selected profile first. The npm update command skips local archives.

If OpenClaw refuses to replace a hardlinked file, close other OpenClaw sessions and stop the Gateway before retrying. If replacement still fails, record your plugin settings and back up the profile first. Use `openclaw plugins uninstall openwaifu --dry-run` to inspect what will be removed. Uninstall the plugin, install the reviewed archive again and restore your agent and relay settings. Inspect the plugin before enabling it. The host identity and grants live in the profile’s `openwaifu/` directory, outside the plugin directory.

After a manual archive replacement, restart the Gateway with `openclaw gateway restart --safe`, then run `openclaw plugins inspect openwaifu --runtime` and `openclaw openwaifu doctor`. If the check fails, confirm the OS and CPU match the Node process, and reinstall the corresponding host with the plugin. Check the resolved launcher with `type -a openwaifu` on Bash or Zsh or `where.exe openwaifu` on Windows.

To **remove access**, disable alerts on the phone and run `openwaifu revoke` for each connection before uninstalling. Run `openclaw plugins uninstall openwaifu` to remove the plugin, then restart the Gateway. Run `npm uninstall -g openwaifu` to remove the launcher, or `npm uninstall -g --prefix "$HOME/.local" openwaifu` for a fallback install. Uninstallation may leave the PATH entry, host identity, grants and OpenClaw transcripts. A reinstalled plugin may still be disabled. Inspect it before re-enabling it.

## Check the running channel

Run `openclaw channels status --json` on the Gateway computer. The OpenWaifu account and summary report `running: true` once the service has started its Iroh hosts. This describes the host process, not whether a phone is online or a model can answer. If the host exits unexpectedly, check the Gateway logs. A disabled channel may be omitted from the list.

## Pair a phone

Run one of these commands in a private terminal.

| Command | Which agent the phone uses |
| --- | --- |
| `openclaw openwaifu pair` | Follows the host’s default, just like existing pairings. |
| `openclaw openwaifu pair alice` | Opens a separate connection for a second agent, `alice`, on the same Gateway. |

Use `openclaw agents list` to find an agent ID. An unknown ID leaves the last code intact. The host stores the selection when the phone redeems the code. The phone cannot choose an agent by editing the QR or a chat request. The original `--agent alice` flag also works.

**To add another agent on the same phone**, swipe up to **Add another OpenClaw**, tap **Scan QR code** and scan the new agent’s code. Swipe between the two connections. Use **Reconnect** only to refresh the same connection. The plugin starts a separate Iroh endpoint for another agent on demand. Each has its own codes, phone grants, history and notification credentials. One Gateway and one app installation can serve both.

With the launcher, run `openwaifu pair alice` to create a missing agent after confirmation or pair an existing one. Repeat the command for each additional phone. Scan each code before generating the next. Phones share the agent and workspace but keep separate conversation histories. With only the plugin installed, first use `openclaw agents add alice` if needed, then run `openclaw openwaifu pair alice`. A selected agent stays fixed if the default changes. Removing an agent stops chat and alerts for its dedicated connection.

Use `openwaifu onboard` for guided ChatGPT or Grok setup and pairing. It skips completed steps and waits for Gateway readiness. With multiple agents, choose the one to pair by number. The launcher no longer forwards arbitrary wizard options. The separate `openclaw openwaifu onboard` command invokes OpenClaw’s full wizard, which can change an existing configuration.

Scan the entire QR and white border in the app. **Pair only a phone you trust with your agent and its existing tools.** A code expires in five minutes, works once and replaces the previous code for that connection. Apple Terminal on a local Mac also shows a larger window. Use `--open` to request it or `--no-open` for terminal output only. `pair --json` prints a sensitive payload for local integrations.

The QR contains the host’s public Iroh ID, a one-time random token, expiry, protocol version and a public notification profile hint. A `device: 1` hint tells updated apps they can include their platform when pairing. The CLI includes a short display name as `label` when available, using the same identity lookup as paired phones. If the Gateway is offline, the CLI can still use a locally configured name. No relay URL, FCM token or push credential comes from the code.

Paired phones can refresh the name from the host without another scan. The host uses the selected agent’s configured identity, then its workspace identity from `agent.identity.get`, then its name in the agent list. The phone’s avatar selection never changes the agent.

### Revoke access

Run `openclaw openwaifu revoke` to select a connection and confirm. The picker shows the agent, a short phone ID and the app’s reported platform (iOS or Android). Older pairings show **Phone**. The platform is a display hint and never chooses the connection. **Cancel** and **No** keep all connections.

If a session cannot be resolved, `devices --sessions` prints valid sessions, identifies affected targets on stderr and exits with an error. For scripts, supply an exact target to skip the prompts.

```sh
openclaw openwaifu devices
openclaw openwaifu devices --sessions
openclaw openwaifu revoke PHONE_TARGET
```

The first command lists targets. The default connection uses the phone’s public ID. Additional connections use `alice/PHONE_PUBLIC_ID`. The second command lists session keys. Revocation removes only that target’s grant and saved capability, blocking new requests and outbound sends. OpenClaw retains the transcript under its normal policy. In-flight work may complete.

## Send a proactive message

Use OpenClaw’s built-in message command. Replace `PHONE_TARGET` with the exact target from `devices`, including the agent prefix when present. This sends a real message and may display a lock-screen alert. Avoid sensitive text in shell history.

```sh
openclaw message send --channel openwaifu --target PHONE_TARGET --message "Your report is ready."
```

The channel accepts direct text for one paired phone at a time. It verifies the grant and appends the message to the same history the phone reads. It can initialize a new conversation before the phone sends a first message. A successful send confirms the transcript write. The app can retrieve it on its next history refresh even if push is disabled or fails.

If OpenClaw reports that the message CLI has no explicit owner on a multi-agent host, configure `agents.defaults.systemAgent.agentId` in OpenClaw. The phone’s pairing still determines which session receives the message.

Each session uses `agent:<agentId>:openwaifu:<phone-public-id>`. The authenticated peer determines the phone ID. Phones paired without an explicit agent ID use `plugins.entries.openwaifu.config.agentId` when set, otherwise the configured system agent or OpenClaw’s default or sole agent. If there is no unambiguous default, pair with an explicit agent ID. Use `openclaw openwaifu devices --sessions` to check each phone’s current route. Set `channels.openwaifu.enabled` to `false` to disable the channel and Iroh service.

Incoming chat uses the Gateway’s `agent` RPC with delivery disabled. The direct reply goes back over Iroh. Text can contain up to 16,000 Unicode characters. A prompt can include up to four JPEGs of at most 2 MiB each and 4 MiB combined before base64 encoding. Select an image-capable model in OpenClaw for photos. History returns chronological user and assistant messages with session-specific image references. Internal activity, tool results and attachment bytes stay out of the history response.

The phone requests images separately over Iroh as they scroll into view. The plugin checks the paired session for each request and reads transcript artifacts through the Gateway. Local images must come from the agent’s workspace or OpenClaw’s generated or outbound media folders. Inbound uploads are available through the user’s transcript. JPEG, PNG, GIF and WebP images up to 12 MiB are supported. Images over 2 MiB use a smaller JPEG preview. Loading an external HTTPS image requires a tap and contacts the site from the host.

References are temporary. Reopen chat after a Gateway restart to refresh them. An image can become unavailable if OpenClaw removes the underlying media or blocks access.

Rebuild and reinstall the plugin, including its native host, and restart the Gateway for multiple photos, chat images and name refresh. Image downloads also require a new phone build with the updated Rust transport. Existing phones and plugins can still exchange text and single photos. An older host rejects a multiple-photo turn as a whole. Remove extra photos to retry with one or update that host.

## Optional notifications

For **official mobile releases**, the launcher automatically sets the hosted relay when it installs a missing plugin, including during onboarding or first pairing. The setting covers current and future agents on that Gateway. The launcher preserves custom settings and leaves existing installations alone, including when you update or pair another agent.

Enable notifications on your phone to receive alerts. Reply previews pass through the hosted relay, Firebase and, on iOS, Apple. To turn off forwarding for the whole Gateway, run `openclaw config unset plugins.entries.openwaifu.config.pushRelay`.

For previous installations or a direct plugin install that bypasses the launcher, enable the hosted relay with

```sh
openclaw config set plugins.entries.openwaifu.config.pushRelay https://push.openwaifu.app
```

When moving a host from the previous Worker address to this hostname, restart the Gateway and fully quit and reopen the app to refresh the host’s capability. Both addresses serve the same Worker, but a host binds its stored credential to the exact origin. If necessary, turn alerts off and back on for that connection. No new pairing is required.

For **self-hosted builds**, set up [your own relay](../relay/README.md#setup), build the phone app with `VITE_OPENWAIFU_PUSH_RELAY` set to its origin and configure the same address on the Gateway. Replace the example below.


```sh
openclaw config set plugins.entries.openwaifu.config.pushRelay https://relay.example.org
```

Reopen the app and allow notifications for each desired connection. The host and relay must both acknowledge registration. Use a canonical HTTPS origin without credentials, path, query or fragment. The plugin appends `/v1/notify` and refuses redirects. Invalid or missing configuration disables push.

The pairing command tells you whether the host has a relay configured. A successful pairing alone grants chat access. Both the relay and the host must acknowledge notification registration. If you start a separate connector, pass the operator’s OpenClaw configuration to `startBridge` and restart that connector after changing the relay. It can send direct reply alerts without the Gateway’s transcript feed. Proactive alerts require the feed.

The app registers its FCM token, platform and a random 256-bit capability with the relay. It sends only the capability over authenticated Iroh. It can refresh the credential or send an empty value to disable alerts. The host scopes the credential to a digest of the configured origin and ignores unscoped or mismatched credentials. Revoke the previous registration before switching relays.

The Gateway’s transcript listener sends final assistant text for the exact paired session. Direct replies also have an RPC fallback. Matching updates share an alert ID. Each preview carries a per-phone authenticated reference for verification, full-text lookup and duplicate suppression. Long previews end with an ellipsis. The relay, FCM and APNs on iOS can read previews.

If history updates but alerts do not arrive, check permissions, confirm both origins match and reopen the app. The Gateway logs relay HTTP status or network failure without credentials or message text. A successful relay request cannot confirm OS display.

## Transport and local checks

The Rust client and host use authenticated encrypted Iroh streams with `openwaifu/2` for live replies and `openwaifu/1` for older peers and other requests. The phone negotiates the version before sending a turn. Iroh discovery and transport relays are independent of notification delivery. The host uses a Unix socket on macOS and Linux or a Windows named pipe. A per-process secret authenticates requests to the bridge. No public Gateway port is needed. On Windows, use a private user profile so state files inherit its access controls.

Keep the profile’s `openwaifu/` state private. It contains the default host identity, a pending token digest and a file per paired ID in `phones/`. Each additional agent has equivalent state in `agents/<id>/`. Each grant stores the optional push credential and any explicitly selected agent ID. An optional empty `.ios` or `.android` file alongside the grant labels the platform. Rebuild and reinstall the plugin with its native host and restart the Gateway before pairing a specific agent. Older hosts do not understand agent bindings.

The native client ABI is declared in `transport/openwaifu.h`. Run `openwaifu_call` off the UI thread and release every result with `openwaifu_free`. For live chat, `openwaifu_call_stream` passes updates to a callback before returning the final result. See [the protocol](../PROTOCOL.md) for wire formats.

From the plugin directory run

```sh
npm test
npm run test:cli
```

The tests exercise pairing, replay rejection, device isolation, direct sends, chat, images, history and credential changes with a real loopback Iroh transport and simulated Gateway and notification delivery. The CLI check installs the local archive in a disposable profile and tests channel discovery, onboarding, QR output, labels, device listing and revocation. With mobile dependencies present it also decodes the terminal QR at two resolutions. With `expect` installed it exercises the real selection and confirmation prompts.

Use `./build.sh client` for the local native library or `ios`, `ios-simulator` and `android` with the relevant toolchain. For a same-machine test, `OPENWAIFU_LOOPBACK=1` logs a direct address and disables Iroh discovery and relays. It does not disable HTTP push. Leave `pushRelay` unset or use a mock receiver.

### Package checks

From the plugin directory run

```sh
npm run build
npm run pack:host
npm run pack:plugin
npm run test:packages
```

After packing, run `node test/reload.mjs /absolute/path/to/openclaw.mjs` from this directory to exercise live settings on the installed OpenClaw version. The test starts a disposable foreground Gateway and verifies six changes to streaming, spoken progress and heartbeat without replacing that process. On Windows, run it with ordinary user permissions.

`pack:host` checks the executable format and CPU. It creates a platform-specific npm dependency in `dist/` and a complete private plugin archive in `dist/local/`. For a cross-compiled binary, use `npm run pack:host -- linux-arm64 /path/to/openwaifu-host` with the matching target and path.

`pack:plugin` creates the portable `@strivd/openwaifu` plugin and the `openwaifu` launcher. Each optional host dependency is pinned to the plugin version. The package check uses a loopback npm registry to resolve the matching optional host automatically and exercises agent selection. With `expect` installed, the CLI suite also checks fresh installation, both OpenClaw approvals, missing native hosts and cancellation. The manual **Build OpenWaifu npm packages** workflow builds and tests on six native runners. It only produces artifacts. Keep the staging build private as described in the [project notices](https://github.com/strivd/openwaifu/blob/main/NOTICE.md).
