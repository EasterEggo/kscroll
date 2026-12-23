# ScrollTile

A niri-inspired **scrollable tiling window manager for KDE Plasma 6**, built as a KWin script
plus a small optional JavaScript KWin effect. Windows live in columns on an endless horizontal
strip; the strip scrolls so the focused column stays in view. Plasma keeps doing the rest:
panels and struts, virtual desktops, the task manager, Overview, window rules, and KWin's
own window decorations.

It is a greenfield implementation (not a fork of Kiri, Karousel or Ribbon), designed for
**mouse-first** use with no compiler or CMake required.

> Status: early experimental. Developed and smoke-tested against KWin 6.8.4 / Plasma 6.8 on
> Wayland. Back up your window setup or try it in a nested KWin session first if you are
> unsure (see [Testing](#testing)).

## Features

- **One strip per output × virtual desktop.** Each virtual desktop has its own scrollable
  strip; switching desktops shows that desktop's strip where you left it.
- **Columns and stacks.** A new window opens to the right of the focused column as a new
  column. `consume-or-expel` merges a lone window into a neighbour or splits a stacked window
  back out, like niri.
- **Gap-aware widths.** Two 50% columns plus the gap between them fill the work area exactly;
  100% fills the whole work area between the outer gaps. Widths can be changed with presets,
  full-width toggle, or by dragging a window's edge with the mouse.
- **Centred when it fits, scrolled when it does not.** A strip that fits is centred in the
  work area (minus panel struts). When it overflows, the focused column is centred; at the
  ends the viewport clamps so there is no empty space beyond the strip.
- **Mouse support.** Click to focus. Drag a window's title bar to move its column to the gap
  nearest the pointer. Drag its edges to resize the column. Maximize (double-click title bar
  or the maximize button) is turned into a full-width column instead of leaving the tiler.
- **Floating windows.** Toggle a window out of the strip and back; it remembers its old
  column position and width. Dialogs, popups, panels, keep-above windows, fullscreen windows
  and excluded classes stay floating automatically.
- **Smooth motion (optional).** The bundled `ScrollTile Motion` KWin effect animates the
  script's geometry changes so the strip glides instead of jumping. Disable it in System
  Settings → Desktop Effects if you prefer instant movement.
- **No CMake, no C++.** The core is TypeScript bundled with esbuild to plain JavaScript that
  KWin's script engine runs directly. The effect is also a JavaScript KWin effect.

## Install

Requirements: Plasma 6 / KWin 6, Node.js (for the build), and the usual KDE command-line
tools (`qdbus6`, `kwriteconfig6`, `kpackagetool6`).

```bash
./scripts/install.sh
```

The script installs the build dependencies if needed, bundles the TypeScript, installs both
KWin packages into `~/.local/share/kwin/{scripts,effects}`, enables them in `kwinrc`, and
hot-loads them into the running KWin. If KWin does not pick up the script immediately, log
out and back in once.

The installer also disables KWin's stock **Fullscreen** effect. That effect stretches the
window over 250 ms on every fullscreen toggle, and ScrollTile's motion effect already skips
fullscreen transitions, so disabling it makes fullscreen instant. If you want the stock
fullscreen animation back, re-enable **Fullscreen** in System Settings → Desktop Effects, or
reinstall with:

```bash
SCROLLTILE_KEEP_KWIN_FULLSCREEN_EFFECT=1 ./scripts/install.sh
```

To remove everything:

```bash
./scripts/uninstall.sh
```

Settings under `[Script-scrolltile]` in `~/.config/kwinrc` are kept by the uninstaller in
case you reinstall.

## Default shortcuts

Shortcuts are registered through KWin and can be changed in **System Settings → Shortcuts →
KWin → ScrollTile**. The defaults are:

| Shortcut | Action |
| --- | --- |
| `Meta+Left` / `Meta+Right` | Focus column left / right |
| `Meta+Up` / `Meta+Down` | Focus window up / down in a stacked column |
| `Meta+Alt+Home` / `Meta+Alt+End` | Focus first / last column |
| `Meta+Alt+Shift+H` / `Meta+Alt+Shift+L` | Move the focused column left / right |
| `Meta+Alt+Shift+K` / `Meta+Alt+Shift+J` | Move the focused window up / down in its column |
| `Meta+Alt+,` / `Meta+Alt+.` | Consume into the left / right column, or expel from a stack |
| `Meta+Alt+R` / `Meta+Alt+Shift+R` | Next / previous width preset |
| `Meta+F` | Maximize / restore the focused column (full width) |
| `Meta+Alt+T` | Float / tile the focused window |
| `Meta+Alt+0` | Reset all column widths on the current strip |
| `Meta+1` … `Meta+9` | Switch to workspace 1–9 (if it exists) |
| `Meta+Shift+1` … `Meta+Shift+9` | Send the focused window to workspace 1–9 (if it exists) |

The installer frees `Meta+arrows` from KWin's stock quick-tile shortcuts (when they still have
their stock bindings), removes any `Meta+N` / `Meta+Shift+N` bindings from KWin's own
**Switch to Desktop N** / **Window to Desktop N** actions and Plasma's **Activate Task Manager
Entry N** actions while preserving their other keys. KDE consumes Shift when matching shifted
digits, so the physical `Meta+Shift+1..9` chords are registered as `Meta+!`, `Meta+@`, `Meta+#`,
… (US layout) and appear that way in System Settings; that is the same binding KDE records when
you press `Meta+Shift+1` in its shortcut editor. The installer also migrates ScrollTile's old
`Meta+Alt+H/L/K/J/F` bindings to the new defaults if you have not customized them. Existing
custom shortcuts are left untouched. Sending a window away leaves the current workspace active
and focuses the next window on the old strip.

## Configuration

Open **System Settings → Window Management → KWin Scripts → ScrollTile → Configure**, or edit
`~/.config/kwinrc` directly:

```ini
[Script-scrolltile]
innerGap=16
outerGap=16
defaultWidthPercent=50
minColumnWidth=240
maxColumnWidthPercent=150
widthPresets=25,33.33,50,66.67,75,100
focusOnNewWindow=true
excludedClasses=
debug=false
```

- `innerGap` / `outerGap`: gaps in logical pixels between windows and around the work area.
- `defaultWidthPercent`: width of a newly opened column, as a percentage of the usable work
  area (the gap-aware width described above).
- `minColumnWidth`: lower bound in pixels.
- `maxColumnWidthPercent`: upper bound, e.g. `150` lets a column be 1.5× the work area.
- `widthPresets`: comma-separated percentages cycled by the width shortcuts. Values above 1.5
  are treated as percentages; fractions like `0.25,0.5,1` also work.
- `focusOnNewWindow`: if false, new windows open without taking focus or scrolling the strip.
- `excludedClasses`: comma-separated window classes (`resourceClass`, `resourceName`, or
  desktop file name) that should always stay floating.
- `debug`: log layout decisions to the KWin journal (`journalctl --user -f | grep scrolltile`).

After editing `kwinrc` by hand, run `qdbus6 org.kde.KWin /KWin org.kde.KWin.reconfigure` or
reload the script. The script re-reads settings when it starts.

## How it behaves

- **Adoption.** Existing normal windows are adopted on first start, ordered left-to-right and
  top-to-bottom within each strip. Windows that are maximized when adopted are restored and
  tiled.
- **New windows** open to the right of the focused column, at `defaultWidthPercent` of the
  usable work area, and take focus (configurable).
- **Closing** the focused window focuses the next window to its right, or to its left if there
  is none, or the remaining window in its stack.
- **Maximize** is intercepted: the window is unmaximized and its column toggles to full width.
- **Fullscreen** and **minimize** are left to KWin; the tiler skips geometry updates while a
  window is fullscreen or minimized and restores its slot when it returns. Entering
  fullscreen does not re-run the tiled layout, and the installer turns off KWin's stock
  fullscreen stretch animation so the transition is immediate.
- **Dragging** a tiled window's title bar starts a normal KWin move. When released, the column
  is dropped at the gap nearest the pointer; dragging it to another output or virtual desktop
  moves it to that strip. Dragging an edge resizes the column and saves the resulting width.
- **Panels and struts** are respected via KWin's `MaximizeArea` client area, so tiling uses the
  area left free by panels and docks.
- **Virtual desktops** are the workspaces. There is one strip per output and desktop; the
  model keeps strips for non-current desktops and re-lays them out when you return.
- **Floating windows** are not touched by the tiler. A window that becomes ineligible (for
  example, set to keep above, on all desktops, skip-taskbar, or matching an excluded class)
  automatically floats out; if it becomes eligible again it returns to the strip.

### A note on KWin's off-screen clamping

KWin clamps a script move that would take a window from fully on-screen to completely
off-screen, leaving about 100px visible at the screen edge. ScrollTile handles this by
watching `frameGeometryChanged`: when KWin's applied geometry differs from the layout target,
the layout runs once more. By then the window already sticks out off-screen, so the second
move takes it all the way out. This is also why an off-screen column may briefly twitch at the
edge if the motion effect is disabled.

## Architecture

```
src/
  core/        Pure TypeScript, no KWin objects
    types.ts     strips, columns, placements, rectangles
    config.ts    config defaults and parsing
    layout.ts    the layout engine (columns, stacks, viewport scroll, clamping)
    model.ts     window/column membership, focus, consume/expel, widths, floating memory
  kwin/
    adapter.ts   KWin glue: window classification, signals, geometry writes, shortcuts
  index.ts     script entry point
effect/
  src/index.ts KWin effect: animates script geometry changes (retargets mid-flight)
  scrolltile-motion/  packaged effect (metadata + bundled JS)
package/
  scrolltile/  packaged KWin script (metadata, config schema, config UI, bundled JS)
scripts/
  build.mjs    esbuild bundling (target es2016 for KWin's QJSEngine)
  install.sh   build + install + enable + hot reload
  uninstall.sh stop + remove + disable
tests/
  core.test.ts unit tests for layout, model, config and width math
```

The bundled script is deliberately built for ES2016: KWin's QJSEngine rejects class fields and
object spread. `erasableSyntaxOnly` in `tsconfig.json` keeps the TypeScript runnable directly
by Node's native type stripping for the unit tests.

Build and test locally:

```bash
npm install
npm run typecheck
npm test
npm run build
```

`npm run check` runs all three.

## Testing

Unit tests cover the pure core (layout math, focus, stacking, consume/expel, widths, floating
memory, relocation between strips). The KWin adapter and effect were smoke-tested inside an
isolated nested KWin session with throwaway `yad` windows, without touching the live desktop.

To run a nested session yourself (replace the project path as needed):

```bash
R=/tmp/scrolltile-nested
mkdir -p "$R/run" "$R/config" "$R/data"
chmod 700 "$R/run"
printf '[Script-scrolltile]\ndebug=true\n' > "$R/config/kwinrc"
export XDG_RUNTIME_DIR="$R/run" XDG_CONFIG_HOME="$R/config" XDG_DATA_HOME="$R/data" WAYLAND_DISPLAY=wayland-test
dbus-run-session -- bash -c '
  kwin_wayland --virtual --socket wayland-test --width 1600 --height 900 --no-lockscreen --xwayland &
  sleep 2
  qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript \
    "$PWD/package/scrolltile/contents/code/main.js" scrolltile
  qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start
  GDK_BACKEND=wayland yad --title=test-1 --geometry=500x350+60+40 --no-buttons &
  sleep 2
  qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript \
    "$PWD/scripts/dump-windows.js" dump
  qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.start
  sleep 2
'
```

Logs go to the user journal (`journalctl --user --since '1 minute ago' -o cat | grep -E 'scrolltile|STDUMP'`).

## Known limitations and next steps

- **Wheel / touchpad scrolling is not implemented yet.** Mouse-first tiling works through
  clicks, title-bar drags, edge drags and the shortcuts above. Scrolling the strip with the
  mouse wheel or touchpad requires input handling in a C++ KWin effect (JavaScript effects
  cannot intercept pointer/wheel events). That is the main planned next phase.
- **Virtual desktops are the workspaces.** Dynamic per-monitor workspaces (niri's model) are
  out of scope for now; each output × virtual desktop has its own strip.
- **No per-app width memory yet.** Floating windows remember their column and width, but new
  columns always use `defaultWidthPercent` unless resized. Per-class width/stack preferences
  would be a natural follow-up.
- **KWin's own quick-tile shortcuts** (`Meta+Left/Right/Up/Down`) overlap with ScrollTile's
  focus shortcuts. The installer disables those four KWin quick-tile defaults when they still
  have their stock bindings; if you re-enable them manually they may steal the keys. KWin's
  maximize is already intercepted.
- **Window size hints** can make some apps refuse to shrink to a narrow column; they may look
  cramped, or you can add their class to `excludedClasses` to keep them floating.
- **Multiple outputs** use KWin's per-output current desktop where available
  (`currentDesktopForScreen`), with a fallback to the global current desktop on older KWin.
- The motion effect animates every script-driven geometry change, including the second
  off-screen pass; it retargets from the current visual position so this stays continuous.

## Credits

The retarget-from-current-position animation approach in `ScrollTile Motion` is inspired by
Ribbon Glide (MIT) by George Dumitrescu. KWin API patterns and edge-case handling were informed
by looking at Kiri/Karousel and Ribbon (both open source); ScrollTile shares no code with them
and is an independent implementation.

## License

MIT — see [LICENSE](LICENSE).
