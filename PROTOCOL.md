# OpenWaifu protocol

## Identity and pairing

The phone and the OpenClaw host each keep a stable private Iroh identity. The terminal QR contains a UTF-8 JSON object with the following fields.

| Field | Value |
| --- | --- |
| `v` | Integer `1` |
| `host` | The host's public Iroh endpoint ID, 64 hex digits. A numeric `@IP:port` hint is optional. |
| `token` | 32 random bytes encoded as 64 hex digits |
| `expires` | Unix time in seconds, five minutes after issuance |
| `label` | Optional display name from the configured agent, up to 64 UTF-8 bytes. It has no role in routing or authentication. |
| `device` | Optional integer `1`. The host accepts a platform hint during pairing. |
| `push` | Optional numeric profile hint `1`. Older codes omit it. Neither form enables notifications or names a relay. |

The host keeps a digest for a single outstanding code. Issuing a new code replaces the previous one. The first successful redemption authorizes the authenticated phone ID, which the host reads from the Iroh connection. The phone remembers the host after successful redemption. Keep the QR private. It grants access to the configured agent and its tools. Revocation removes that phone’s grant and any saved push capability. Subsequent requests require a new grant.

## Transport

The base protocol is `openwaifu/1` over an authenticated encrypted Iroh stream. Each exchange has one UTF-8 JSON request and one JSON response. The Rust transport limits requests to 6 MiB and responses to 4 MiB. Errors have a string `error` field.

| Request | Successful response |
| --- | --- |
| `{"type":"pair","token":"<token>"}` | `{"ok":true}` |
| `{"type":"identity"}` | `{"label":"<configured name>"}` or `{"label":null}` |
| `{"type":"chat","text":"Describe this","image":"data:image/jpeg;base64,..."}` | `{"text":"<Markdown>","alertId":"<optional alert ID>"}` |
| `{"type":"photos","text":"Compare these","images":["data:image/jpeg;base64,...","data:image/jpeg;base64,..."]}` | `{"text":"<Markdown>","alertId":"<optional alert ID>"}` |
| `{"type":"history"}` | `{"messages":[{"role":"user","text":"..."},{"role":"assistant","text":"..."}]}` |
| `{"type":"push","capability":"<64 hex>"}` | `{"ok":true}` |

When the QR contains `"device":1`, an updated phone can include `"platform":"ios"` or `"platform":"android"` in the pairing request. Older codes use the original request. The host stores this optional, self-reported label only after successful redemption and removes it on revocation. It helps identify a connection in the revoke menu. Authentication and routing never depend on this label. The phone sends no device name or model.

Only pairing is available to an unrecognized phone. Prompts accept up to 16,000 Unicode characters. The phone requires a nonempty prompt. The wire protocol also accepts empty text when photos are present and the bridge supplies `[Image]` for the Gateway.

The phone can refresh a saved label with `identity`. The host selects the agent exactly as it does for chat, then checks its configured identity, workspace identity and agent list name in that order. Only a display name of up to 64 UTF-8 bytes is returned. A missing or unsupported identity response leaves the phone’s cached label or numbered fallback in place.

Use `chat` for text alone or one optional `image`. Use `photos` for an ordered `images` array of two to four JPEG data URLs. Each JPEG can contain up to 2 MiB of decoded bytes and the total cannot exceed 4 MiB. The request limit includes base64 expansion and JSON escaping. The phone and host validate the entire selection before the bridge sends one `agent` RPC with the attachments in order. Older hosts reject the distinct `photos` request. Update the OpenWaifu plugin on the host to send multiple photos. The phone never retries with fewer photos or just the text.

The configured OpenClaw model must support images. OpenClaw 2026.9.9 accepts 25 MiB Gateway frames and images up to 6 MiB by default. A lower `agents.defaults.mediaMaxMb` or the model's own limits can further restrict attachments. OpenClaw may store large images as managed media.

The Gateway uses `agent:<agentId>:openwaifu:<phone-public-id>` for chat, history and proactive messages. History returns visible text in chronological order, preserving Markdown and excluding raw tool calls, private reasoning and image bytes. Gateway retention applies. The plugin reads at most 20 pages and keeps the most recent whole messages that fit.

An assistant history row or a final reply may include `"tools":["web_search","web_fetch"]`. This optional field carries up to 64 distinct visible tool names in first-use order. The host omits the field when it would exceed the response budget. Tool labels never form separate messages.

The standalone phone sends only the prompt and optional photos. Selecting an avatar or voice changes local presentation. The community host ignores the legacy `companion` field. It adds no system prompt, model override or agent tools. The shared Rust codec retains the v1 wire types for existing clients. Unsupported actions fail before agent execution.

A phone can pair with many hosts. The app indexes each page by the 64-digit Iroh public ID. It accepts an updated socket hint only when reconnecting that same ID. The host checks the phone's grant on every exchange. Removing a page on the phone leaves the host's grant intact until the operator revokes it.

### Live replies

For a live `chat` or `photos` request the phone offers both `openwaifu/2` and `openwaifu/1` during the Iroh handshake. The host prefers version 2 when its bridge enables streaming. Only after negotiation does the phone send the same single request shown above. A version 1 peer receives ordinary traffic. Negotiation adds no probe or second turn, and a failed or interrupted request is never resubmitted. Pairing and all other operations stay on version 1.

Version 2 returns UTF-8 JSON objects, each followed by LF, on the same bidirectional stream. Zero or more updates precede exactly one final frame and end of stream.

| Example frame | Meaning |
| --- | --- |
| `{"type":"status","text":"Searching the web…"}` | Replace the temporary activity line. |
| `{"type":"delta","text":"The first result"}` | Replace the provisional text with this complete snapshot. An empty string clears it. |
| `{"type":"answer","text":"The first result is ready."}` | Committed assistant text available for early playback. |
| `{"type":"final","reply":{"text":"The first result is ready."}}` | The normal authoritative reply, including any images, alert ID or error. Clear temporary state. |

The host can select a short spoken update by sending a `status` that exactly matches a phrase in the phone’s [built-in list](plugin/progress.json). A visible tool start in this run immediately sends `I’m calling the “web_search” tool.` or the display-only `Tool · web_search` for silent or repeated calls. The phone also accepts `I just called the “web_search” tool.` from older hosts. Both peers require a name matching `[a-zA-Z][a-zA-Z0-9_-]{0,47}`. No arguments, paths or results are included. The phone reads separators as spaces.

To read a status aloud, the phone requires spoken replies and spoken progress to be enabled. All other statuses, including generated summaries, are display-only. A committed answer takes priority over progress audio.

Some runtimes mark the end of a commentary segment with `stopReason: "stop"` while tools are still running. An intermediate segment cannot authorize an `answer` frame, a push alert or an assistant history entry. For mirrored assistant records the host waits for a terminal record before sending an `answer` frame. The final response is sufficient if no such record arrives.

Activity and provisional text are never persisted in history, counted as unread or sent to the push relay. With Early speech enabled (the mobile default), the selected agent may speak complete sentences from a `delta` before confirmation. The phone appends only the new portion of a matching snapshot and closes the player with the remaining text from `answer` or `final`. Withdrawal or a conflicting prefix cancels provisional playback. Previously spoken words cannot be withdrawn. With Early speech off, only `answer` or `final` can start answer playback. A disconnect or malformed stream cannot promote a preview to a completed reply. Updates are limited to 64 KiB each, 1,024 frames and 4 MiB in total, excluding LF. The final reply has its own 4 MiB limit. The host rechecks the grant and agent binding before forwarding each frame. On revocation or a changed route, further answer content is withheld.

The host offers version 2 only when its local bridge sets `OPENWAIFU_STREAM=1`. A negotiated request sets `stream: true` in the authenticated local socket envelope alongside `key`, `phone` and `request`. The bridge returns the same LF-delimited frames. Neither the request itself nor the pairing record needs an additional field.

## Native interfaces

The [Capacitor bridge](mobile/src/native.ts) serializes `request({host, request})` through the [Rust C ABI](plugin/transport/openwaifu.h). Native code runs `openwaifu_call(path, host, request)` off the UI thread, reads the owned UTF-8 JSON response, and always releases it with `openwaifu_free`. The path points to a private phone identity file excluded from backup.

The optional `streamId` on the Capacitor call identifies a single pending request locally. `openwaifu_call_stream` delivers borrowed update strings to a callback on the calling thread. Native code copies each string into a `replyUpdate` event with the same ID and resolves the original promise with the final response. Listeners ignore other IDs and updates after completion. The ID never crosses Iroh.

The bridge stores the ordered connections and separate per-host notification bindings in iOS Keychain or Android Keystore-backed encrypted preferences. The phone never needs an OpenClaw Gateway token.

## Notifications

The launcher configures the official relay on first plugin installation unless a relay setting already exists. The standalone plugin requires a configured relay and phones must enable notifications before registering. Pairing, chat, photos, proactive messages and history work independently. For self-hosted alerts, set the host’s `plugins.entries.openwaifu.config.pushRelay` and the mobile build’s `VITE_OPENWAIFU_PUSH_RELAY` to the same trusted HTTPS origin. See [self-hosting](relay/README.md#setup). Only local configuration can select a destination. Redirects are refused. The app rejects unknown QR profiles before consuming the grant.

After explicit opt-in and OS permission, a configured phone registers its FCM token, platform and a fresh random 256-bit capability per host with the [relay](relay/README.md#protocol). It keeps pending and acknowledged tokens in secure storage for retries, rotation and revocation. Additional registrations on the same token need proof of an existing active grant at the relay. Only the new host’s own capability travels to that host via Iroh. Disabling alerts or removing a page retires its grant independently. The phone confirms setup after both the relay and host acknowledge it. A disabled community host rejects nonempty capabilities. An empty capability always clears the paired phone’s stored value. Revoked capabilities cannot register again.

The phone saves the configured origin with its binding. The host records the origin’s SHA-256 digest alongside the capability in the phone grant. A [hosted build](relay/README.md#hosted-relay) recognizes the previous Worker address as an alias of `https://push.openwaifu.app` and updates saved bindings on sync. Only an upgrade build that identifies the previous origin can reuse an unscoped phone registration. Credentials remain isolated across different relay services. Neither side discovers the other’s configured origin over the wire. Revoke previous registrations before switching services.

Final assistant replies trigger a visible notification. The host sends the capability as a bearer credential and a JSON body with `text` and `ref`. The preview is the trimmed reply, clipped on a grapheme boundary with an ellipsis if its JSON string exceeds 1,200 UTF-8 bytes. Cloudflare, FCM and APNs on iOS process this preview. The plugin excludes prompts, attachments, commentary, reasoning and tools from the payload.

The alert ID is a 13-digit Unix millisecond timestamp, a dot and 16 random lowercase hex digits. Direct replies can include this ID as `alertId`. A transcript event and its corresponding RPC reply share one ID.

The phone may register a random [portrait ID](relay/README.md#protocol) for each grant. The relay includes that ID in reply alerts so the operating system can display the cached sender name and portrait without opening the app. The ID carries no authority for routing, playback or history. The host’s alert format and signature stay the same.

- Define `mac(s)` as lowercase hex HMAC-SHA256 of the UTF-8 string `openwaifu/alert/v1/` followed by `s`, keyed with the 32 decoded capability bytes.
- For an intact reply, `prefix = id`. For a clipped reply, `prefix = id + "." + mac(id + "\n" + full)`, where `full` is the trimmed original answer.
- The reference is `prefix + "." + mac(prefix + "\n" + text)`. A newline in these expressions is a single LF. The relay knows the capability, so this binds playback to the current registration without providing end-to-end secrecy.

On the main screen a verified tap opens that host’s conversation through Iroh. While reading chat, taps for another host cannot change the active connection. An unverified or legacy tap can only open history silently when exactly one connection exists and it has notifications enabled. Tray checks on launch and wake only update the inbox. They never switch pages, request chat history, start speech or mark an alert as spoken. Before speaking the phone checks the reference against an active binding. If clipped, it matches the full answer against assistant history and falls back to the verified preview. A local list of up to 128 recent IDs suppresses repeat playback.

Notification history is separate from playback. The phone saves only the signed alert ID and verified preview for each active host, deduplicating foreground receipts, taps and alerts still in the OS tray on launch or resume. It cannot recover alerts the OS removed before the app saw them. There is no count limit or shared eviction. Each host has a separate SQLite database excluded from backups, with iOS complete file protection or Android Keystore-encrypted previews. The bell reads 25 entries at a time without requesting permission. Disabling alerts keeps existing entries. Removing the connection deletes its database. Failed writes retry in memory until removal or app exit, subject to available device storage.

OpenClaw can deliver an outbound direct message to a paired phone using the `openwaifu` channel and the public phone ID. The channel writes the message to the existing conversation or initializes one if needed. A successful write makes it available through history. Push is best effort and runs separately from the transcript write.
