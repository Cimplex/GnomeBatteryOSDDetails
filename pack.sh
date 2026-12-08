#!/usr/bin/env bash
# Build a zip that `gnome-extensions install` accepts, in dist/.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
mkdir -p dist
gnome-extensions pack . --force --out-dir=dist \
    --extra-source=mouse-battery.py --extra-source=mx-master-4-symbolic.svg
ls -1 dist/*.shell-extension.zip
