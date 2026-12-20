#!/usr/bin/env bash
# Import the identity "Adroit Release", which a release signs the desktop
# app with, into a new keychain of its own, and put that keychain on the
# search list, so codesign finds the identity by name. Tauri's own import
# takes only certificates Apple issued, and this one is self-signed.
#
#   MACOS_SIGNING_P12 (identity.p12 in base64) and MACOS_SIGNING_PASSWORD in
#   the environment, as the secrets of the environment "release" hold them;
#   import-identity.sh <keychain to create>
set -euo pipefail

keychain="${1:?usage: import-identity.sh <keychain to create>}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
printf '%s' "$MACOS_SIGNING_P12" | /usr/bin/base64 -D >"$work/identity.p12"

password="$(/usr/bin/openssl rand -hex 24)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/identity.p12" -k "$keychain" -P "$MACOS_SIGNING_PASSWORD" -T /usr/bin/codesign
# Lets codesign use the key without asking.
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
# shellcheck disable=SC2046 # one keychain path per line, none with spaces
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
