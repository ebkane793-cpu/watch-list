#!/bin/bash
# Publish changes made on this Mac: re-lock the page, save the private files to state.enc,
# commit and push. Run ./sync_down.sh first if the cloud refresh has run since.
set -euo pipefail
cd "$(dirname "$0")"
git fetch -q
if [ -n "$(git log HEAD..origin/main --oneline)" ]; then
  echo "GitHub has newer changes (probably the weekly refresh). Run ./sync_down.sh first, then publish again."; exit 1
fi
export WATCHLIST_PASSWORD="$(security find-generic-password -s watch-list-site -w)"
WATCHLIST_REQUIRE_SAME=1 node lock_site.mjs | grep -v "^Locked"
node state.mjs pack
git add index.html state.enc
git commit -q -m "${1:-Update}" && git push -q && echo "Published." || echo "Nothing changed."
