# Building OpenWaifu

Run from this directory with Node 24 and npm. Keep the sibling packages, plugin and Assets folders in place.

```sh
npm ci
npm test
npm run build
```

The web preview shows the pairing page and avatar picker. Scanning, native key storage, notifications and Iroh pairing require the native app. The default app ID is `com.strivd.openwaifu`. A build signed for this ID updates earlier OpenWaifu installs in place. Earlier builds with the `.community` suffix retain separate storage and require fresh pairing in the new app. For a custom reverse-domain ID, set `OPENWAIFU_APP_ID` before the first native sync. Use a fresh generated project when changing identifiers. Leave the ignored native folders out of commits.

## Official release builds

Maintainers can use [the signed mobile release workflow](release/README.md) to build a hosted Android APK and a TestFlight-ready iOS IPA from `main`. The workflow uses the production signing identities, Firebase clients and gated speech model. For a local build, continue below.

## Native speech setup

Both apps use NeuTTS Mini 1 on the CPU. Hiyori and Ren have separate presets. The six abstract avatars share Ren’s voice. Local replies and the eight prerecorded onboarding previews work offline. The native app keeps its existing PocketVoice bridge name for compatibility.

With Fish Audio off, **Settings → Speech language** controls local replies and Read Aloud on this phone. **Automatic** chooses a language for each segment on the device. You can select English, French, German, Spanish, Portuguese, Italian, Korean, Chinese or Japanese. Choose a language explicitly for ambiguous short phrases or Japanese written entirely in kanji. This changes pronunciation and does not translate text. Both presets come from English recordings, so accents can vary.

Before the first native build, accept the [NeuTTS Mini 1 terms](https://huggingface.co/neuphonic/neutts-mini-1). Install the Hugging Face CLI and run the following commands on your build machine.

```sh
hf auth login
hf download neuphonic/neutts-mini-1 --revision 0d00c58515ae2063ef41a9781a64005a0bab6ed0 \
  --include 'neutts-backbone-q8_0.gguf' --include 'neutts-decoder-q8_0.gguf' --include 'japanese/*'
```

Alternatively, set `OPENWAIFU_NEUTTS_DIR` to a directory containing the two model files and the complete `japanese/` dictionary directory. [Native sync](native/speech.mjs) checks every SHA-256 hash and bundles the weights, presets, transcripts and license notices. Neither the Hugging Face token nor the cloning encoder ships in the app.

Put CMake (tested with 3.22.1), Ninja, Git, Python 3, curl, tar and unzip on your PATH. First sync builds the pinned [NeuTTS runtime](https://github.com/neuphonic/neutts/tree/4041ce56190932e061ba9103e3175ddc9f29e868/runtime) with telemetry disabled. Allow several minutes for ICU and the ARM CPU variants. Subsequent syncs reuse `.cache/neutts`. Remove that generated directory to rebuild after changing toolchains. Review the [speech credits](native/speech/NOTICE.txt) and the NeuTTS Open License 1.1 commercial revenue threshold before distributing a build.

## iOS

Use an Apple silicon Mac with Xcode selected and stable Rust installed. The app requires iOS 16 or newer. For a simulator build, run

```sh
rustup target add aarch64-apple-ios-sim
OPENWAIFU_IOS_TARGET=simulator npm run native -- ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -destination 'generic/platform=iOS Simulator' -configuration Debug CODE_SIGN_IDENTITY=- ARCHS=arm64 build
```

Keep simulator signing enabled for keychain entitlements. For a physical iPhone, install the `aarch64-apple-ios` target, use `OPENWAIFU_IOS_TARGET=device` and select a signing team for this app ID. The native sync prepares the local speech model and the Hiyori and Ren voice presets. See [speech credits](native/speech/NOTICE.txt).

For a local iOS build with a different Hiyori voice, set `OPENWAIFU_HIYORI_VOICE_DIR` before running `npm run native -- ios`. Keep the directory outside the checkout. Supply `Hiyori.mtv` and its exact English reference transcript in `Hiyori.txt`, a matching `Hiyori-preview.wav` greeting and `Hiyori-levels.txt` (one digit from 0 to 9 per 1/30 second of audio). Unset the variable and sync again to restore the bundled voice.

## Android

Use JDK 21, the Android SDK with platform 36 and NDK r28. Set `JAVA_HOME`, `ANDROID_HOME` and `ANDROID_NDK_HOME`. The debug APK targets ARM64.

```sh
rustup target add aarch64-linux-android
cargo install cargo-ndk --locked
npm run native -- android
(cd android && ./gradlew app:assembleDebug)
```

If you installed CMake with the Android SDK, add `$ANDROID_HOME/cmake/3.22.1/bin` to PATH. The first local render after installation extracts the model and language data into the app’s private code cache for memory mapping. This requires about 205 MB of additional storage including the Japanese dictionary. If Android cannot render speech, the reply opens in chat.

To exercise both local voices on a connected ARM64 phone, use the instrumentation test with the default application ID. This renders test sentences without playing audio.

```sh
(cd android && ./gradlew app:assembleDebug app:assembleDebugAndroidTest)
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class com.strivd.openwaifu.LocalSpeechTest com.strivd.openwaifu.test/androidx.test.runner.AndroidJUnitRunner
```

The browser preview uses an installed local voice when available. All eight avatars have bundled introductions on both platforms. The six abstract avatars each use a different greeting recorded with the Ren voice preset. All three styles of an avatar share its greeting.

Edit [introductions.json](src/voices/introductions.json) for both bundled and Fish Audio previews. With `neutts==2.0.0` installed in a Python environment and the model cached by Hugging Face, run `HF_HUB_OFFLINE=1 python3 native/render-previews.py` to regenerate the eight WAVs and their mouth movements. Commit the updated recordings and levels together.

## Optional Fish Audio voices

On iOS and Android, open **Settings → Fish Audio**, paste your API key and tap **Save and enable**. The setting applies to every connection on this phone. Fish Audio is off by default. Turn off **Use Fish Audio** to stop sending speech requests and switch back to the bundled voices. Choose **Replace** to update the key or **Remove** to delete it. Opening and closing Settings keeps the current reply playing.

The app stores the key in the iOS Keychain or in encrypted Android storage backed by the Keystore. Only the native player retrieves the saved key for requests. While enabled, the phone sends spoken text directly to Fish Audio, including avatar introductions, manual replays, spoken notifications and any enabled progress updates or early drafts. Unselected agents’ queued replies stay on the phone until played. If a request fails before playback, the app tries the on-device voice for that reply.

**Stream audio** starts playback as audio arrives. With **Early speech** enabled, complete sentences from a live draft can play before confirmation. Turn off **Early speech** to stream audio only after confirmation. Turn off **Stream audio** to skip drafts and buffer each audio response in full. Long replies are split into bounded requests. Both modes work with hosts that send only a final answer.

The native players request 24 kHz mono PCM using [Fish Audio’s text-to-speech API](https://docs.fish.audio/features/text-to-speech) and the `s3-pro-free` model. Service limits apply. The [voice catalog](src/fishAudio.ts) uses the original hosted voices for Hiyori and Ren (Miles), plus Ethan for Strivd, Sarah for Prism, Adrian for Stack, Selene for Tide, Laura for Ink and Jordan for Jarvis. An avatar keeps its voice across styles.

## Spoken replies

Tap the speaker below the bell to mute or unmute spoken replies for all agents on this phone. Muting immediately stops the current voice. Waiting replies and replies received while muted stay available in chat. Unmuting applies to future replies. Newly paired agents use the same setting.

When upgrading from a version with separate switches, the app starts muted if any agent was muted. Unmute once to enable speech for everyone. Avatar choices and notification permissions stay separate.

**Settings → Speak progress updates** is on by default and applies to all agents on this phone. It requires spoken replies and a host with live replies and spoken progress enabled. If the turn is quiet for five seconds, the avatar can speak one of 20 rotating lines. Ordinary updates are spaced at least eight seconds apart. Tap **Stop** during a progress line to silence updates for this turn. The answer takes priority and can still play. Generated activity summaries stay silent.

When OpenClaw reports a visible tool call, its name appears immediately, even when speech is muted. The avatar can say “I’m calling the web search tool.” This can interrupt a thinking line. Simultaneous calls stay visible in Chat while the first tool announcement plays. Subtitles clear when speech ends.

In **Chat**, a tool row above the answer shows the first tool name. Tap the row when it has a chevron to see the rest. **Copy response** copies the original text, including Markdown and links. **Read aloud** plays the selected answer in the current voice and changes to **Stop reading** during playback. Manual playback works even with automatic speech muted and leaves that preference unchanged.

The app reads replies one sentence at a time. Speech and live subtitles skip web addresses and citation markers. Linked words in a sentence are still read aloud. Chat keeps the original links. The app keeps titles, decimals and time abbreviations together. Unusually long sentences split at a clause or word boundary where possible. On Android, the player uses each sentence’s measured audio duration to align word highlighting with the full message.

**Settings → Early speech** is on by default for all agents on this phone. With [full streaming](../plugin/launcher/README.md#live-replies), the avatar can start speaking once the first sentence and the beginning of the next arrive. The phone adds new sentences to the same player and reads the remaining text when the answer is confirmed. Single-sentence replies and hosts without drafts still work as before.

Drafts can change. If OpenClaw withdraws or rewrites text sent to the player, the phone stops that audio and waits for the confirmed answer. You may already have heard part of the draft. Turn off **Early speech** to wait for confirmation every time. The phone can still prepare the opening silently. **Speak progress updates** controls tool announcements and status phrases separately.

With the on-device voice on iOS, the app can start reading a long opening sentence at the first suitable clause break, including after a short greeting. The player checks each part and trims excess silence at its edges. Playback starts once 1.5 seconds of audio are ready or the reply is complete, whichever comes first. This lets a single word play immediately while giving a short opening sentence time to buffer its follow-up.

During playback, the app starts rendering the next part whenever less than ten seconds of audio remain. This includes up to three seconds scheduled on the player. The rest stays in memory. If synthesis takes longer than the available audio, the player can still run dry. When audio resumes, the local iOS log records the estimated underrun duration in milliseconds under the `Speech` category, without reply text or audio.

Phones with at least 4 GB of memory load the bundled model while the agent is thinking. While the app is in the foreground, it can silently prepare the beginning of other agents’ waiting replies. The selected reply gets priority between renders. Once waiting agents have playable openings, the model can prepare one additional part per reply, up to three parts in total. The cache discards these extra parts before openings. A switch can reuse a render already in progress. Each agent keeps its own queue, and preparing audio never marks a reply read or starts playback.

Prepared audio stays in memory, keyed by voice, text and whether the part ends the reply. The cache holds up to 12 parts or 30 seconds of audio and clears when the model unloads on backgrounding, memory pressure or a minute of inactivity. An evicted reply stays queued and can render again.

Hiyori reads times, standalone decimals and counts such as “1, 2, 3” using a spoken form while captions retain the original spelling. If the model produces invalid, unusually long or broken audio, the app retries once with the same voice. If that fails, open chat to read the answer. Rebuild the native app to update the iOS voice engine.

After generating the iOS project, run `tests/speech-simulator.sh <booted-simulator-UDID>` on a Mac to check the bundled model with synthetic lines, a Hiyori → Ren → Hiyori switch and three waiting agents. This runs synthesis without speaker output or microphone input.

### Crackle throughout Hiyori’s replies on iPhone

**Confirmed fix in build 39 (`a7557b3`).** An iPhone 13 mini user confirmed that Hiyori’s playback EQ cleared the crackle throughout “testing testing 1 2 3”. Ren already sounded clear. The earlier changes to counting and word endings in build 38 left this distortion audible. The simulator showed no digital overload or dropped speech, so the exact physical cause remains unverified.

Keep both cuts in [`HiyoriEQ`](native/SpeechAudio.swift) at 24 kHz. They reduce the lower midrange by 6.5 dB at 380 Hz (Q 0.50) and sibilance by 3 dB at 8 kHz (Q 0.68). [`VoiceStream`](native/PocketVoice.swift) applies the EQ before the final sample clamp, keeps filter state across 50 ms buffers and starts fresh for each reply. Ren bypasses it. The mouth animation uses the original signal.

If the crackle returns, run `npm test` for the [filter response checks](tests/speech-audio.swift), then compare Hiyori and Ren on the phone at the same volume using the test phrase and a normal reply. The simulator alone cannot verify the speaker.

## Dictation

Press and hold the center of the portrait, the area below it, or the empty message field. **Hold to speak** appears on each cold launch until the first reply. After three voice holds without a reply, it returns until the next reply. Switching agents or returning from the background keeps the same count.

Start speaking when **Listening…** appears and the edge lights up. Supported phones also give a short haptic cue. The newest three lines appear in the center as you speak. Release to send the full confirmed transcript with the current agent’s draft and attached photos. Hold the camera to frame a photo and release silently to attach it, or speak during the capture to send a question.

The app checks permission as soon as you press. If access is already granted, a portrait hold can start recognition after 100 ms. The message field and first-time permission prompts keep a 150 ms delay to allow taps. Lifting your finger or starting a swipe before the hold takes effect cancels it. Native recognition starts only after the hold is confirmed and, for a photo, after the preview opens. The app keeps no audio files. iOS requests on-device recognition when the selected locale supports it. On Android 12 and later the app prefers on-device recognition. If the service or language is unavailable before listening starts, it can fall back to the configured system recognizer. That service and iOS recognition for other locales may use the network.

Rebuild the native app after updating the dictation bridge. On iOS, keep holding while you pause between phrases. The preview shows the latest lines while the bridge keeps the whole transcript, even if iOS finishes one recognition task and starts another. Release stops the microphone. The app sends once after the last correction, or uses the best text received if the recognizer stays silent for 1.5 seconds after release.

Each hold has a session ID. Cancelling discards that hold’s input. If recognition fails or the bridge doesn’t deliver a result within two seconds of release (or Android’s end-of-speech event), any partial text stays in the draft for review.

Run `npm test -- tests/native-build.test.ts tests/walkie.test.ts tests/app.test.ts` to check the flow. On macOS the native tests feed synthetic phrases, timings and task completions to the Swift session. The app tests use a mock recognizer and camera. To check microphone timing on an iPhone, hold through several pauses, repeat a phrase, and release during silence. Verify one complete message arrives. Repeat with a cancellation and confirm the next hold starts empty.

## Switching agents while waiting

Swipe to another agent after sending a spoken or typed question. A hollow dot beside an arrow means the neighboring agent is thinking. A red badge counts messages from that agent that you haven’t heard or visited. Drag the page number to see the counts on the switcher and the selected portrait. Previewing an agent leaves its count intact. Opening the agent or hearing its reply clears the badge without discarding queued speech. The app remembers recent alert IDs to avoid counting the same notification twice.

When another agent finishes, a brief banner at the top shows its name and avatar. Tap it to switch to that agent, or keep working and return later. Banners appear one at a time and keep the message private. They wait until you finish recording or close the agent picker or settings.

Previewing agents in the picker keeps the current voice playing. Choosing another agent stops it, just like switching with the arrows or a swipe. Return to an agent to hear its waiting replies in order. If you return early, playback starts when the reply arrives. Switching away before audio starts keeps the reply queued. Once speech starts, returning won’t replay it. When speech is muted, tapping the banner opens the answer in chat.

Tap **Stop** above the captions to end the current spoken reply. Later replies keep the same voice setting. On iOS the player goes silent immediately, and the decoder stops at its next audio block.

Locking the phone stops audio. If you return to the same agent while waiting for a reply, the app resumes that request’s spoken updates. It can catch up on the most recent line if it is less than eight seconds old and still relevant. If the answer arrived while the screen was off, the app reads it once when you return. An answer that already started playing stays stopped.

Other agents’ queues and notification previews stay silent on wake. The queue lives in memory for this app session. It stores no audio and clears when the app exits or the connection is removed.

## Configuration

- Native sync reads Rust sources from `../plugin/transport` and model data from `../Assets/Avatars/Live2D`. Override with `OPENWAIFU_TRANSPORT_DIR` and `OPENWAIFU_LIVE2D_DIR` for local development. Keep custom source folders outside generated output.
- Push is opt-in. See the [self-hosting instructions](../relay/README.md). No Firebase client configuration or relay address is required to build, pair or chat. Keep relay credentials off the phone.

### Optional notifications

**Official releases** use `https://push.openwaifu.app`. Set `OPENWAIFU_HOSTED_FIREBASE_PROJECT` to the hosted sender's project ID and `OPENWAIFU_FIREBASE_DIR` to the matching Firebase client directory. Keep the default app ID. Leave `VITE_OPENWAIFU_PUSH_RELAY` unset. iOS also requires `OPENWAIFU_APNS` for the signing profile. The launcher configures this origin for new plugin installations. For existing or manually installed plugins, [check the Gateway’s relay setting](../plugin/README.md#optional-notifications).

**Self-hosted builds** use the following setup. Leave `OPENWAIFU_HOSTED_FIREBASE_PROJECT` unset. An explicit `VITE_OPENWAIFU_PUSH_RELAY` takes precedence. Empty or invalid values disable alerts.

1. Deploy the [self-hosted relay](../relay/README.md) and configure each participating OpenClaw host with the same HTTPS origin.
2. Set `VITE_OPENWAIFU_PUSH_RELAY` to that origin before the native build. Set `OPENWAIFU_FIREBASE_DIR` to an external directory containing your Firebase client file for the app ID, either `google-services.json` on Android or `GoogleService-Info.plist` on iOS. Keep server credentials exclusively in the Worker.
3. For iOS, set `OPENWAIFU_APNS` to `development` or `production` to match a push-enabled signing profile. Rebuild the app. A generic wildcard profile is suitable for testing without alerts.
4. Open the bell or turn on **Notifications** in **Settings**. The first opt-in requests system permission and enables alerts for all currently paired agents. After that, each switch controls just its own agent. New agents inherit alerts when at least one existing agent has them enabled. If push setup is pending, the phone can also show a local preview for a reply that arrives while the app is in the background. This requires the phone to keep the connection alive. On Android, switching away during an enabled chat starts a short foreground service so Android can keep the network available. A quiet “Waiting for a reply…” notification may appear until you return or the last pending request finishes. Remote push still requires the host to accept registration.

#### Sender portraits

Upgrade the Worker and reopen the app once. The phone caches each enabled agent’s display name and selected thumbnail locally. It refreshes them when the saved avatar or name changes. An agent without a label uses the avatar’s name. If the image is unavailable, the alert still shows the cached name. An unknown sender ID leaves the original alert intact.

On iOS, the app requests a banner and sound for foreground replies, subject to system notification settings. If Firebase starts before the APNs token arrives, the app retries registration when the token becomes available.

APNs builds generate a [notification service extension](https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications) called `ReplyNotification`. To sign for a device, use the same team for both targets.

- Enable Push Notifications and [Communication Notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications) on the main app ID.
- Register the extension ID `<appId>.ReplyNotification`. Enable App Groups for both targets and assign `group.<appId>.portraits` to both. Refresh the provisioning profiles. Keep the build and marketing versions identical across targets.
- The extension uses an incoming message intent for the sender image and name. iOS controls the app badge, grouping and preview visibility. To retain ordinary alerts while setting up signing, generate the iOS project with `OPENWAIFU_NOTIFICATION_PORTRAITS=0`.

Android push builds register a [Firebase messaging service](https://firebase.google.com/docs/cloud-messaging/android/receive-messages) to display replies from local artwork while the app is closed. Android 9 and newer use the sender’s messaging icon. Android 8 uses a large notification icon. With the app open, Android also posts reply notifications to the Messages channel while the app updates its history and unread counts.

## Check an upgrade

1. Open a build with a saved single connection. The app should restore that page, the selected portrait and the local voice preference. A locked secure store should offer a retry.
2. Swipe up and add a different host using its QR. A repeat scan of the first host should leave both pages intact. Use **Reconnect** to update an address hint without creating a duplicate. Drag the right-side number to preview each agent, release to switch, and check that the order stays the same.
3. Send a different message on each page. Check that replies and captions stay with their page, especially after swiping during a request. Drafts and photos are kept in memory per host until sent, deleted or the app exits.
4. Open chat, scroll through history and swipe left to return. Reopen it and check the photos and any image-only replies. Tap an image to expand it. External images should wait for a tap. Change an avatar and restart. Check the saved page, background, agent name and reduced motion. The generated iOS and Android apps request portrait orientation on all current pages. Tilt should still move the avatar. The app asks the active paired host for its configured name. Older or offline hosts keep the cached label or a numbered fallback.
5. Release the camera silently on each page to build one set of photos. Remove one, edit the prompt, then try a send with the host offline. The photos and prompt should still be editable. Check chat before retrying an uncertain send. Older hosts support one photo at a time.
6. On a push-enabled build, enable alerts once for all paired hosts, test alerts in the foreground and with the app closed, and check each bell’s history. With the phone locked, check that two different agents show their respective portraits and previews. Tap each alert and verify the correct chat opens. Change one avatar and check the next alert. Remove one connection. Verify the other host still receives alerts and retains its own records. Test host-side revocation separately.

### Upgrading an existing installation

The [hosted relay](../relay/README.md#hosted-relay) moved to `https://push.openwaifu.app`. An upgrade from the original Worker address preserves existing registrations, including pending token changes and revocations. No re-pairing is needed. Older release settings that select the original Worker now use the new address.

For self-hosted builds, use the same app ID, signing team, Firebase registration and relay origin. Upgrade the [relay](../relay/README.md#upgrading-an-existing-relay) before adding hosts. If your previous single-host build used a fixed profile 1 origin and stored no relay URL, set `VITE_OPENWAIFU_LEGACY_PUSH_RELAY` to that exact previous HTTPS origin when building the upgrade. OpenWaifu can then reuse that grant only if the new relay matches. Leave this unset for new deployments. Never point it at a different service.
