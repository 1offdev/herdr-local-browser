#!/bin/sh
set -eu

project=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
native="$project/mods/local-browser/native"
sdk=$(xcrun --sdk "${SDKROOT:-macosx}" --show-sdk-path)
mkdir -p "$project/dist"
build=$(mktemp -d "$project/dist/.build-webview.XXXXXX")
trap 'rm -rf "$build"' EXIT
trap 'exit 1' HUP INT TERM

for arch in arm64 x86_64; do
    xcrun swiftc -O -sdk "$sdk" -target "${arch}-apple-macosx13.0" \
        "$native/Browser.swift" "$native/HerdrPlacement.swift" -o "$build/$arch"
done

helper="$build/herdr-webview"
xcrun lipo -create "$build/arm64" "$build/x86_64" -output "$helper"
codesign --force --sign - --identifier dev.herdr.mods.local-browser "$helper"
codesign --verify --strict --all-architectures "$helper"
mv -f "$helper" "$native/herdr-webview"
