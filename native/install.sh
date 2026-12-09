#!/bin/bash
# Installs the Peek helper for Dia on this Mac, so popups for links from other
# apps open on the display with the mouse pointer.
#   native/install.sh <extension-id>   the ID is shown in Peek settings
#   native/install.sh --uninstall
set -euo pipefail

NAME=com.peekfordia.pointer
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Library/Application Support/PeekForDia"
BIN="$DEST/peek-pointer"
# Dia 1.60.1 reads user-level hosts from Google Chrome's folder, not from
# <Dia user data>/NativeMessagingHosts: it launched a host whose manifest exists
# only here, and reported "not found" for a manifest in its own folder.
# Chrome reads this folder too; allowed_origins limits the host to Peek.
HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
OLD_HOSTS="$HOME/Library/Application Support/Dia/User Data/NativeMessagingHosts" # used by the first version

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$HOSTS/$NAME.json" "$OLD_HOSTS/$NAME.json"
  rm -rf "$DEST"
  echo "Removed the Peek helper."
  exit 0
fi

ID="${1:-}"
if [[ ! "$ID" =~ ^[a-p]{32}$ ]]; then
  echo "Usage: $0 <extension-id>  (copy it from Peek settings > External links)" >&2
  exit 1
fi
if ! command -v swiftc >/dev/null; then
  echo "swiftc not found. Install the Xcode Command Line Tools: xcode-select --install" >&2
  exit 1
fi

mkdir -p "$DEST" "$HOSTS"
swiftc -O -o "$BIN" "$HERE/peek-pointer.swift"
cat > "$HOSTS/$NAME.json" <<JSON
{
  "name": "$NAME",
  "description": "Peek for Dia: reports which display the mouse pointer is on",
  "path": "$BIN",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$ID/"]
}
JSON
rm -f "$OLD_HOSTS/$NAME.json"
echo "Installed. In Peek settings > External links, press Check again."
