#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/transport"
if [[ $(uname -s) == Darwin && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
fi
case "${1:-host}" in
  host|test) exec node ../scripts/build.mjs "${1:-host}" ;;
  mac|client)
    cargo build --locked --release --lib
    ;;
  android)
    : "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the Android NDK}"
    cargo ndk --platform "${ANDROID_API_LEVEL:-26}" -t "${ANDROID_ABI:-arm64-v8a}" build --locked --release --lib
    ;;
  ios|ios-simulator)
    export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-15.0}"
    triple=aarch64-apple-ios
    if [[ "$1" == ios-simulator ]]; then triple=aarch64-apple-ios-sim; fi
    cargo build --locked --release --target "$triple" --lib
    ;;
  *) echo "Usage: $0 host|test|client|mac|android|ios|ios-simulator" >&2; exit 2 ;;
esac
