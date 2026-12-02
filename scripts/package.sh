#!/bin/sh
set -eu

CDPATH= cd "$(dirname "$0")/.."
root=$(pwd -P)
name=herdr-local-browser
mod=mods/local-browser

mkdir -p dist
stage=$(mktemp -d "$root/dist/.package.XXXXXX")
trap 'rm -rf "$stage"' 0
trap 'exit 1' HUP INT TERM

bundle="$stage/$name"
mkdir -p "$bundle/$mod/native"
cp -p LICENSE README.md RECIPE.md install.mjs preview.png "$bundle/"
for file in mod.json link.js annotate.js browser-connection.mjs native-session.mjs windows-session.mjs windows-placement.mjs \
    preview.mjs sandbox-files.mjs sandbox-ports.mjs sandbox-source.mjs \
    remote-forward.mjs remote-files.mjs remote-split.mjs ssh-source.mjs; do
  cp -p "$mod/$file" "$bundle/$mod/"
done
cp -p "$mod"/native/*.swift "$mod"/native/*.cs "$mod/native/herdr-webview" "$bundle/$mod/native/"
chmod 755 "$bundle/$mod/native/herdr-webview"
node "$bundle/install.mjs" --print-file-manifest > "$bundle/mod-files.json"

(cd "$stage" && zip -q -X -D -r -T "$name.zip" "$name")
mv -f "$stage/$name.zip" "$root/dist/$name.zip"
printf 'Created %s\n' "$root/dist/$name.zip"
