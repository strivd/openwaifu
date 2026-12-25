#!/bin/bash
# Run after npm run native -- ios, with an already booted simulator.
set -euo pipefail
cd "$(dirname "$0")/.."
simulator=${1:?Specify a booted simulator UDID}
test -d ios/App/App/LocalSpeech || { echo 'Run npm run native -- ios first.' >&2; exit 1; }

work=$(mktemp -d "$PWD/.cache/speech-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
ln -s "$PWD/ios/App/App/LocalSpeech" "$work/LocalSpeech"
# Match the single Swift file used by native.mjs, with no UI or microphone.
cat native/SpeechAudio.swift native/LocalSpeech.swift tests/speech-simulator.swift > "$work/main.swift"
slice="$PWD/ios/App/CapApp-SPM/NeuTTS.xcframework/ios-arm64-simulator"
xcrun --sdk iphonesimulator swiftc -O -target arm64-apple-ios16.0-simulator \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  -F "$slice" -framework NeuTTS -Xlinker -rpath -Xlinker "$slice" \
  "$work/main.swift" -o "$work/check"
xcrun simctl spawn "$simulator" "$work/check"
