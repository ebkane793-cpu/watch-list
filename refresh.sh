#!/bin/bash
# Weekly refresh: look up current streaming listings, re-lock the page and publish it.
# Run by the LaunchAgent local.watchlist-refresh (see install_weekly_refresh.sh), or by hand:
#   ./refresh.sh
# The site password comes from the Mac's Keychain (item "watch-list-site"); it is never written to disk.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
cd "$(dirname "$0")" || exit 1

LOG="refresh.log"
exec >>"$LOG" 2>&1
echo
echo "=== $(date '+%Y-%m-%d %H:%M') weekly refresh ==="

notify() { osascript -e "display notification \"$1\" with title \"Watch list refresh\"" >/dev/null 2>&1 || true; }
fail() {
  echo "FAILED: $1"
  # Put the previous page back so a bad run never reaches the site
  [ -f .refresh-backup/watchlist.html ] && cp .refresh-backup/watchlist.html watchlist.html
  [ -f .refresh-backup/data.json ] && cp .refresh-backup/data.json data.json
  [ -f .refresh-backup/index.html ] && cp .refresh-backup/index.html index.html
  notify "Didn't update: $1. Details in refresh.log."
  exit 1
}

PASSWORD="$(security find-generic-password -s watch-list-site -w 2>/dev/null)" \
  || fail "site password isn't in Keychain"

mkdir -p .refresh-backup
cp watchlist.html data.json index.html .refresh-backup/ || fail "couldn't back up the current page"
before=$(python3 -c "import json;print(sum(f['matched'] for f in json.load(open('data.json'))['films']))")

# Letterboxd: current watchlists + recently logged films (keeps the old files if Letterboxd can't be read)
python3 sync_letterboxd.py || echo "Letterboxd sync failed; using last week's lists."
# Films added on the site (read from the encrypted sync data)
WATCHLIST_PASSWORD="$PASSWORD" node pull_added.mjs
python3 fetch_availability.py >/dev/null || fail "the listing lookup stopped with an error"

# Safety check: if JustWatch was down or changed, far fewer films match. Don't publish that.
read -r after failed <<<"$(python3 -c "
import json; d=json.load(open('data.json'))['films']
print(sum(f['matched'] for f in d), sum(bool(f.get('lookupFailed')) for f in d))")"
echo "matched films: $before before, $after now; lookups that errored: $failed"
[ "$after" -ge $(( before * 9 / 10 )) ] || fail "only $after films matched (was $before)"
[ "$failed" -le 10 ] || fail "$failed lookups errored"

WATCHLIST_PASSWORD="$PASSWORD" WATCHLIST_REQUIRE_SAME=1 node lock_site.mjs \
  || fail "locking failed (is the Keychain password the same as the site password?)"
# Films logged on Letterboxd get marked watched on the site
WATCHLIST_PASSWORD="$PASSWORD" node mark_watched.mjs
unset PASSWORD

git add index.html
if git diff --cached --quiet; then
  echo "No listing changes this week."
else
  git commit -q -m "Weekly listings refresh $(date '+%Y-%m-%d')" || fail "git commit failed"
fi
# Push this week's commit, plus any left over from a run that couldn't reach GitHub
if [ -n "$(git log origin/main..main --oneline 2>/dev/null)" ]; then
  if ! git push -q; then
    echo "Push failed; will retry next week."
    notify "Couldn't reach GitHub. The update is saved and will publish next week."
    exit 1
  fi
  echo "Published."
else
  echo "Nothing new to publish."
  exit 0
fi
notify "Listings updated and published ($after films matched)."
