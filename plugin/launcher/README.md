# OpenWaifu

Use **Node.js 24 or later** on the Gateway computer. The plugin requires **OpenClaw 2026.9.9 or later**.

## Guided installation

Run this in a private terminal using the same account and profile as your Gateway.

```sh
npx openwaifu install
```

The installer keeps the `openwaifu` command and adds its directory to your user PATH if needed. Open a new terminal if PATH changed.

When the launcher first installs the plugin, it sets up `https://push.openwaifu.app` for every agent on the selected Gateway unless a relay setting already exists. Enabling notifications on your phone sends reply previews through that relay and the push providers. Run `openclaw config unset plugins.entries.openwaifu.config.pushRelay` to turn off forwarding. Updates and later pairings preserve that choice.

If you already have OpenClaw configured, run `openwaifu pair` after installation. If you quit during setup, run `openwaifu onboard` to resume. To add a second phone, run `openwaifu pair` again, select the same agent and scan the new QR on that phone. Each phone keeps its own conversation.

- **New profile** — If OpenClaw is missing, approve the [official installer](https://docs.openclaw.ai/install). Choose ChatGPT or Grok, complete OAuth and let OpenClaw verify the account with a short prompt. Approve the plugin installation and review OpenClaw’s capability prompt. The launcher announces and installs the local Gateway service for automatic startup at login or boot, waits for it to respond, then offers a private pairing QR. The platform may require permission to register the service.
- **Existing profile** — Review the agents, default model and saved subscription types. Installation skips baseline setup, login and model tests. It asks before adding a missing plugin, leaves disabled plugins alone and checks the native host. Run `openwaifu pair` when ready. Existing pairing codes stay untouched until you request another QR.
- **Missing executable with existing state** — Check your PATH and profile. The launcher stops to avoid reinstalling over a disconnected installation.

For scripts, `openwaifu install` requires an existing profile. Use `openwaifu install --accept-capabilities` only after reviewing the plugin permissions. OpenClaw may still require separate source approval. The launcher never forces plugin replacement.

Before its first shared configuration change, the launcher saves a private `openwaifu-*.bak` beside the selected OpenClaw config file if it exists. The printed backup path is sensitive. Compare the backup with the current configuration before restoring any settings. Backups exclude separate credential databases, workspaces and included files.

For a named profile, run `npx openwaifu install --profile work` and then `openwaifu --profile work pair`. Use the same `--profile work` option on subsequent commands or set `OPENCLAW_PROFILE`. You can also run `openclaw --profile work openwaifu devices` directly. Check any conflicting `OPENCLAW_STATE_DIR` or `OPENCLAW_CONFIG_PATH` overrides before proceeding.

## Resume and manage setup

Run `openwaifu onboard` after an interruption. It checks the selected profile, resumes a pending subscription setup and skips completed steps. The temporary `.openwaifu-onboarding` file beside the config stores only your provider choice. It is removed after the Gateway is ready. A stopped existing Gateway requires confirmation before startup. Installing a missing plugin or changing its version with `openwaifu update` requests a safe restart of the running local Gateway. The launcher waits for a new Gateway process and checks both the OpenWaifu channel and default account before issuing a QR. A deferred restart can take longer than the readiness check. Wait for it to finish before retrying pairing. Reinstalling the launcher with the plugin already present, pairing again and changing settings do not request a restart. If startup fails, retry in the terminal or inspect `openclaw gateway status --deep`. Interactive pairing waits for a responsive Gateway. On a new machine the launcher must be installed before these commands are available.

Run `openwaifu configure` and enter a number, then press Enter. Choose **1** for ChatGPT, **2** for Grok, **3** to change the primary provider, **4** to pair, **5** for web search, **6** for streaming, **7** for spoken progress, **8** for heartbeat, **9** to check or start the Gateway, **10** for diagnostics or **0** to exit. After subscription verification, confirm the default change and choose whether to pair. You can decline either step.

The menu refreshes after a change. It shows the configured provider, search, streaming, spoken progress, saved heartbeat preference and Gateway status. “OpenClaw default” means the plugin has no heartbeat preference. “Inactive” means spoken progress is enabled but streaming is off.

With live reload enabled, changing streaming, spoken progress or heartbeat refreshes only the OpenWaifu service. The Gateway keeps running. The phone may briefly reconnect and keeps its pairing. If OpenClaw reports a reload failure, the CLI checks the saved value before recommending a restart.

Both `progress` and `heartbeat` accept `on` or `true` to enable and `off` or `false` to disable, in the menu and in direct commands.

## Gateway heartbeat

Use option **8** or run `openwaifu configure heartbeat`. Choose **1** to enable, **2** to pause, or press Enter to leave it unchanged. For scripts, use either command directly.

```sh
openwaifu configure heartbeat true
openwaifu configure heartbeat false
openwaifu configure heartbeat on
openwaifu configure heartbeat off
```

This saves the preference for all agents on the selected profile. The updated OpenWaifu plugin restores it whenever the Gateway starts. If the Gateway is offline, the setting takes effect at startup. Existing intervals and active hours stay intact. On OpenClaw releases that use automations, the switch applies to default or migrated proactive jobs. It does not recreate deleted jobs or change unrelated automations. Leave the plugin setting unset to let OpenClaw manage the switch on its own. Use `--profile work` to select another profile.

## Set up in separate steps

With the launcher installed, run these commands in order. Substitute `openwaifu oauth grok` for the second command to use Grok.

```sh
openwaifu install openclaw
openwaifu oauth chatgpt
openwaifu install
openwaifu pair
```

The first command reuses an existing OpenClaw binary. It runs baseline setup only for an empty profile. It never adds a missing `main` to an existing roster. Use `openwaifu onboard` to finish setup interactively.

## Sign in and test a model

Choose one provider in a private terminal on the Gateway computer.

| Subscription | Command | Alias |
| --- | --- | --- |
| ChatGPT | `openwaifu oauth chatgpt` | `openwaifu oauth openai` |
| Grok | `openwaifu oauth grok` | `openwaifu oauth xai` |

If one OAuth account is saved for that provider, the launcher tests it without another login. Use `--login` to explicitly sign in again or select an account when several are saved. The launcher never chooses between multiple accounts automatically.

For ChatGPT, OpenClaw calls the account flow [Codex login](https://docs.openclaw.ai/providers/openai/authentication). Follow the browser or device-code instructions. OpenClaw also offers a separate token-sharing method called Sign in with ChatGPT (`siwc`). The launcher uses `oauth`. For [Grok](https://docs.openclaw.ai/providers/xai), enter the xAI device code in your browser.

OpenClaw saves the credentials for its default agent. The launcher uses OpenClaw’s profile-specific test and reports the verified model and agent. This uses the account's quota. The test sends no phone messages or chat history.

A plain OAuth command keeps an existing model. If the agent has no model, it makes the verified subscription primary. For a fresh ChatGPT login the launcher temporarily selects the embedded runtime for Astra to avoid unnecessary Codex installation.

Use `openwaifu oauth chatgpt --set-default` or `openwaifu oauth grok --set-default` to prefer the verified account on the default agent, set the global model and select OpenClaw’s native runtime. This replaces conflicting model and harness overrides on the current default agent. Other agents retain their explicit settings. Inherited defaults follow the global change. Codex stays installed and saved credentials are retained. The launcher checks the saved account order, model and runtime after applying the change.

If verification fails, check `openclaw models auth list` and `openclaw models status`. A sign-in may already be saved. The launcher leaves the default model unchanged if it cannot confirm which account answered. The tested model must belong to the selected provider’s GPT or Grok family and match any active model for that provider. Only the verified model can become the default. A change to the default agent or its model during verification stops the update.

## Web search and live replies

After installing the plugin, run `openwaifu configure` on the Gateway computer. Pick a number, or press Enter to keep a setting. Review the choices before confirming. Use `openwaifu configure search`, `openwaifu configure streaming` or `openwaifu configure progress` to change just one section. For named profiles, include `--profile work` on every command.

For example, these commands enable automatic search where unset and simple progress on the phone. With an explicit choice, the launcher skips the menu.

```sh
openwaifu configure search auto
openwaifu configure streaming simple
openwaifu configure progress on
openwaifu configure progress false
openwaifu doctor
```

### Search

Search settings affect **all agents in this OpenClaw profile**. Search providers receive queries and may apply usage limits or charges. Keep your existing settings if a search provider or tool policy was chosen for privacy reasons.

| Choice after `openwaifu configure search` | Effect |
| --- | --- |
| `auto` | Keep a pinned provider and explicit search preferences, including disabled settings. Where unset, opt in to live ChatGPT search. OpenClaw can auto-detect Grok from xAI OAuth. |
| `native` | Clear the provider selection, enable search and request live ChatGPT search. Eligible ChatGPT Responses models can search with the embedded OpenClaw runtime. Other models use OpenClaw auto-detection. |
| `grok` | Select [Grok](https://docs.openclaw.ai/tools/grok-search) as the managed provider. OpenClaw can reuse xAI OAuth or a configured xAI API key. A managed provider also takes precedence on ChatGPT turns. |
| `parallel-free` | Use [Parallel Free](https://docs.openclaw.ai/tools/parallel-search) without an API key. If needed, the launcher asks OpenClaw to install the Parallel plugin matching your OpenClaw version. Existing disabled plugins stay disabled. |
| `exa` | Add the separate, rate-limited [Exa MCP](https://exa.ai/mcp) tool `web_search_exa` for eligible agents. OpenClaw probes the server before saving it. Your regular `web_search` settings stay in place. |
| `exa-off` | Disable only the Exa MCP server added by OpenWaifu. |
| `off` | Disable native and managed `web_search` and the OpenWaifu Exa server. Retain the saved provider. Other MCP servers, custom server configurations, browser tools, URL fetching and X search remain independent. |

Use `openwaifu doctor` with the Gateway running to inspect the model, runtime and [search route](https://docs.openclaw.ai/tools/web) for the default OpenWaifu agent. An individual chat can use a different runtime. For example, a chat using the built-in OpenClaw runtime can use the profile’s live ChatGPT search even when the agent defaults to Codex. An offline check shows local settings only.

An available route still needs a working account and a successful query. To test a managed provider, run `openwaifu doctor --test-search`. This submits one query for “OpenClaw” under normal provider billing. For native search, ask the model to search for a recent event and link the sources in that chat. To verify that the OpenWaifu Exa server offers its search tool, run `openwaifu doctor --test-exa`. This connects to the server without submitting a query.

### Live replies

Fresh guided onboarding and confirmed default provider changes (`oauth chatgpt --set-default`, `oauth grok --set-default` or the numbered menu) enable `streaming: true` for the selected OpenClaw model and set OpenWaifu live replies to `full`. Drafts can change and optional activity summaries may use quota. Reconnecting or verifying an existing account leaves your choices alone.

The app follows each agent automatically. A model with `streaming: false` or an OpenWaifu mode of `off` delivers only the final reply. Agent-specific settings override inherited model settings. Changes take effect on subsequent turns once the service refreshes. No phone setting or new QR is required.

Use an updated phone app and host. Each choice after `openwaifu configure streaming` affects only OpenWaifu on this profile.

| Choice | What the phone receives |
| --- | --- |
| `simple` (default) | Short activity updates, such as “I’m calling the web search tool.”, with no extra model requests. |
| `smart` | Simple progress plus optional summaries on long turns. These use OAuth account quota and send only generic activity labels for summarization. If unavailable, simple progress continues. |
| `full` | Smart progress plus provisional text in Chat on supported runs. Drafts can change or disappear. The phone reads complete sentences as they arrive by default. Turn off **Settings → Early speech** to wait for confirmation. |
| `off` | Final replies only. |

With live replies enabled, visible tool starts appear immediately. Ordinary progress begins after five seconds and subsequent ordinary updates wait at least eight seconds. Use `openwaifu configure progress off` for silent updates or `openwaifu configure progress on` (the default) for built-in phrases and tool announcements. Each phone also has a **Settings → Speak progress updates** switch. Muting spoken replies silences automatic speech. You can still tap the speaker below an answer to hear it once.

Generated status summaries stay silent. Status and draft updates do not create history entries, unread counts or notifications. Smart and full modes use an explicitly configured utility model when available under OpenClaw policy. An empty `utilityModel` disables generated summaries. The launcher does not change the agent’s model, authentication or streaming settings for other channels.

## Pair a phone

Open a new terminal if PATH changed.

If you already have OpenClaw configured, run `openwaifu pair` after installation. If you quit during setup, run `openwaifu onboard` to resume. To add a second phone, run `openwaifu pair` again, select the same agent and scan the new QR on that phone. Each phone keeps its own conversation. Choose one command.

| Command | Action |
| --- | --- |
| `openwaifu update` | Update the npm-installed plugin and request a safe restart if its version changes |
| `openwaifu doctor` | Check host readiness, live replies and the search route |
| `openwaifu pair` | Choose or create an agent and display its QR |
| `openwaifu pair alice` | Pair `alice` or offer to create it if missing |
| `openwaifu onboard` | Resume setup and pair a device |
| `openwaifu devices` | List paired phone targets |
| `openwaifu devices --sessions` | Show their OpenClaw session keys |
| `openwaifu revoke` | Choose a connection and confirm revocation |
| `openwaifu help` | Show all commands and pairing options |

Find exact agent IDs with `openclaw agents list`. For example, an agent called Alice might have the ID `main`. In that case, use `openwaifu pair main`. In a terminal, `openwaifu pair` lists the available agents, **Create a new agent** and **Exit**. You can also choose option 4 in `openwaifu configure`.

Run `openwaifu pair alice` to skip the picker. If Alice is missing, confirm creation or type `n` to cancel. OpenWaifu backs up the profile and uses OpenClaw’s agent creation command with a separate workspace. The agent inherits the profile’s default model and uses OpenClaw’s normal credential inheritance. No login or copying of another agent’s conversation is requested. Use a fresh ID if an old workspace or pairing remains.

For another phone, run the same command again after scanning the first code. The same Iroh endpoint issues a fresh one-time code. Each phone gets its own conversation and can be revoked independently. Generating a new code invalidates the previous unscanned code for that endpoint.

Noninteractive and JSON commands never create agents. They keep the configured default unless you specify an ID.

The `pair` command still accepts `agent=alice`, `--agent alice` and `--agent=alice`. The shortcuts `openwaifu` and `openwaifu --agent alice` also generate pairing codes.

If the default is missing or ambiguous, choose a configured ID. For scripts, run `openwaifu install` before `openwaifu pair --json` so installation prompts cannot mix with the JSON. Use `openwaifu help pair` for command help and `openwaifu help onboard` for guided setup help. Neither generates a QR.

Scan the QR in OpenWaifu. It grants access to the selected agent and its tools, expires in five minutes and works once. Keep it private.

## Revoke a phone

Run `openwaifu revoke`. Use the arrow keys to choose a connection and press Enter. Check the agent, phone type and short ID, then choose **Yes** to revoke only that connection. Choose **Cancel** or leave the confirmation at **No** to keep access. Older pairings show **Phone** until paired again with an updated app and host.

For scripts, `openwaifu devices` lists full targets after pairing. Passing the exact target to `openwaifu revoke PHONE_ID` or `openwaifu revoke alice/PHONE_ID` **revokes immediately**. Keep any agent prefix shown in the list.

If a grant is damaged or its agent is unavailable, `openwaifu devices --sessions` still prints the valid sessions, reports affected targets on stderr and exits with a failure status.

## Global npm install

If npm's global commands already work, you can install the launcher and register the plugin separately.

```sh
npm install -g openwaifu
openwaifu install
```

The first command installs just the launcher. You can skip the second command if you run `openwaifu pair` or `openwaifu onboard` next. Either registers a missing plugin before continuing.

## Platforms and PATH

OpenWaifu supports macOS, Windows and glibc Linux (including Omarchy) on x64 and ARM64. Keep npm optional dependencies enabled for the native host.

When needed, `npx openwaifu install` updates your Windows user PATH or your Bash, Zsh, Fish or sh startup files. On macOS and Linux it uses `~/.local/bin` if npm's global directory is protected. After registration you can also use `openclaw openwaifu pair` in the current terminal.

## Upgrade and uninstall

For a launcher upgrade, use `npx openwaifu@latest install`. An unqualified npx command can reuse an older executable. If another copy takes precedence, check `type -a openwaifu` or `where.exe openwaifu` and put the intended bin directory first on PATH.

Inspect the plugin with `openclaw plugins inspect openwaifu`. Launcher installation leaves existing plugins at their current version. For an npm plugin run `openwaifu update`. For a local archive, review the matching replacement and use `openclaw plugins install --force ./your-archive.tgz`. When upgrading 0.1.x, remove any obsolete `plugins.entries.openwaifu.config.model` and `plugins.entries.openwaifu.config.imageModel` settings with `openclaw config unset`. After a manual replacement run `openclaw gateway restart --safe`, then `openwaifu doctor`.

If OpenClaw refuses to replace hardlinked files, stop the Gateway and close other OpenClaw sessions before retrying. If necessary, back up your profile, note the agent and relay settings, and review `openclaw plugins uninstall openwaifu --dry-run`. Uninstall the plugin, reinstall the reviewed archive in the same profile and restore those settings before enabling it.

For full removal, first disable notifications and revoke each connection with `openwaifu revoke`. Run `openclaw plugins uninstall openwaifu` and restart the Gateway. The host identity, grants that were not revoked and transcripts can persist. If reinstalling, inspect the plugin and use `openclaw plugins enable openwaifu` only if you want to enable it again.

Remove only the launcher with `npm uninstall -g openwaifu` or, for the fallback location, `npm uninstall -g --prefix "$HOME/.local" openwaifu`. This leaves the shared PATH entry, plugin and pairings in place.
