# Official phone builds

[Build signed OpenWaifu apps](../../.github/workflows/mobile-release.yml) produces an installable Android ARM64 APK and an iOS IPA for App Store Connect. Both include the two Live2D characters, six Canvas avatars, speech presets, pinned NeuTTS model and hosted push configuration. The workflow creates artifacts only. Publishing a GitHub Release, uploading to App Store Connect and inviting TestFlight users are separate steps.

For a personal build, follow the [native build guide](../README.md). The release workflow runs only from `main` in `strivd/openwaifu`.

## Configure the release environment

Create the GitHub Actions [environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) `mobile-release`. Restrict deployments to the **branch** `main`. Add a trusted release reviewer where available. Review the exact commit, dependencies and workflow before allowing access to credentials.

Use the following environment settings. File secrets ending in `_BASE64` contain the single-line base64 encoding of the complete file. Use the original production signing keys to preserve upgrades. Never upload a Firebase service account, APNs private key or relay credentials. The Firebase **client** settings ship on phones.

| Scope | Name | Value |
| --- | --- | --- |
| Shared variable | `OPENWAIFU_HOSTED_FIREBASE_PROJECT` | Firebase project ID used by the [hosted relay](../../relay/README.md#hosted-relay) |
| Shared secret | `HF_TOKEN` | Read token authorized for [NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) after accepting the terms |
| Android secret | `ANDROID_GOOGLE_SERVICES_JSON_BASE64` | Firebase Android client `google-services.json` for `com.strivd.openwaifu` |
| Android secret | `ANDROID_KEYSTORE_BASE64` | Release keystore containing the APK signing key |
| Android secrets | `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Keystore password, key alias and key password. Set both passwords even if identical. |
| iOS secret | `IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64` | Matching iOS client `GoogleService-Info.plist` |
| iOS secrets | `IOS_DISTRIBUTION_P12_BASE64`, `IOS_DISTRIBUTION_P12_PASSWORD` | Password-protected Apple Distribution certificate and private key exported together as a PKCS#12 file, and its password |
| iOS secret | `IOS_APP_PROFILE_BASE64` | App Store Connect provisioning profile for `com.strivd.openwaifu` |
| iOS secret | `IOS_EXTENSION_PROFILE_BASE64` | App Store Connect provisioning profile for `com.strivd.openwaifu.ReplyNotification` |

To upload a file directly with an authenticated GitHub CLI, run a command like this from the checkout, substituting the correct path.

```sh
base64 < /path/to/google-services.json | tr -d '\n' | gh secret set ANDROID_GOOGLE_SERVICES_JSON_BASE64 --env mobile-release --repo strivd/openwaifu
```

Both iOS profiles must include the same Apple Distribution identity, team and `group.com.strivd.openwaifu.portraits` App Group. Enable production push and Communication Notifications for the app. Register the APNs authentication key in Firebase. Follow the [push setup](../README.md#optional-notifications) and [Apple signing guidance](https://docs.github.com/en/actions/how-tos/deploy/deploy-to-third-party-platforms/sign-xcode-applications). Development, ad hoc and enterprise profiles cannot be used for TestFlight.

## Build and verify

1. Confirm the [release checks](../../OPEN_SOURCE_PLAN.md) on the intended commit. Review the NeuTTS distribution terms and asset notices. Anyone signed into GitHub with [read access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts) can download workflow artifacts. Treat these builds as public.
2. In **Actions → Build signed OpenWaifu apps → Run workflow**, select `main`, the desired platform, a version such as `1.0.0` and an unused build number from 1 to 9999. Use a higher number than prior releases. The same number sets Android’s version code and both iOS build numbers. Each platform requires only its own settings plus the two shared settings. For a rehearsal, select **Verify signed builds without uploading downloadable artifacts**. This runs all signing and verification steps and leaves the binaries on the ephemeral runner.
3. Inspect each job. A missing input, incorrect app ID, mismatched project, absent relay, failed signature or missing model stops that platform’s release. The signed artifact includes a SHA-256 checksum. Download and unzip it within seven days and run `shasum -a 256 -c *.sha256` in the extracted directory.
4. Install the APK on an ARM64 Android phone. Upload the IPA to [App Store Connect](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/) for TestFlight. Test upgrades, offline speech, both characters and remote notifications from a paired Gateway on physical devices. A successful build verifies packaging and signing. Delivery still depends on the live relay, Firebase and APNs.

To test release input checks locally without credentials, run `python3 -B -m unittest discover -s release` from `mobile/`.
