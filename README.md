# OpenWaifu

OpenWaifu connects your iPhone or Android phone to one or more OpenClaw hosts over Iroh. Each host has its own page, conversation and local display preferences. OpenClaw supplies the agent, model, memory, tools and permissions.

## Quick start

On the computer running OpenClaw, use Node.js 24 or newer and run

```sh
npx openwaifu install
```

Follow the prompts to install the [OpenWaifu launcher](https://www.npmjs.com/package/openwaifu) and register the plugin. Running `npx openwaifu` on its own shows the available commands. On an existing Gateway, run `openwaifu pair` to display a QR code.

Visit [OpenWaifu](https://openwaifu.app/) or [Open Husbando](https://openhusbando.app/) to see both characters. Both sites use the same app and plugin.

## Before building the phone app

The repository includes Hiyori and Ren, the six abstract avatars, eight spoken introductions and both voice presets. Follow the [NeuTTS setup](mobile/README.md#native-speech-setup) once on the build computer. Native sync verifies and copies the model weights and language data into the app so the phone can speak offline.

A fresh launcher install sets the Gateway’s hosted relay. A phone built without Firebase configuration supports direct chat but cannot receive remote push. For notifications, follow the [phone setup](mobile/README.md#optional-notifications) and [Gateway setup](plugin/README.md#optional-notifications). Use matching Firebase client files and relay settings, configure APNs on iOS, and enable notifications on the phone.

## First run

1. Complete the quick start above or [install from source](plugin/README.md#from-source). Use the same account and profile as your Gateway. Start the Gateway if it is stopped.
2. [Build the phone app](mobile/README.md). On **Add OpenClaw**, swipe the avatar or use the arrows to choose one. The picker starts on the first unused avatar. You can reuse any avatar. For abstract designs, choose **Original**, **Reduced** or **Outline** at the top.
3. Choose **New install** or **Already installed** and copy the command to your computer. If your agent ID differs from the suggested name, substitute your ID. Run `openwaifu pair` to select an agent or `openwaifu pair alice` to pair a specific agent. If the ID is missing, confirm creation in the terminal. Tap **Scan QR code** and scan the entire code. Keep it private. It grants access to the selected agent and can only be used once.
4. Swipe up on the main screen to add another computer. Each connection keeps its position. An empty pairing page always follows the last connection. Use the arrows or plus button to navigate without swiping.

## Using the app

- The avatar page shows the avatar and OpenClaw agent on one line, such as **Hiyori · Atlas**. Swipe down on the Settings or Notifications header to close the sheet. You can also pull down from the top of the list.
- Hold the number on the right and slide up or down to preview other agents. Release to switch. You can also tap the number, then tap an index or use the arrow keys and Enter. Close the preview to stay on your current page.
- Swipe right or tap **Chat** for the current host’s conversation, including your photos and images from the agent. Tap a photo to expand it. External images load only when you tap **Load external image**. Chat refreshes when you open it. Swipe left to return.
- Visible tool calls appear as they start. Your avatar can announce a tool immediately or speak a short thinking update after five seconds. Turn off **Settings → Speak progress updates** to hear only answers. With [full streaming](plugin/launcher/README.md#live-replies), open **Chat** to read a draft as it arrives. By default, the phone reads complete sentences as they arrive. Drafts can change. Turn off **Settings → Early speech** to wait for the confirmed answer.
- In **Chat**, tap the tool row above an answer to see additional tool names. Use the copy or speaker button below an answer to copy the full text or read it aloud.
- During spoken replies, chat highlights the same word as the live subtitles. You can open Chat or preview agents in the picker while you listen. Selecting another agent stops the current voice and plays any waiting replies from the agent you chose. Tap the speaker below the bell to mute or unmute spoken replies for **all agents**. Muting stops current speech. Unmuting applies to future replies.
- Type a message, or press and hold the center of the portrait or anywhere below it to dictate. The prompt changes to **Listening…** when the microphone is ready. Release to send.
- Hold the camera button and release silently to attach a photo. Repeat for up to four photos, then type or dictate a question. Speaking during the last capture sends the set with your question. Tap a thumbnail’s close button to remove it. Both pages share the same draft for this connection. Photos need an image-capable model. Update the [host plugin](plugin/README.md#build-and-install) for multiple photos and automatic agent name refresh.
- Tap the bell below **Settings** to see verified notification previews for that connection. Select an alert to open its chat. Returning to the app leaves unread alerts silent. Tap a system notification to hear that reply if voice is enabled. The phone keeps alerts in pages of 25 until you remove the connection, subject to available storage. Opening the list leaves notification permissions unchanged. Alerts that the OS removes before the app sees them may be missing.
- In **Settings**, choose an avatar and notification preferences for each connection. Each avatar has a matching backdrop across the main page and chat. Hiyori uses Carbon and Ren uses Moonrise. Reduce Motion disables the animated background effects. Changing avatars keeps the same OpenClaw agent and conversation. Android and iOS bundle distinct on-device voices for Hiyori and Ren. Strivd, Jarvis, Prism, Stack, Tide and Ink use the Ren preset and have Original, Reduced and Outline variants. Voice playback works without an additional download.
- To use a distinct online voice for each of the eight avatars, open **Settings → Fish Audio**, paste your own API key and tap **Save and enable**. This sends spoken text to Fish Audio. Switch **Stream audio** off to wait for confirmed replies and buffer audio before playback. Turn off **Use Fish Audio** to return to on-device voices. Opening Settings keeps the current reply playing.
- Use **Reconnect** with a fresh QR from the same host. To remove a page, confirm **Remove connection**. This clears the local entry and requests push revocation. The host retains its transcript and phone grant. To revoke access on the computer, run `openclaw openwaifu revoke`, choose the connection and confirm with **Yes**.

The plugin runs on the user's computer and relies on the user's OpenClaw configuration. No separate OpenWaifu account, hosted voice account or push service is required. The phone's speech recognition and the configured Gateway model may use network services. When the launcher first installs the plugin, it configures the [hosted relay](relay/README.md#hosted-relay) for all agents on that Gateway. If you enable phone notifications, the relay and push providers process reply previews. You can [disable forwarding or use your own relay](plugin/README.md#optional-notifications).

## Source layout

| Directory | Responsibility |
| --- | --- |
| [mobile](mobile/) | Standalone Ionic Vue app and native build tools |
| [packages/companion](packages/companion/) | Shared UI, motion, pairing, capture and conversation client |
| [plugin](plugin/) | OpenClaw CLI, host, Iroh transport and C interface |
| [relay](relay/) | Optional self-hosted notification Worker |
| [Assets/Avatars](Assets/Avatars/) | Hiyori and Ren runtime models and distribution notes |
| [website](website/) | Landing page, app tour and GitHub Pages build |

The [wire protocol](PROTOCOL.md) describes what the host and phone accept. For proactive messages use the [OpenClaw channel](plugin/README.md).

## Contributing

Start with [the contributor guide](CONTRIBUTING.md) for local setup and checks. Report sensitive issues privately using [the security policy](SECURITY.md).

The app source includes Hiyori and Ren, eight voice previews and two local speech presets. The launcher, plugin and native host npm packages exclude these app assets. The [Apache-2.0 license](LICENSE) covers project-owned code. See [NOTICE.md](NOTICE.md) for separate asset and dependency terms.

## Verify

Use Node 24, npm, stable Rust and the native build tools required by your platform. From the repository root, run `./scripts/verify.sh` for package checks, mobile tests and production build, plugin and Iroh tests, and local Worker tests. Run `./scripts/verify.sh --cli` with the matching OpenClaw command installed to test terminal QR decoding, installation and revocation in a disposable profile.

The first build downloads dependencies and the Live2D runtime. Build outputs and credentials stay outside source control. Use the [release checklist](OPEN_SOURCE_PLAN.md) before distributing source, app builds or npm packages.
