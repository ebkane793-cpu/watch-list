#!/bin/bash
# Weekly refresh, run by GitHub Actions (.github/workflows/refresh.yml).
# The repo is public, so so are these logs: every script's output goes to a private file on the
# runner, and only counts are printed. The password comes from the WATCHLIST_PASSWORD secret.
set -uo pipefail
: "${WATCHLIST_PASSWORD:?WATCHLIST_PASSWORD secret is missing}"
LOG="$(mktemp)"
fail() { echo "FAILED: $1"; exit 1; }

node state.mjs unpack >>"$LOG" 2>&1 || fail "couldn't unlock state.enc (has the site password changed? Update the GitHub secret)"
before=$(python3 -c "import json;print(sum(f['matched'] for f in json.load(open('data.json'))['films']))")

python3 sync_letterboxd.py >>"$LOG" 2>&1 && echo "Letterboxd: synced" || echo "Letterboxd: couldn't sync; using last week's lists"
node pull_added.mjs >>"$LOG" 2>&1
echo "Films added on the site: $(python3 -c "import csv,os;print(sum(1 for _ in csv.DictReader(open('site-added.csv'))) if os.path.exists('site-added.csv') else 0)")"
python3 fetch_availability.py >>"$LOG" 2>&1 || fail "the listing lookup stopped with an error"

# Safety check: if JustWatch was down or changed, far fewer films match. Don't publish that.
read -r after failed <<<"$(python3 -c "
import json; d=json.load(open('data.json'))['films']
print(sum(f['matched'] for f in d), sum(bool(f.get('lookupFailed')) for f in d))")"
echo "Matched films: $before before, $after now; lookups that errored: $failed"
[ "$after" -ge $(( before * 9 / 10 )) ] || fail "only $after films matched (was $before)"
[ "$failed" -le 10 ] || fail "$failed lookups errored"

WATCHLIST_REQUIRE_SAME=1 node lock_site.mjs >>"$LOG" 2>&1 || fail "locking failed (does the secret match the site password?)"
node mark_watched.mjs >>"$LOG" 2>&1
echo "Marked watched from Letterboxd: $(grep -o 'marked [0-9]* watched' "$LOG" | grep -o '[0-9]*' || echo 0)"
node state.mjs pack >>"$LOG" 2>&1 || fail "couldn't save state.enc"

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add index.html state.enc
git commit -q -m "Weekly listings refresh $(date -u '+%Y-%m-%d')" || { echo "Nothing changed."; exit 0; }
for i in 1 2 3; do git push -q && { echo "Published."; exit 0; }; git pull -q --rebase; done
fail "couldn't push to GitHub"
