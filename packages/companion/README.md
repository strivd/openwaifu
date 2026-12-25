# Companion components

This private npm workspace package is consumed directly from source. It provides Vue components for the scanner, chat, captions and controls, plus OpenClaw pairing, request handling, speech input, photography, Markdown and alert verification. It never needs to be published to a registry.

The standalone app supplies its Capacitor transport to `createChannel` and passes the history function to `History.vue`. It commits its connection list after successful pairing. The existing `createOpenClaw` adapter retains its single-host save callback for other clients. A QR can request a supported push profile. The app decides whether a relay has been configured.

Install this directory as a local file dependency. Resolve Vue and the other peer dependencies from the consuming application. Run the integration tests in `mobile/` after editing the package.
