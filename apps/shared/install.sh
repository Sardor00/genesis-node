#!/usr/bin/env bash
set -euo pipefail
umask 077
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # NVM is a shell function, not an executable.
  set +u
  . "$HOME/.nvm/nvm.sh"
  set -u
fi
for tool in git node npm flock realpath; do
  command -v "$tool" >/dev/null || { echo "Missing prerequisite: $tool" >&2; exit 2; }
done
node -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<26||(a===26&&b<13)){console.error("Node.js >=26.13.0 required");process.exit(1)}'
DEST="$HOME/genesis-app-engine-v0.1.2"
exec 9>"$HOME/.genesis-app-install.lock"
flock -n 9 || { echo 'Another installation is running.' >&2; exit 75; }
if [ -e "$DEST" ]; then
  echo "Engine directory already exists: $DEST"
  echo 'No files overwritten. Use Check engine or inspect the installation.'
  exit 0
fi
TMP="$(mktemp -d "$HOME/.genesis-app-install-XXXXXX")"
trap 'rm -rf -- "$TMP"' EXIT
git clone --depth 1 --branch v0.1.2-alpha https://github.com/Sardor00/genesis-node.git "$TMP/engine"
cd "$TMP/engine"
# The short revision is a sanity check against the announced release, not a cryptographic signature.
test "$(git rev-parse --short=7 HEAD)" = 78cf603 || { echo 'Unexpected release revision'; exit 1; }
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run check
mv -T -- "$TMP/engine" "$DEST"
echo 'GENESIS APP ENGINE INSTALLED'
