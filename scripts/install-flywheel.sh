#!/bin/sh
# Installs or updates the Flywheel desktop app on an Apple silicon Mac from the
# latest GitHub Release.
#
#   curl -fsSL https://raw.githubusercontent.com/tusharshaji/flywheel/main/scripts/install-flywheel.sh | sh
#
# FLYWHEEL_VERSION=0.2.0 installs that release instead of the latest.
# Your projects, threads and settings in ~/.flywheel/userdata are kept.
set -eu

repo="tusharshaji/flywheel"
asset="Flywheel-macOS-arm64.dmg"

fail() {
  printf 'flywheel install: %s\n' "$1" >&2
  exit 1
}

[ "$(uname -s)" = Darwin ] || fail "this installs the macOS app; on Windows use install-flywheel.ps1."
[ "$(uname -m)" = arm64 ] || fail "only Apple silicon Macs are supported for now."

if [ -n "${FLYWHEEL_VERSION:-}" ]; then
  url="https://github.com/$repo/releases/download/v${FLYWHEEL_VERSION#v}/$asset"
else
  url=""
  if release_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest")" &&
    [ "${release_url%/*}" = "https://github.com/$repo/releases/tag" ]; then
    url="https://github.com/$repo/releases/download/${release_url##*/}/$asset"
  fi
fi

work="$(mktemp -d)"
mount="$work/mount"
cleanup() {
  hdiutil detach "$mount" -quiet >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "Downloading Flywheel..."
if [ -z "$url" ] || ! curl -fL --progress-bar -o "$work/$asset" "$url"; then
  [ -z "${FLYWHEEL_VERSION:-}" ] || fail "could not download $url"
  # A release can ship before its Mac build does; use the newest release that has one.
  url="$(curl -fsSL "https://api.github.com/repos/$repo/releases?per_page=20" |
    grep -o "https://github.com/$repo/releases/download/[^\"]*/$asset" | head -n 1)" || true
  [ -n "$url" ] || fail "no release has a macOS build yet."
  curl -fL --progress-bar -o "$work/$asset" "$url" || fail "could not download $url"
fi

checksums_url="${url%/*}/SHA256SUMS.txt"
status="$(curl -sSL -o "$work/SHA256SUMS.txt" -w '%{http_code}' "$checksums_url")" ||
  fail "could not download $checksums_url"
case "$status" in
  200)
    expected="$(awk -v asset="$asset" '$2 == asset { print tolower($1) }' "$work/SHA256SUMS.txt")"
    [ -n "$expected" ] || fail "no SHA-256 checksum for $asset in SHA256SUMS.txt."
    actual="$(shasum -a 256 "$work/$asset")" || fail "could not compute SHA-256 for $asset."
    [ "${actual%% *}" = "$expected" ] || fail "SHA-256 checksum mismatch for $asset."
    ;;
  404) echo "This release has no SHA256SUMS.txt. Continuing without checksum verification." ;;
  *) fail "could not download $checksums_url (HTTP $status)" ;;
esac

mkdir "$mount"
hdiutil attach "$work/$asset" -nobrowse -readonly -mountpoint "$mount" -quiet ||
  fail "could not open the disk image."
app=""
for candidate in "$mount"/*.app; do app="$candidate"; done
[ -n "$app" ] && [ -d "$app" ] || fail "no app found in the disk image."

apps_dir=/Applications
[ -w "$apps_dir" ] || { apps_dir="$HOME/Applications"; mkdir -p "$apps_dir"; }
dest="$apps_dir/$(basename "$app")"

if pgrep -xq Flywheel; then
  echo "Closing Flywheel to update it..."
  osascript -e 'quit app "Flywheel"' >/dev/null 2>&1 || true
  i=0
  while pgrep -xq Flywheel && [ "$i" -lt 30 ]; do sleep 0.5; i=$((i + 1)); done
  pgrep -xq Flywheel && fail "Flywheel is still running. Quit it and run this again."
fi

echo "Installing to $dest..."
rm -rf "$dest"
ditto "$app" "$dest"
# The app is unsigned: without these, macOS reports it as damaged or refuses to open it.
xattr -dr com.apple.quarantine "$dest" 2>/dev/null || true
codesign --verify --deep "$dest" >/dev/null 2>&1 || codesign --force --deep --sign - "$dest" >/dev/null 2>&1 ||
  fail "could not sign the app for this Mac."

echo "Flywheel is installed. Starting it..."
open "$dest"
