#!/usr/bin/env bash
# Syntax checks and unit tests.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

node --check extension.js
python3 -m json.tool metadata.json >/dev/null
python3 -m py_compile mouse-battery.py
bash -n install.sh uninstall.sh pack.sh
node --test tests/*.test.cjs
