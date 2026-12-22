#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Benefits workspace needs Node.js, which is free and not on this computer yet."
  echo
  echo "1. Install the LTS version from https://nodejs.org"
  echo "2. Open this file again."
  echo
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi
node dev/server.mjs --open || read -n 1 -s -r -p "Press any key to close."
