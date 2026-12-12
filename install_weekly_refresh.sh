#!/bin/bash
# Installs (or reinstalls) the weekly refresh: every Sunday at 9:00 AM.
# If the Mac is asleep or off then, it runs the next time it wakes.
# Remove with:  launchctl bootout gui/$(id -u)/local.watchlist-refresh; rm ~/Library/LaunchAgents/local.watchlist-refresh.plist; rm -r ~/Applications/"Watch List Refresh.app"
DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/local.watchlist-refresh.plist"
APP="$HOME/Applications/Watch List Refresh.app"

# macOS blocks background jobs from the Desktop folder. A tiny app wrapper can be allowed
# once (System Settings > Privacy & Security > Files and Folders), and the job runs inside it.
mkdir -p "$HOME/Applications"
rm -rf "$APP"
osacompile -o "$APP" -e "do shell script \"/bin/bash \" & quoted form of \"$DIR/refresh.sh\""
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist"   # no Dock icon
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier local.watchlist-refresh" "$APP/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string local.watchlist-refresh" "$APP/Contents/Info.plist"
codesign --force --sign - "$APP"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.watchlist-refresh</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/open</string><string>-W</string><string>-g</string><string>$APP</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/tmp/watchlist-refresh.out</string>
  <key>StandardErrorPath</key><string>/tmp/watchlist-refresh.out</string>
</dict>
</plist>
PL
launchctl bootout "gui/$(id -u)/local.watchlist-refresh" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" "$PLIST" && echo "Weekly refresh installed: Sundays at 9:00 AM."
