#!/usr/bin/env bash
# Build and install ScrollTile (KWin script) and ScrollTile Motion (KWin effect).
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
    echo "error: node is required to build ScrollTile" >&2
    exit 1
fi
if [ ! -d node_modules ]; then
    echo "→ Installing build dependencies"
    npm install --no-audit --no-fund
fi
echo "→ Building"
npm run build

DATA="${XDG_DATA_HOME:-$HOME/.local/share}"

install_pkg() { # type dir
    local type="$1" dir="$2"
    if command -v kpackagetool6 >/dev/null 2>&1; then
        kpackagetool6 --type "$type" --upgrade "$dir" >/dev/null 2>&1 || \
            kpackagetool6 --type "$type" --install "$dir" >/dev/null
    else
        local id
        id="$(basename "$dir")"
        mkdir -p "$DATA/kwin/$([ "$type" = "KWin/Script" ] && echo scripts || echo effects)/$id"
        cp -r "$dir/." "$DATA/kwin/$([ "$type" = "KWin/Script" ] && echo scripts || echo effects)/$id/"
    fi
}

echo "→ Installing packages"
install_pkg KWin/Script package/scrolltile
install_pkg KWin/Effect effect/scrolltile-motion

echo "→ Enabling ScrollTile and ScrollTile Motion"
kwriteconfig6 --file kwinrc --group Plugins --key scrolltileEnabled true
kwriteconfig6 --file kwinrc --group Plugins --key scrolltile-motionEnabled true

echo "→ Hot-reloading KWin"
qdbus6 org.kde.KWin /Effects org.kde.kwin.Effects.loadEffect scrolltile-motion >/dev/null 2>&1 || true
qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript scrolltile >/dev/null 2>&1 || true
for _ in $(seq 1 30); do
    [ "$(qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded scrolltile 2>/dev/null || true)" = "true" ] || break
    sleep 0.1
done
SCRIPT_PATH="$DATA/kwin/scripts/scrolltile/contents/code/main.js"
if [ -f "$SCRIPT_PATH" ]; then
    qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript "$SCRIPT_PATH" scrolltile >/dev/null 2>&1 || true
    qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start >/dev/null 2>&1 || true
fi

# ---- fullscreen responsiveness -------------------------------------------------------------
# KWin's stock "Fullscreen" effect stretches the window over 250 ms on every fullscreen
# toggle. ScrollTile's own motion effect deliberately skips fullscreen transitions, so that
# stock animation is the only thing making fullscreen feel slow. Disable it for instant
# fullscreen unless the user asks to keep it.
if [ "${SCROLLTILE_KEEP_KWIN_FULLSCREEN_EFFECT:-0}" != "1" ]; then
    echo "→ Disabling KWin's stock fullscreen animation"
    kwriteconfig6 --file kwinrc --group Plugins --key fullscreenEnabled false
    qdbus6 org.kde.KWin /Effects org.kde.kwin.Effects.unloadEffect fullscreen >/dev/null 2>&1 || true
fi

# ---- shortcuts -----------------------------------------------------------------------------
# Meta+arrows are KWin's stock quick-tile shortcuts, which would steal the keys from
# ScrollTile. Free them when they still have their stock bindings (leave custom ones alone),
# and migrate ScrollTile's old Meta+Alt focus/maximize defaults if the user did not change them.
shortcut_active() { # action
    local value
    value="$(kreadconfig6 --file kglobalshortcutsrc --group kwin --key "$1" 2>/dev/null || true)"
    printf '%s' "${value%%,*}"
}

apply_shortcut() { # action friendly keys-as-gvariant-array
    if command -v gdbus >/dev/null 2>&1; then
        gdbus call --session \
            --dest org.kde.kglobalaccel \
            --object-path /kglobalaccel \
            --method org.kde.KGlobalAccel.setForeignShortcut \
            "['kwin', '$1', 'KWin', '$2']" "$3" >/dev/null 2>&1 || true
    fi
}

disable_quick_tile() { # action stock-key description
    local active
    active="$(shortcut_active "$1")"
    if [ -z "$active" ] || [ "$active" = "$2" ]; then
        kwriteconfig6 --file kglobalshortcutsrc --group kwin --key "$1" "none,$2,$3"
        apply_shortcut "$1" "$3" "[0,0,0,0]"
    fi
}

migrate_scrolltile() { # action old-key key-code new-sequence friendly-name
    local active
    active="$(shortcut_active "$1")"
    if [ -z "$active" ] || [ "$active" = "$2" ]; then
        kwriteconfig6 --file kglobalshortcutsrc --group kwin --key "$1" "$4,none,$5"
        apply_shortcut "$1" "$5" "[$3,0,0,0]"
    fi
}

# Convert key sequence strings (e.g. "Ctrl+F1") into the a(ai) GVariant shape used by
# KGlobalAccel.setForeignShortcutKeys. PyQt6 is used when available; the fallback handles
# the usual modifier/letter/digit/function-key combinations.
keycodes_gvariant() {
    python3 - "$@" <<'PY'
import sys
try:
    from PyQt6.QtGui import QKeySequence

    def code(seq_text):
        seq = QKeySequence.fromString(seq_text)
        if seq.count() != 1:
            raise ValueError(seq_text)
        return seq[0].toCombined()
except Exception:
    mods = {"shift": 0x02000000, "ctrl": 0x04000000, "alt": 0x08000000, "meta": 0x10000000, "super": 0x10000000}
    names = {
        "space": 0x20, "tab": 0x01000001, "backtab": 0x01000002, "backspace": 0x01000003,
        "return": 0x01000004, "enter": 0x01000005, "escape": 0x01000000, "esc": 0x01000000,
        "delete": 0x01000007, "insert": 0x01000006, "home": 0x01000010, "end": 0x01000011,
        "left": 0x01000012, "up": 0x01000013, "right": 0x01000014, "down": 0x01000015,
        "pageup": 0x01000016, "pagedown": 0x01000017, "pause": 0x01000008, "print": 0x01000009,
    }

    def code(seq_text):
        total = 0
        for part in seq_text.split("+"):
            p = part.strip().lower()
            if not p:
                continue
            if p in mods:
                total |= mods[p]
            elif len(p) >= 2 and p[0] == "f" and p[1:].isdigit() and 1 <= int(p[1:]) <= 24:
                total |= 0x01000030 + int(p[1:]) - 1
            elif p in names:
                total |= names[p]
            elif len(p) == 1:
                total |= ord(p.upper())
            else:
                raise ValueError(seq_text)
        return total

try:
    codes = [code(arg) for arg in sys.argv[1:]]
except Exception:
    sys.exit(1)
print("[" + ",".join("([%d,0,0,0],)" % c for c in codes) + "]")
PY
}

# Remove one key sequence from a global shortcut action while keeping its other active
# bindings. `group` is the kglobalshortcutsrc group / component unique name (e.g. kwin or
# plasmashell).
remove_shortcut_key() { # group component action forbidden-key
    local group="$1" component="$2" action="$3" forbidden="$4"
    local full active rest default desc friendly
    full="$(kreadconfig6 --file kglobalshortcutsrc --group "$group" --key "$action" 2>/dev/null || true)"
    [ -n "$full" ] || return 0
    friendly="$(kreadconfig6 --file kglobalshortcutsrc --group "$group" --key _k_friendly_name 2>/dev/null || true)"
    [ -n "$friendly" ] || friendly="$component"
    active="${full%%,*}"
    rest="${full#*,}"
    default="${rest%%,*}"
    desc="${rest#*,}"
    local IFS=$'\t'
    local tokens=()
    read -r -a tokens <<< "$active"
    local kept=()
    local changed=0 token
    for token in "${tokens[@]}"; do
        [ -z "$token" ] && continue
        if [ "$token" = "$forbidden" ]; then
            changed=1
            continue
        fi
        kept+=("$token")
    done
    [ "$changed" -eq 1 ] || return 0
    local gvariant="[]"
    if [ "${#kept[@]}" -gt 0 ]; then
        if ! gvariant="$(keycodes_gvariant "${kept[@]}")"; then
            echo "warning: could not translate existing shortcuts for '$action'; clearing them" >&2
            gvariant="[]"
        fi
    fi
    if command -v gdbus >/dev/null 2>&1; then
        gdbus call --session \
            --dest org.kde.kglobalaccel \
            --object-path /kglobalaccel \
            --method org.kde.KGlobalAccel.setForeignShortcutKeys \
            "['$component', '$action', '$friendly', '$desc']" "$gvariant" >/dev/null 2>&1 || true
    fi
}

configure_desktop_shortcuts() {
    local n code send_code sym
    # KWin consumes Shift for shifted digits before matching global shortcuts, so the physical
    # Meta+Shift+1..9 chords arrive as Meta+! Meta+@ Meta+# ... (US layout). Bind those symbols
    # in KGlobalAccel; binding Meta+Shift+digit itself would never match.
    local shifted='!@#$%^&*('
    for n in $(seq 1 9); do
        sym="${shifted:$((n - 1)):1}"
        remove_shortcut_key "kwin" "kwin" "Switch to Desktop $n" "Meta+$n"
        remove_shortcut_key "kwin" "kwin" "Window to Desktop $n" "Meta+Shift+$n"
        # Plasma's task manager binds Meta+1..9 to "activate task manager entry N" by default.
        remove_shortcut_key "plasmashell" "plasmashell" "activate task manager entry $n" "Meta+$n"
        code=$((268435456 + 48 + n))
        send_code=$((268435456 + $(printf '%d' "'$sym")))
        kwriteconfig6 --file kglobalshortcutsrc --group kwin --key "scrolltile-switch-desktop-$n" \
            "Meta+$n,none,ScrollTile: Switch to workspace $n"
        apply_shortcut "scrolltile-switch-desktop-$n" "ScrollTile: Switch to workspace $n" "[$code,0,0,0]"
        kwriteconfig6 --file kglobalshortcutsrc --group kwin --key "scrolltile-send-to-desktop-$n" \
            "Meta+$sym,none,ScrollTile: Send window to workspace $n"
        apply_shortcut "scrolltile-send-to-desktop-$n" "ScrollTile: Send window to workspace $n" "[$send_code,0,0,0]"
    done
}

echo "→ Configuring shortcuts"
configure_desktop_shortcuts
disable_quick_tile "Window Quick Tile Left" "Meta+Left" "Quick Tile Window to the Left"
disable_quick_tile "Window Quick Tile Right" "Meta+Right" "Quick Tile Window to the Right"
disable_quick_tile "Window Quick Tile Top" "Meta+Up" "Quick Tile Window to the Top"
disable_quick_tile "Window Quick Tile Bottom" "Meta+Down" "Quick Tile Window to the Bottom"

migrate_scrolltile "scrolltile-focus-column-left" "Meta+Alt+H" 285212690 "Meta+Left" "ScrollTile: Focus column left"
migrate_scrolltile "scrolltile-focus-column-right" "Meta+Alt+L" 285212692 "Meta+Right" "ScrollTile: Focus column right"
migrate_scrolltile "scrolltile-focus-window-up" "Meta+Alt+K" 285212691 "Meta+Up" "ScrollTile: Focus window up"
migrate_scrolltile "scrolltile-focus-window-down" "Meta+Alt+J" 285212693 "Meta+Down" "ScrollTile: Focus window down"
migrate_scrolltile "scrolltile-toggle-full-width" "Meta+Alt+F" 268435526 "Meta+F" "ScrollTile: Toggle full-width column"

echo
echo "✅ Installed. ScrollTile tiles normal windows as they open."
echo "   Default shortcuts: Meta+Arrows change windows, Meta+F maximizes/restores,"
echo "   Meta+1..9 switches workspace, Meta+Shift+1..9 sends the focused window there"
echo "   (see System Settings → Shortcuts → KWin → ScrollTile for all of them)."
echo "   Settings live in System Settings → Window Management → KWin Scripts → ScrollTile."
if [ "${SCROLLTILE_KEEP_KWIN_FULLSCREEN_EFFECT:-0}" != "1" ]; then
    echo "   KWin's stock fullscreen animation is disabled so fullscreen is instant."
    echo "   Re-enable it in Desktop Effects, or reinstall with SCROLLTILE_KEEP_KWIN_FULLSCREEN_EFFECT=1."
fi
echo "   If nothing reacts immediately, log out and back in once."
