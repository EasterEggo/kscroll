import { clamp, parseConfig, type Config } from "../core/config.ts";
import { dropColumnIndex, layoutStrip } from "../core/layout.ts";
import { ScrollModel } from "../core/model.ts";
import type { MoveResult, Strip, StripKey, WindowId } from "../core/index.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const workspace: any;
declare const KWin: any;
declare const readConfig: (key: string, defaultValue?: unknown) => unknown;
declare const registerShortcut: (title: string, text: string, keySequence: string, callback: () => void) => boolean;
declare const print: (...args: unknown[]) => void;

interface KWinRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface KWinSignal {
  connect(callback: (...args: any[]) => void): void;
  disconnect(callback: (...args: any[]) => void): void;
}

interface KWinWindow {
  internalId: unknown;
  caption: string;
  resourceClass: string;
  resourceName: string;
  desktopFileName: string;
  normalWindow: boolean;
  specialWindow: boolean;
  dialog: boolean;
  transient: boolean;
  transientFor: unknown;
  modal: boolean;
  splash: boolean;
  utility: boolean;
  desktopWindow: boolean;
  dock: boolean;
  skipTaskbar: boolean;
  skipSwitcher: boolean;
  keepAbove: boolean;
  onAllDesktops: boolean;
  fullScreen: boolean;
  minimized: boolean;
  moveable: boolean;
  resizeable: boolean;
  active: boolean;
  demandsAttention: boolean;
  move: boolean;
  resize: boolean;
  maximizeMode: number;
  frameGeometry: KWinRect;
  desktops: Array<{ id: string }>;
  output: { name: string; geometry?: KWinRect } | null;
  setMaximize(vertically: boolean, horizontally: boolean): void;
  frameGeometryChanged: KWinSignal;
  interactiveMoveResizeStarted: KWinSignal;
  interactiveMoveResizeFinished: KWinSignal;
  maximizedChanged: KWinSignal;
  fullScreenChanged: KWinSignal;
  minimizedChanged: KWinSignal;
  desktopsChanged: KWinSignal;
  outputChanged: KWinSignal;
  keepAboveChanged: KWinSignal;
  skipTaskbarChanged: KWinSignal;
  tileChanged: KWinSignal;
}

type DragKind = "move" | "resize";

function windowId(win: KWinWindow): WindowId {
  return String(win.internalId);
}

function sameRect(a: KWinRect, b: KWinRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

class Connections {
  private readonly list: Array<{ signal: KWinSignal; handler: (...args: any[]) => void }> = [];

  add(signal: KWinSignal | undefined, handler: (...args: any[]) => void): void {
    if (!signal || typeof signal.connect !== "function") return;
    try {
      signal.connect(handler);
      this.list.push({ signal, handler });
    } catch (error) {
      print(`[scrolltile] could not connect signal: ${String(error)}`);
    }
  }

  disconnectAll(): void {
    for (const { signal, handler } of this.list) {
      try {
        signal.disconnect(handler);
      } catch {
        // The window or engine may already be gone during teardown.
      }
    }
    this.list.length = 0;
  }
}

interface ManagedWindow {
  win: KWinWindow;
  connections: Connections;
}

/**
 * KWin adapter. It translates between KWin's Window objects and the pure ScrollModel,
 * writes geometry, and owns shortcuts, focus and KWin-specific edge handling.
 */
export class ScrollTileAdapter {
  readonly model: ScrollModel;
  private readonly wins = new Map<WindowId, ManagedWindow>();
  private readonly workspaceConnections = new Connections();
  private readonly drags = new Map<WindowId, DragKind>();
  /** Windows whose geometry has gone fullscreen before KWin's fullScreen flag flipped. */
  private readonly fullScreenPending = new Set<WindowId>();
  private lastActiveId: WindowId | null = null;
  private applying = 0;
  private stopping = false;

  private readonly ws: any;
  readonly config: Config;
  private readonly log: (...args: unknown[]) => void;

  constructor(ws: any, config: Config, log: (...args: unknown[]) => void = print) {
    this.ws = ws;
    this.config = config;
    this.log = log;
    this.model = new ScrollModel(config);
  }

  // ---------------------------------------------------------------- lifecycle

  start(): void {
    this.connectWorkspace();
    this.registerShortcuts();
    this.adoptExisting();
    this.log(`[scrolltile] started (${this.wins.size} tiled windows, ${this.model.getStrips().length} strips)`);
  }

  stop(): void {
    this.stopping = true;
    this.workspaceConnections.disconnectAll();
    for (const { connections } of this.wins.values()) connections.disconnectAll();
    this.wins.clear();
    this.drags.clear();
    this.fullScreenPending.clear();
  }

  private connectWorkspace(): void {
    const c = this.workspaceConnections;
    c.add(this.ws.windowAdded, (win: KWinWindow) => this.onWindowAdded(win));
    c.add(this.ws.windowRemoved, (win: KWinWindow) => this.onWindowRemoved(win));
    c.add(this.ws.windowActivated, (win: KWinWindow | null) => this.onWindowActivated(win));
    c.add(this.ws.currentDesktopChanged, () => this.onCurrentDesktopChanged());
    c.add(this.ws.screensChanged, () => this.onScreensChanged());
    c.add(this.ws.desktopLayoutChanged, () => this.onScreensChanged());
    c.add(this.ws.virtualScreenGeometryChanged, () => this.onScreensChanged());
    c.add(this.ws.virtualScreenSizeChanged, () => this.onScreensChanged());
    c.add(this.ws.desktopsChanged, () => this.onDesktopsChanged());
  }

  // ---------------------------------------------------------------- window classification and adoption

  /** Whether KWin should hand this window to the scrolling tiler at all. */
  private isCandidate(win: KWinWindow | null | undefined): boolean {
    if (!win) return false;
    try {
      if (!win.normalWindow || win.specialWindow) return false;
      if (win.dialog || win.transient || win.transientFor || win.modal) return false;
      if (win.splash || win.utility || win.desktopWindow || win.dock) return false;
      if (win.skipTaskbar || win.skipSwitcher) return false;
      if (win.keepAbove || win.onAllDesktops) return false;
      if (win.fullScreen) return false;
      if (!win.moveable || !win.resizeable) return false;
      if (!win.output || !win.output.name) return false;
      const geometry = win.frameGeometry;
      if (!geometry || geometry.width < 50 || geometry.height < 50) return false;

      const classes = [win.resourceClass, win.resourceName, win.desktopFileName]
        .filter((value) => typeof value === "string")
        .map((value) => value.toLowerCase());
      for (const excluded of this.config.excludedClasses) {
        if (classes.some((name) => name === excluded || name.endsWith(`.${excluded}`) || name.startsWith(`${excluded}.`))) {
          return false;
        }
      }
      return true;
    } catch (error) {
      this.log(`[scrolltile] classification failed: ${String(error)}`);
      return false;
    }
  }

  private outputName(win: KWinWindow): string {
    return String(win.output?.name ?? this.ws.activeScreen?.name ?? this.ws.screens[0]?.name ?? "unknown");
  }

  private currentDesktopId(outputName: string): string {
    try {
      if (typeof this.ws.currentDesktopForScreen === "function") {
        const output = this.ws.screens.find((candidate: any) => String(candidate.name) === outputName);
        const desktop = output ? this.ws.currentDesktopForScreen(output) : null;
        if (desktop) return String(desktop.id);
      }
    } catch {
      // Older KWin: fall through to the global current desktop.
    }
    return String(this.ws.currentDesktop.id);
  }

  private windowDesktopId(win: KWinWindow): string {
    const desktops = win.desktops;
    if (desktops && desktops.length > 0) return String(desktops[0]!.id);
    return this.currentDesktopId(this.outputName(win));
  }

  private isOnCurrentDesktop(desktopId: string, outputName: string): boolean {
    return this.currentDesktopId(outputName) === desktopId;
  }

  private adoptExisting(): void {
    const active = this.ws.activeWindow as KWinWindow | null;
    const activeId = active ? windowId(active) : null;
    const groups = new Map<StripKey, KWinWindow[]>();

    for (const win of this.ws.windowList() as KWinWindow[]) {
      if (!this.isCandidate(win)) continue;
      const output = this.outputName(win);
      const desktop = this.windowDesktopId(win);
      const key = `${output}\u0000${desktop}`;
      const group = groups.get(key) ?? [];
      group.push(win);
      groups.set(key, group);
    }

    for (const [key, group] of groups) {
      const output = key.split("\u0000")[0]!;
      const desktop = key.split("\u0000")[1]!;
      // Existing windows are adopted in their left-to-right, top-to-bottom visual order.
      group.sort((a, b) => {
        const ga = a.frameGeometry;
        const gb = b.frameGeometry;
        return ga.x - gb.x || ga.y - gb.y;
      });
      const strip = this.model.getOrCreateStrip(output, desktop);
      for (const win of group) {
        const id = windowId(win);
        if (this.wins.has(id)) continue;
        this.wins.set(id, { win, connections: this.trackWindow(win) });
        this.model.addWindow(id, output, desktop, { index: strip.columns.length, focus: false });
        if (win.minimized) this.model.setMinimized(id, true);
      }
      this.model.ensureFocus(strip);
    }

    this.lastActiveId = activeId;
    if (activeId !== null && this.model.locate(activeId)) {
      this.model.setFocus(activeId);
    }
    this.layoutAll();
  }

  private trackWindow(win: KWinWindow): Connections {
    const c = new Connections();
    c.add(win.interactiveMoveResizeStarted, () => this.onInteractiveStart(win));
    c.add(win.interactiveMoveResizeFinished, () => this.onInteractiveFinish(win));
    c.add(win.maximizedChanged, () => this.onMaximizedChanged(win));
    c.add(win.fullScreenChanged, () => this.onFullScreenChanged(win));
    c.add(win.minimizedChanged, () => this.onMinimizedChanged(win));
    c.add(win.desktopsChanged, () => this.onDesktopOrOutputChanged(win));
    c.add(win.outputChanged, () => this.onDesktopOrOutputChanged(win));
    c.add(win.keepAboveChanged, () => this.onAvailabilityChanged(win));
    c.add(win.skipTaskbarChanged, () => this.onAvailabilityChanged(win));
    c.add(win.tileChanged, () => this.onTileChanged(win));
    c.add(win.frameGeometryChanged, () => this.onFrameGeometryChanged(win));
    return c;
  }

  private onWindowAdded(win: KWinWindow): void {
    if (this.stopping) return;
    this.tryAdopt(win, true);
  }

  private tryAdopt(win: KWinWindow, isNew: boolean): boolean {
    if (!this.isCandidate(win)) return false;
    const id = windowId(win);
    if (this.wins.has(id) && this.model.locate(id)) return false;

    let entry = this.wins.get(id);
    if (!entry) {
      entry = { win, connections: this.trackWindow(win) };
      this.wins.set(id, entry);
    }
    // A window that opens maximized (browsers often do) must be restored before we can
    // give it tiled geometry. KWin's maximize is not part of the scrolling model.
    if (win.maximizeMode !== 0) {
      this.applying++;
      try {
        win.setMaximize(false, false);
      } catch (error) {
        this.log(`[scrolltile] could not unmaximize new window: ${String(error)}`);
      } finally {
        this.applying--;
      }
    }
    const output = this.outputName(win);
    const desktop = this.windowDesktopId(win);
    const strip = this.model.getOrCreateStrip(output, desktop);
    const focus = this.config.focusOnNewWindow && this.isOnCurrentDesktop(desktop, output);
    const takesFocus = !win.minimized && (focus || strip.focusedWindow === null);
    const previousActive = this.lastActiveId;
    this.model.addWindow(id, output, desktop, { focus: takesFocus });
    if (win.minimized) this.model.setMinimized(id, true);
    // Activate first, then lay out: KWin constrains the active window differently while
    // it is being moved, and the old active window is about to scroll off-screen.
    if (takesFocus) this.activate(id);
    this.layoutStrip(strip.key);
    if (!takesFocus && previousActive && this.ws.activeWindow === win) {
      this.activate(previousActive);
    }
    if (isNew) this.debugState("adopted");
    return true;
  }

  private forgetWindow(win: KWinWindow): ManagedWindow | undefined {
    const id = windowId(win);
    const entry = this.wins.get(id);
    if (entry) {
      entry.connections.disconnectAll();
      this.wins.delete(id);
    }
    this.drags.delete(id);
    this.fullScreenPending.delete(id);
    return entry;
  }

  // ---------------------------------------------------------------- workspace events

  private onWindowRemoved(win: KWinWindow): void {
    if (this.stopping) return;
    const id = windowId(win);
    let wasActive = false;
    try {
      wasActive = win.active === true || this.ws.activeWindow === win;
    } catch {
      wasActive = false;
    }
    const entry = this.wins.get(id);
    if (!entry) {
      this.model.forgetWindow(id);
      return;
    }
    this.forgetWindow(win);
    const result = this.model.removeWindow(id);
    if (!result) {
      this.model.forgetWindow(id);
      return;
    }
    this.layoutStrip(result.stripKey);
    const focused = wasActive || this.lastActiveId === id;
    if (focused) this.lastActiveId = null;
    if (focused && result.nextFocusId) this.activate(result.nextFocusId);
  }

  private onWindowActivated(win: KWinWindow | null): void {
    if (this.stopping || !win) return;
    const id = windowId(win);
    this.lastActiveId = id;
    const strip = this.model.setFocus(id);
    if (strip) {
      this.layoutStrip(strip.key);
    }
  }

  private onCurrentDesktopChanged(): void {
    this.layoutCurrentDesktop();
  }

  private onScreensChanged(): void {
    this.layoutAll();
  }

  private onDesktopsChanged(): void {
    this.model.pruneEmptyStrips();
    this.layoutAll();
  }

  private onInteractiveStart(win: KWinWindow): void {
    const id = windowId(win);
    if (!this.model.locate(id)) return;
    this.drags.set(id, win.resize ? "resize" : "move");
  }

  private onInteractiveFinish(win: KWinWindow): void {
    const id = windowId(win);
    const kind = this.drags.get(id);
    this.drags.delete(id);
    if (!kind || this.stopping) return;

    // The window may have been dragged to another output or desktop.
    this.relocateIfNeeded(win, true);
    const location = this.model.locate(id);
    if (!location) return;
    const strip = location.strip;
    const area = this.workArea(strip);
    if (!area) return;

    if (kind === "resize") {
      const width = win.frameGeometry.width;
      if (width > 0) {
        const usableWidth = Math.max(1, area.width - 2 * this.config.outerGap);
        const result = this.model.setWidthFromPixels(strip, location.column.id, width, usableWidth, this.config.innerGap);
        if (result.changed) this.layoutStrip(strip.key);
        else this.layoutStrip(strip.key);
      } else {
        this.layoutStrip(strip.key);
      }
    } else {
      const before = layoutStrip(strip, area, this.config, this.model.minimizedSet());
      let pointerX = win.frameGeometry.x + win.frameGeometry.width / 2;
      try {
        const cursor = this.ws.cursorPos;
        if (cursor && Number.isFinite(cursor.x)) pointerX = cursor.x;
      } catch {
        // No cursor position available: fall back to the window centre.
      }
      const targetIndex = dropColumnIndex(before.columns, location.column.id, pointerX);
      this.model.moveColumnTo(strip, location.column.id, targetIndex);
      this.layoutStrip(strip.key);
      this.activate(id);
    }
    this.debugState("interactive finish");
  }

  private onMaximizedChanged(win: KWinWindow): void {
    if (this.applying || this.stopping) return;
    const id = windowId(win);
    // A fullscreen transition can also set maximize flags on some clients. Leave it alone;
    // KWin owns fullscreen geometry.
    if (win.fullScreen) return;
    // A preceding frameGeometryChanged that filled the output may have looked like the
    // start of a fullscreen transition; this signal tells us it was a maximize instead.
    this.fullScreenPending.delete(id);
    const location = this.model.locate(id);
    if (!location) return;
    if (win.maximizeMode !== 0) {
      // niri has no traditional maximize: maximizing a tiled window expands its column
      // to the full work-area width, and the strip keeps managing the window.
      this.applying++;
      try {
        win.setMaximize(false, false);
      } catch (error) {
        this.log(`[scrolltile] could not unmaximize window: ${String(error)}`);
      } finally {
        this.applying--;
      }
      // Toggle: maximizing a full-width column returns it to the width it had before.
      this.model.toggleFullWidthById(location.strip, location.column.id);
    }
    this.layoutStrip(location.strip.key);
  }

  private onFullScreenChanged(win: KWinWindow): void {
    if (this.applying || this.stopping) return;
    const id = windowId(win);
    this.fullScreenPending.delete(id);
    const location = this.model.locate(id);
    if (location) {
      // Entering fullscreen does not change the tiled layout behind the fullscreen window;
      // KWin owns its geometry. Only lay out again when it returns to the strip.
      if (!win.fullScreen) this.layoutStrip(location.strip.key);
    } else if (!win.fullScreen) {
      this.tryAdopt(win, false);
    }
  }

  private onMinimizedChanged(win: KWinWindow): void {
    if (this.stopping) return;
    const id = windowId(win);
    const location = this.model.locate(id);
    if (!location) return;
    const result = this.model.setMinimized(id, win.minimized);
    if (!result || !result.changed) return;

    // If KWin activated the restored window before telling us it is visible again,
    // make sure the model's focus follows it.
    if (!win.minimized && this.ws.activeWindow === win) this.model.setFocus(id);
    this.layoutStrip(result.stripKey);

    if (win.minimized) {
      const active = this.ws.activeWindow as KWinWindow | null;
      if (active && active !== win && !active.minimized) {
        // KWin already chose the next active window: follow it.
        const activeId = windowId(active);
        if (this.model.locate(activeId)) this.model.setFocus(activeId);
      } else if (result.focusId) {
        // Nobody else took focus yet: hand it to the next visible tiled window.
        this.activate(result.focusId);
      }
    }
    this.debugState(win.minimized ? "minimized" : "restored");
  }

  private onDesktopOrOutputChanged(win: KWinWindow): void {
    const id = windowId(win);
    if (this.stopping || this.drags.has(id)) return;
    this.relocateIfNeeded(win, false);
  }

  private onAvailabilityChanged(win: KWinWindow): void {
    const id = windowId(win);
    if (this.stopping) return;
    if (this.model.locate(id)) {
      if (!this.isCandidate(win)) this.floatOut(id, "no longer eligible");
      return;
    }
    if (this.model.isFloating(id) && this.isCandidate(win)) {
      this.toggleFloating(id, win);
    }
  }

  private onTileChanged(win: KWinWindow): void {
    if (this.applying || this.stopping) return;
    const location = this.model.locate(windowId(win));
    if (location) this.layoutStrip(location.strip.key);
  }

  /**
   * KWin refuses to move a window that is currently fully on-screen straight to a
   * position that is completely off-screen: it clamps it so ~100px stay visible. Moving a
   * window that already sticks out off-screen is allowed, though. When KWin's applied
   * geometry differs from the layout target, run the layout once more; by then the window
   * is partially off-screen and the second move takes it all the way out.
   */
  private onFrameGeometryChanged(win: KWinWindow): void {
    if (this.stopping) return;
    const id = windowId(win);
    if (this.drags.has(id)) return;
    // KWin applies the fullscreen geometry a moment before it sets the fullScreen flag
    // and emits fullScreenChanged. Without this guard the tiler would immediately snap the
    // window back to its column, leaving it flagged fullscreen but not actually fullscreen.
    if (win.fullScreen || this.coversOutput(win, win.frameGeometry)) {
      if (!win.fullScreen) this.fullScreenPending.add(id);
      return;
    }
    this.fullScreenPending.delete(id);
    const location = this.model.locate(id);
    if (!location) return;
    if (win.minimized || win.move || win.resize) return;
    const strip = location.strip;
    const area = this.workArea(strip);
    if (!area) return;
    const result = layoutStrip(strip, area, this.config, this.model.minimizedSet());
    const placement = result.placements.find((candidate) => candidate.windowId === id);
    if (!placement) return;
    const current = win.frameGeometry;
    const wanted = placement.rect;
    if (
      Math.abs(current.x - wanted.x) >= 1 ||
      Math.abs(current.y - wanted.y) >= 1 ||
      Math.abs(current.width - wanted.width) >= 1 ||
      Math.abs(current.height - wanted.height) >= 1
    ) {
      this.layoutStrip(strip.key);
    }
  }

  private relocateIfNeeded(win: KWinWindow, whileDragging: boolean): void {
    const id = windowId(win);
    const location = this.model.locate(id);
    if (!location) return;
    if (!win.output || !win.output.name) return;
    const targetOutput = this.outputName(win);
    const targetDesktop = this.windowDesktopId(win);
    if (location.strip.output === targetOutput && location.strip.desktop === targetDesktop) return;

    const oldKey = location.strip.key;
    const wasActive = this.ws.activeWindow === win;
    const focus = wasActive && this.isOnCurrentDesktop(targetDesktop, targetOutput);
    const target = this.model.relocateWindow(id, targetOutput, targetDesktop, focus);
    this.layoutStrip(oldKey);
    if (target) this.layoutStrip(target.key);
    if (whileDragging && target) this.layoutStrip(target.key);
    if (focus) this.activate(id);
  }

  // ---------------------------------------------------------------- geometry

  /** Whether `rect` fills the window's entire output (as a fullscreen window does). */
  private coversOutput(win: KWinWindow, rect: KWinRect): boolean {
    const output = win.output?.geometry;
    if (!output || output.width <= 0 || output.height <= 0) return false;
    const tolerance = 1;
    return (
      rect.x <= output.x + tolerance &&
      rect.y <= output.y + tolerance &&
      rect.x + rect.width >= output.x + output.width - tolerance &&
      rect.y + rect.height >= output.y + output.height - tolerance
    );
  }

  private workArea(strip: Strip): KWinRect | null {
    const output = this.ws.screens.find((candidate: any) => String(candidate.name) === strip.output);
    const desktop = this.ws.desktops.find((candidate: any) => String(candidate.id) === strip.desktop);
    if (!output || !desktop) return null;
    try {
      const area = this.ws.clientArea(KWin.MaximizeArea, output, desktop) as KWinRect;
      if (!area || area.width <= 0 || area.height <= 0) return null;
      return { x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) };
    } catch (error) {
      this.log(`[scrolltile] clientArea failed: ${String(error)}`);
      return null;
    }
  }

  private layoutStrip(key: StripKey): void {
    const strip = this.model.getStrip(key);
    if (!strip || strip.columns.length === 0) return;
    const area = this.workArea(strip);
    if (!area) return;
    const result = layoutStrip(strip, area, this.config, this.model.minimizedSet());
    this.applying++;
    try {
      for (const placement of result.placements) {
        const entry = this.wins.get(placement.windowId);
        if (!entry) continue;
        const win = entry.win;
        // KWin owns fullscreen geometry, and minimized windows have no visible frame.
        if (win.fullScreen || win.minimized || this.fullScreenPending.has(placement.windowId)) continue;
        const current = win.frameGeometry;
        const wanted = placement.rect;
        // Sub-pixel tolerance: fractional scaling makes KWin snap requested logical
        // geometry to physical pixels, so exact equality would fight the compositor.
        if (
          Math.abs(current.x - wanted.x) >= 1 ||
          Math.abs(current.y - wanted.y) >= 1 ||
          Math.abs(current.width - wanted.width) >= 1 ||
          Math.abs(current.height - wanted.height) >= 1
        ) {
          try {
            win.frameGeometry = { x: wanted.x, y: wanted.y, width: wanted.width, height: wanted.height };
          } catch (error) {
            this.log(`[scrolltile] could not set geometry for ${win.resourceClass}: ${String(error)}`);
          }
        }
      }
    } finally {
      this.applying--;
    }
  }

  private layoutAll(): void {
    for (const strip of this.model.getStrips()) this.layoutStrip(strip.key);
  }

  private layoutCurrentDesktop(): void {
    for (const strip of this.model.getStrips()) {
      if (this.isOnCurrentDesktop(strip.desktop, strip.output)) this.layoutStrip(strip.key);
    }
  }

  private activate(id: WindowId): void {
    const entry = this.wins.get(id);
    if (!entry || entry.win.minimized) return;
    if (this.ws.activeWindow === entry.win) return;
    try {
      this.ws.activeWindow = entry.win;
    } catch (error) {
      this.log(`[scrolltile] could not activate window: ${String(error)}`);
    }
  }

  // ---------------------------------------------------------------- commands

  private activeTiled(): { id: WindowId; strip: Strip } | null {
    const active = this.ws.activeWindow as KWinWindow | null;
    if (!active) return null;
    const id = windowId(active);
    const location = this.model.locate(id);
    if (!location) return null;
    return { id, strip: location.strip };
  }

  private withActiveStrip(transform: (strip: Strip) => MoveResult | null): void {
    const active = this.activeTiled();
    if (!active) return;
    let result: MoveResult | null;
    try {
      result = transform(active.strip);
    } catch (error) {
      this.log(`[scrolltile] command failed: ${String(error)}`);
      return;
    }
    if (!result || !result.changed) return;
    this.layoutStrip(active.strip.key);
    if (result.focusId && result.focusId !== active.id) this.activate(result.focusId);
    this.debugState("command");
  }

  // ---------------------------------------------------------------- virtual desktops

  private desktopAtIndex(index: number): any | null {
    const desktops = this.ws.desktops as any[] | undefined;
    if (!desktops || index < 0 || index >= desktops.length) return null;
    return desktops[index] ?? null;
  }

  /** Switch to the virtual desktop at `index` (0-based), if it exists. */
  private switchToDesktop(index: number): void {
    const desktop = this.desktopAtIndex(index);
    if (!desktop) return;
    try {
      const current = this.ws.currentDesktop as any;
      if (current && String(current.id) === String(desktop.id)) return;
      this.ws.currentDesktop = desktop;
    } catch (error) {
      this.log(`[scrolltile] could not switch desktop: ${String(error)}`);
    }
  }

  /** Send the focused tiled window to the virtual desktop at `index` (0-based). */
  private sendActiveToDesktop(index: number): void {
    const target = this.desktopAtIndex(index);
    if (!target) return;
    const active = this.ws.activeWindow as KWinWindow | null;
    if (!active) return;
    const id = windowId(active);
    const location = this.model.locate(id);
    const targetId = String(target.id);
    if (!location) {
      // Floating normal windows are not part of a strip, so KWin alone can move them.
      if (!active.normalWindow || active.dialog || active.specialWindow || active.onAllDesktops) return;
      if (this.windowDesktopId(active) === targetId) return;
      try {
        active.desktops = [target];
      } catch (error) {
        this.log(`[scrolltile] could not move window to desktop: ${String(error)}`);
      }
      return;
    }

    const output = location.strip.output;
    const oldKey = location.strip.key;
    if (location.strip.desktop === targetId) return;

    const wasActive = this.ws.activeWindow === active;
    try {
      // KWin owns the window's desktop membership; its desktopsChanged signal (or the
      // explicit relocateIfNeeded below) brings the model and layout along.
      active.desktops = [target];
    } catch (error) {
      this.log(`[scrolltile] could not move window to desktop: ${String(error)}`);
      return;
    }

    let after = this.model.locate(id);
    if (after && after.strip.desktop !== targetId) {
      this.relocateIfNeeded(active, false);
      after = this.model.locate(id);
    }
    if (!after || after.strip.desktop !== targetId) return;

    // Sending the focused window away should hand focus to a neighbour on the old strip.
    if (wasActive && this.ws.activeWindow === active && !this.isOnCurrentDesktop(targetId, output)) {
      const oldStrip = this.model.getStrip(oldKey);
      const next = oldStrip ? this.model.focusedWindow(oldStrip) : null;
      if (next) this.activate(next);
    }
    this.debugState(`sent to desktop ${index + 1}`);
  }

  private toggleFloating(id: WindowId, win: KWinWindow): void {
    if (!this.wins.has(id)) {
      this.wins.set(id, { win, connections: this.trackWindow(win) });
    }
    const output = this.outputName(win);
    const desktop = this.windowDesktopId(win);
    const wasActive = this.ws.activeWindow === win;
    const result = this.model.toggleFloat(id, { output, desktop });
    if (!result) return;
    this.layoutStrip(result.stripKey);
    if (result.floating) {
      if (wasActive && result.nextFocusId) this.activate(result.nextFocusId);
    } else if (result.nextFocusId) {
      this.activate(result.nextFocusId);
    }
    this.debugState(result.floating ? "floated" : "tiled");
  }

  private floatOut(id: WindowId, reason: string): void {
    const location = this.model.locate(id);
    if (!location) return;
    const entry = this.wins.get(id);
    const wasActive = !!entry && this.ws.activeWindow === entry.win;
    const result = this.model.toggleFloat(id);
    if (!result) return;
    this.layoutStrip(result.stripKey);
    if (wasActive && result.nextFocusId) this.activate(result.nextFocusId);
    this.debugState(`floated (${reason})`);
  }

  private commandToggleFloating(): void {
    const active = this.ws.activeWindow as KWinWindow | null;
    if (!active) return;
    const id = windowId(active);
    if (this.model.locate(id)) {
      this.floatOut(id, "user");
    } else if (this.model.isFloating(id) || this.isCandidate(active)) {
      this.toggleFloating(id, active);
    }
  }

  private registerShortcuts(): void {
    const bind = (id: string, text: string, keys: string, action: () => void): void => {
      const guarded = (): void => {
        try {
          action();
        } catch (error) {
          this.log(`[scrolltile] shortcut ${id} failed: ${String(error)}`);
        }
      };
      try {
        registerShortcut(`scrolltile-${id}`, `ScrollTile: ${text}`, keys, guarded);
      } catch (error) {
        this.log(`[scrolltile] could not register ${id}: ${String(error)}`);
      }
    };

    bind("focus-column-left", "Focus column left", "Meta+Left", () =>
      this.withActiveStrip((strip) => this.model.focusColumn(strip, -1)),
    );
    bind("focus-column-right", "Focus column right", "Meta+Right", () =>
      this.withActiveStrip((strip) => this.model.focusColumn(strip, 1)),
    );
    bind("focus-window-up", "Focus window up", "Meta+Up", () =>
      this.withActiveStrip((strip) => this.model.focusInColumn(strip, -1)),
    );
    bind("focus-window-down", "Focus window down", "Meta+Down", () =>
      this.withActiveStrip((strip) => this.model.focusInColumn(strip, 1)),
    );
    bind("focus-first", "Focus first column", "Meta+Alt+Home", () =>
      this.withActiveStrip((strip) => this.model.focusColumnEdge(strip, "first")),
    );
    bind("focus-last", "Focus last column", "Meta+Alt+End", () =>
      this.withActiveStrip((strip) => this.model.focusColumnEdge(strip, "last")),
    );
    bind("move-column-left", "Move column left", "Meta+Alt+Shift+H", () =>
      this.withActiveStrip((strip) => this.model.moveColumn(strip, -1)),
    );
    bind("move-column-right", "Move column right", "Meta+Alt+Shift+L", () =>
      this.withActiveStrip((strip) => this.model.moveColumn(strip, 1)),
    );
    bind("move-window-up", "Move window up in column", "Meta+Alt+Shift+K", () =>
      this.withActiveStrip((strip) => this.model.moveWindowInColumn(strip, -1)),
    );
    bind("move-window-down", "Move window down in column", "Meta+Alt+Shift+J", () =>
      this.withActiveStrip((strip) => this.model.moveWindowInColumn(strip, 1)),
    );
    bind("consume-or-expel-left", "Consume or expel window left", "Meta+Alt+Comma", () =>
      this.withActiveStrip((strip) => this.model.consumeOrExpel(strip, -1)),
    );
    bind("consume-or-expel-right", "Consume or expel window right", "Meta+Alt+Period", () =>
      this.withActiveStrip((strip) => this.model.consumeOrExpel(strip, 1)),
    );
    bind("cycle-width-forward", "Next column width preset", "Meta+Alt+R", () =>
      this.withActiveStrip((strip) => this.model.cycleWidth(strip, 1)),
    );
    bind("cycle-width-backward", "Previous column width preset", "Meta+Alt+Shift+R", () =>
      this.withActiveStrip((strip) => this.model.cycleWidth(strip, -1)),
    );
    bind("toggle-full-width", "Toggle full-width column", "Meta+F", () =>
      this.withActiveStrip((strip) => this.model.toggleFullWidth(strip)),
    );
    bind("toggle-floating", "Toggle floating", "Meta+Alt+T", () => this.commandToggleFloating());
    bind("reset-widths", "Reset column widths on this workspace", "Meta+Alt+0", () =>
      this.withActiveStrip((strip) => this.model.resetWidths(strip)),
    );

    // Virtual desktops: Meta+1..9 switches workspace, Meta+Shift+1..9 sends the focused
    // window there. KWin consumes Shift for shifted digits before matching global shortcuts,
    // so Meta+Shift+1 arrives as Meta+! (US layout). Register the shifted symbols so the
    // physical Meta+Shift+digit chords actually match. The installer frees these keys from
    // KWin's and Plasma's own desktop/task-manager actions.
    const shiftedDigits = ["!", "@", "#", "$", "%", "^", "&", "*", "("];
    for (let n = 1; n <= 9; n++) {
      bind(`switch-desktop-${n}`, `Switch to workspace ${n}`, `Meta+${n}`, () =>
        this.switchToDesktop(n - 1),
      );
      bind(
        `send-to-desktop-${n}`,
        `Send window to workspace ${n}`,
        `Meta+${shiftedDigits[n - 1]}`,
        () => this.sendActiveToDesktop(n - 1),
      );
    }
  }

  // ---------------------------------------------------------------- diagnostics

  private debugState(event: string): void {
    if (!this.config.debug) return;
    try {
      const active = this.ws.activeWindow as KWinWindow | null;
      const activeId = active ? windowId(active) : "-";
      const strips = this.model.getStrips().map((strip) => ({
        strip: `${strip.output}/${strip.desktop}`,
        focus: strip.focusedWindow,
        columns: strip.columns.map((column) => ({
          id: column.id,
          width: Number(column.width.toFixed(3)),
          windows: column.windows,
          active: column.active,
        })),
      }));
      this.log(`[scrolltile] ${event} active=${activeId} ${JSON.stringify(strips)}`);
    } catch (error) {
      this.log(`[scrolltile] debug failed: ${String(error)}`);
    }
  }
}

export function readConfigFromKWin(): Config {
  return parseConfig({
    innerGap: readConfig("innerGap", 16),
    outerGap: readConfig("outerGap", 16),
    defaultWidthPercent: readConfig("defaultWidthPercent", 50),
    minColumnWidth: readConfig("minColumnWidth", 240),
    maxColumnWidthPercent: readConfig("maxColumnWidthPercent", 150),
    widthPresets: readConfig("widthPresets", "25,33.33,50,66.67,75,100"),
    focusOnNewWindow: readConfig("focusOnNewWindow", true),
    excludedClasses: readConfig("excludedClasses", ""),
    debug: readConfig("debug", false),
  });
}

export function startScrollTile(): ScrollTileAdapter | null {
  try {
    const config = readConfigFromKWin();
    const adapter = new ScrollTileAdapter(workspace, config, (...args: unknown[]) => print(...args));
    adapter.start();
    return adapter;
  } catch (error) {
    print(`[scrolltile] failed to start: ${String(error)}`);
    return null;
  }
}
