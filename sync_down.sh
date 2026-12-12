#!/bin/bash
# Get the latest from GitHub (the cloud refresh commits there each week) and unpack the
# private files from state.enc. Run this before changing lists or the page on this Mac.
set -euo pipefail
cd "$(dirname "$0")"
git pull -q --ff-only
WATCHLIST_PASSWORD="$(security find-generic-password -s watch-list-site -w)" node state.mjs unpack
