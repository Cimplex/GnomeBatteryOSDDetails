#!/usr/bin/env bash
# Remove the extension for the current user.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

uuid=$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')
target="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"

gnome-extensions disable "$uuid" 2>/dev/null || true
rm -rf -- "$target"
echo "Removed $target"
