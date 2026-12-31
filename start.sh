#!/bin/sh
# Starts Reviewbot. Needs PORT and AI_URL. There are no packages to install.
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Reviewbot needs Node 24 or newer, and 'node' was not found." >&2
  exit 1
fi
if [ "$(node -p 'parseInt(process.versions.node, 10)')" -lt 24 ]; then
  echo "Reviewbot needs Node 24 or newer (found $(node --version))." >&2
  exit 1
fi

# exec, so that stop signals reach the server directly.
exec node --disable-warning=ExperimentalWarning server.js
