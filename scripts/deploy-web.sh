#!/usr/bin/env bash
# Publishes the web page and the wasm modem to easypal.org/app/.
#   scripts/deploy-web.sh [wasm-dir] [target]
# wasm-dir: where hamdrm.mjs and hamdrm.wasm are (default modem/build-wasm). Every other <id>.mjs and
#           <id>.wasm there (the other modes' modems, built by modem/modes/<id>/build.sh) goes up too.
# target:   rsync destination (default $DEPLOY_TARGET, else ubuntu@easypal.org:/var/www/easypal.org/www/app/).
#           The CI deploy key is locked to the app folder by rrsync, so CI passes "ubuntu@easypal.org:".
# Only the page goes up: web/*.html, *.css, *.js, the manifest, icons/, licenses/, winlink/ and modes/ (each mode's .js and .css). The .mjs files in web/ (dev server, hybrid relay,
# FTP client) run under Node and stay off the site. Files in app/ that are no longer part of the
# page are deleted. DRY_RUN=1 shows what would change without changing it.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
wasm="${1:-$root/modem/build-wasm}"
target="${2:-${DEPLOY_TARGET:-ubuntu@easypal.org:/var/www/easypal.org/www/app/}}"
for f in hamdrm.mjs hamdrm.wasm; do
  [ -s "$wasm/$f" ] || { echo "missing $wasm/$f: build the wasm modem first" >&2; exit 1; }
done

stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/wasm"
cp "$root"/web/*.html "$root"/web/*.css "$root"/web/*.js "$root"/web/*.webmanifest "$stage/"
cp -R "$root/web/icons" "$stage/icons"
cp -R "$root/web/i18n" "$stage/i18n"   # the page's languages (i18n.js)
mkdir -p "$stage/licenses" && cp "$root"/web/licenses/*.txt "$stage/licenses/"   # the GPL-3 text and the third-party notices (about.html links them)
mkdir -p "$stage/winlink" && cp "$root"/web/winlink/*.js "$root/web/winlink/VENDORED.md" "$stage/winlink/"   # the Winlink mailbox and its message layer (MIT notice in VENDORED.md)
(cd "$root/web" && find modes \( -name '*.js' -o -name '*.css' \) -not -path '*/test/*' | while read -r f; do mkdir -p "$stage/$(dirname "$f")"; cp "$f" "$stage/$f"; done)
# The hybrid relay people run on their own computer (easypal.org runs none), as one file.
node "$root/scripts/bundle-relay.mjs" "$stage/easypal-relay.mjs"
node --check "$stage/easypal-relay.mjs"
cp "$wasm"/*.mjs "$wasm"/*.wasm "$stage/wasm/"   # hamdrm, and each mode's modem beside it
# Every module the page imports must be in the upload (paths are relative to the importing file).
while read -r js; do
  for m in $(grep -hoE "(from |import |new URL\()'\.\.?/[^']+'" "$js" | grep -oE "\.\.?/[^']+" | sort -u); do
    [ -f "$(dirname "$js")/$m" ] || { echo "${js#"$stage"/} imports $m but it is not staged" >&2; exit 1; }
  done
done < <(find "$stage" -name '*.js')
# Every file the service worker saves for offline use must be in the upload too.
for f in $(sed -n '/^const FILES = \[/,/^\];/p' "$stage/sw.js" | sed 's|//.*||' | grep -oE "'[^']+'" | tr -d "'"); do
  [ "$f" = ./ ] || [ -f "$stage/$f" ] || { echo "sw.js saves $f but it is not staged" >&2; exit 1; }
done
# The guide's dictionaries are saved on demand (sw.js ON_DEMAND), not listed: they must be uploaded all the same.
for f in "$root"/web/i18n/guide/*.json; do
  [ -f "$stage/i18n/guide/$(basename "$f")" ] || { echo "i18n/guide/$(basename "$f") is not staged" >&2; exit 1; }
done
(cd "$stage" && find . -type f | sort)
# The About panel links the source of exactly this version (GPL-3).
commit="${GITHUB_SHA:-$(git -C "$root" rev-parse HEAD)}"
for page in index.html about.html; do
  sed -i.bak "s/data-commit=\"\"/data-commit=\"$commit\"/" "$stage/$page" && rm "$stage/$page.bak"
  grep -q "data-commit=\"$commit\"" "$stage/$page" || { echo "could not stamp the version into $page" >&2; exit 1; }
done
# The service worker's cache is named by the version, so sw.js changes with every release (that is
# how the browser finds a new version) and a page keeps running the version it started with.
sed -i.bak "s/^const VERSION = 'dev';/const VERSION = '$commit';/" "$stage/sw.js" && rm "$stage/sw.js.bak"
grep -q "^const VERSION = '$commit';" "$stage/sw.js" || { echo "could not stamp the version into sw.js" >&2; exit 1; }
chmod -R u=rwX,go=rX "$stage"   # dirs 755, files 644 (macOS rsync has no --chmod)

COPYFILE_DISABLE=1 rsync -rlpz ${DRY_RUN:+--dry-run} --checksum --delete --itemize-changes \
  --exclude='._*' --exclude='.DS_Store' \
  ${DEPLOY_SSH:+-e "$DEPLOY_SSH"} "$stage/" "$target"
