# OpenWaifu notification relay

This optional self-hosted Cloudflare Worker sends a final OpenClaw reply preview through FCM HTTP v1. Pairing, chat, history and scheduled messages work without it. The template leaves public routes and Firebase configuration disabled. Official releases use the [hosted relay](#hosted-relay).

Only the phone supplies an FCM token. The registered platform determines the channel or APNs topic. The host supplies the visible body and an authenticated reference. The Worker, FCM and APNs on iOS can see the preview. Avoid logging request bodies, authorization headers and service credentials. An empty body from an older plugin still triggers a generic alert.

## Hosted relay

Use `https://push.openwaifu.app` as the base URL. The phone appends `/v1/register` or `/v1/revoke`. The host appends `/v1/notify`. The [two public origins](hosted.json) reach the same production Worker and the same `REGISTRY` binding. Existing apps and hosts can keep using the original address. Both addresses must serve requests directly because clients reject redirects.

For production deployments, keep these fields in the private Wrangler configuration for the existing Worker. Keep its Firebase secret, rate limits and Durable Object migrations intact.

```json
{
  "name": "openwaifu-relay",
  "workers_dev": true,
  "routes": [{ "pattern": "push.openwaifu.app", "custom_domain": true }]
}
```

Use the [setup instructions](#setup) below for a separate self-hosted deployment. Never add an unrelated Worker to the hosted origin list. That list determines which service can receive existing registration credentials.

## Setup

Run `npm ci` and `npm test` here with Node 22.19+ or 24. Tests use the example configuration with local workerd, SQLite, a temporary signing key and mocked Google services. They require no deployment, account or credentials.

1. Create a dedicated Firebase project and register your native app IDs. Enable the [Firebase Cloud Messaging API](https://firebase.google.com/docs/cloud-messaging/send/v1-api). Give a dedicated service account permission to send messages, e.g. Firebase Cloud Messaging API Admin. Keep its JSON key outside the repository.
2. For iOS, [upload the APNs authentication key to Firebase](https://firebase.google.com/docs/cloud-messaging/ios/get-started) and enable Push Notifications for your signed app. Android uses the `openwaifu_messages` channel. Use your own Firebase client files for the [native build](../mobile/README.md). Both platforms require OS permission.
3. Copy `wrangler.example.jsonc` to the ignored `wrangler.jsonc`. Choose your own Worker name and two distinct numeric rate-limit namespace IDs unused by other applications in your account. Set `vars.IOS_BUNDLE_ID` and `vars.ANDROID_PACKAGE_NAME` to the corresponding native app IDs. Leave an unused platform blank. Missing or invalid IDs disable FCM requests for that platform. Keep the SQLite Durable Object binding and migration. Configure an HTTPS route on your domain or explicitly enable the Worker’s development subdomain. Public routes are off in the template.
4. Check the bundle locally with `npx wrangler deploy --dry-run`. For deployment, use your own authenticated Wrangler session and supply the entire service account JSON **as a string** in the [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) named `FIREBASE_SERVICE_ACCOUNT`.

```sh
(
  set -eu
  umask 077
  dir=$(mktemp -d)
  trap 'rm -f "$dir/relay.json" && rmdir "$dir"' EXIT
  jq -Rs '{FIREBASE_SERVICE_ACCOUNT: .}' < /secure/service-account.json > "$dir/relay.json"
  npm run deploy -- --secrets-file "$dir/relay.json"
)
```

Use the same trusted HTTPS origin in the phone build and each OpenClaw host you want to enable. Replace `https://relay.example.org` below with your origin, using a lowercase hostname and no credentials, path, query or fragment. The clients append the API paths and refuse redirects. Never put the service account key in the app, Gateway, build environment, source control or logs.

```sh
openclaw config set plugins.entries.openwaifu.config.pushRelay https://relay.example.org
# Run in mobile/ with the matching native Firebase configuration.
VITE_OPENWAIFU_PUSH_RELAY=https://relay.example.org npm run native -- android
```

The mobile setting is public build-time configuration. On iOS, build with the notification entitlement for your signing profile. A QR cannot supply or change the origin. Allow OS notifications and enable alerts separately for each desired connection. Disabling alerts or deleting a connection revokes that host’s grant. Denying OS permission and reopening the app revokes all grants on this phone. The phone retries outstanding changes on relaunch or resume. To stop sending previews from a Gateway, remove its relay setting.

Before switching to a different relay service, disable notifications for all connections while the old app and old relay can still communicate. A new configuration cannot revoke a credential at the previous relay. Re-enroll using the new app and host configuration.

### Upgrading an existing relay

Deploy the Worker before rolling out [sender portraits](../mobile/README.md#sender-portraits). Existing phones keep receiving standard alerts. A portrait-capable app can update an existing grant when it opens. If an older Worker rejects the new field with HTTP 400, the app retries the original registration format.

Deploy the new Worker before enabling a second host on a phone. Keep the same origin, `REGISTRY` binding, `Registry` class and Wrangler migration history. The existing SQLite object upgrades its table in a transaction on startup, replacing the unique token constraint with a lookup index. Existing encrypted tokens, rate limits, inactive grants and revocation records survive. Older single-host clients can keep using the original requests. The mobile app reuses a previous secure registration only for the same host identity, profile and configured relay.

## Protocol

POST over HTTPS without query parameters. Use `Content-Type: application/json` for JSON bodies (8 KiB max). Success is `200 {"ok":true}`. Errors are `{"error":"..."}`.

| Caller and operation | Path | Authorization | Body |
| --- | --- | --- | --- |
| Phone registration | `/v1/register` | None | `{"token":"<FCM>","platform":"ios","capability":"<64 hex>"}` or use `"android"` |
| Additional host on a registered token | `/v1/register` | None | Same registration fields with a fresh capability and `"sibling":"<live capability on this token>"` |
| Phone token rotation | `/v1/register` | `Bearer <previous FCM token>` | New token, unchanged platform and capability, plus `sibling` when the new token already holds a grant |
| Host alert | `/v1/notify` | `Bearer <capability>` | `{"text":"Tea time","ref":"<alert reference>"}` |
| Phone revocation | `/v1/revoke` | None | `{"token":"<last registered FCM token>","capability":"<64 hex>"}` |

Alert bodies are limited to 1,600 bytes. The JSON string for `text` is limited to 1,200 UTF-8 bytes including quotes and escapes. The Worker rejects unknown fields and malformed [references](../PROTOCOL.md#notifications). The phone verifies the reference before speaking. Both platforms receive `data.openwaifu`. Android also receives the preview in `data.openwaifuText` for tap intents and the reference as its notification tag for tray lookup.

Phones that support local portraits include an optional `portrait` field on registration and rotation. Its value is a random 32-character lowercase hex ID per grant. SQLite stores that ID and clears it on revocation. The host cannot select it. The Worker echoes it as `data.openwaifuPortrait` on reply alerts. The phone keeps the name and image locally and uses the ID only for display. It still authenticates taps using the signed reference.

For these grants, APNs receives `mutable-content: 1` and Android receives a high-priority data message so the app can show the sender. Omitting the field on registration restores ordinary alerts. Bodyless sends always use the generic system alert.

Generate 32 random bytes on the phone **per host**. Store each hex capability, acknowledged token and any pending token in secure storage. Register before sharing only that host’s capability through the paired `push` request. Never send a phone token or sibling capability to a host. The phone matches signed previews against its enabled grants. A tap without a match can open history silently only when there is a single paired host with notifications enabled.

The first grant on an unclaimed token trusts possession of the FCM token. FCM validation-only checks new tokens without sending an alert and cannot attest device ownership. Adding a grant to a claimed token requires a live `sibling` for that token and platform. The relay checks this proof again after FCM validation. When the FCM token changes, rotate one grant first. Use that acknowledged capability as proof for the others, each with its own previous token in the authorization header. A retry of an already committed registration succeeds even if the original sibling has since been removed.

Serialize changes. Retry an interrupted registration or rotation with the same token and capability until acknowledged. To revoke after a lost acknowledgement, try the pending token first, then the acknowledged token on `409`. Revocation permanently retires only that capability and is idempotent. Also clear the host's capability with `{"type":"push","capability":""}`. Generate a fresh one to re-enable. Already submitted alerts may still arrive.

- `409` indicates a binding conflict, missing or invalid sibling proof, or incorrect previous token. `422` indicates a rejected FCM token. FCM `UNREGISTERED` disables delivery (`410`, then `404`) but the phone can still rotate using its saved token. A revoked capability cannot register again.
- [Edge limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) are per IP, route and location, approximately 12 management requests or 30 notify requests per minute. Each capability also allows three immediate sends, then one per ten seconds globally. Back off on `429`. Treat `502`/`503` as service failures. Never block chat or blindly retry a send.

SQLite stores SHA-256 digests and an AES-GCM encrypted token. The relay derives the encryption key from the random capability with a separate domain prefix. Revocation clears token material and retains the capability digest to prevent reuse. SQLite never receives chat data, sender-selected alert content or Google credentials.
