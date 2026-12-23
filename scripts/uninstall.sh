#!/usr/bin/env bash
# Remove ScrollTile and ScrollTile Motion from the current user's KWin.
set -euo pipefail
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"

echo "→ Stopping ScrollTile"
qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript scrolltile >/dev/null 2>&1 || true
qdbus6 org.kde.KWin /Effects org.kde.kwin.Effects.unloadEffect scrolltile-motion >/dev/null 2>&1 || true

echo "→ Removing files"
rm -rf "$DATA/kwin/scripts/scrolltile" "$DATA/kwin/effects/scrolltile-motion"

echo "→ Disabling in kwinrc"
kwriteconfig6 --file kwinrc --group Plugins --key scrolltileEnabled --delete 2>/dev/null || true
kwriteconfig6 --file kwinrc --group Plugins --key scrolltile-motionEnabled --delete 2>/dev/null || true
# Settings under [Script-scrolltile] are kept in case you reinstall. Delete the keys
# individually with `kwriteconfig6 --file kwinrc --group Script-scrolltile --key <name> --delete`,
# or remove the whole [Script-scrolltile] group from ~/.config/kwinrc by hand.

echo "✅ Uninstalled. Log out and back in if KWin still lists the script."
echo "   Note: KWin's stock Fullscreen effect was disabled by the installer for instant"
echo "   fullscreen. Re-enable it in System Settings → Desktop Effects if you want it back."
