import { clamp, type Config } from "./config.ts";
import type {
  Column,
  FloatMemory,
  RemoveResult,
  Strip,
  StripKey,
  ToggleFloatResult,
  WindowId,
  WindowLocation,
} from "./types.ts";

export function stripKey(output: string, desktop: string): StripKey {
  return `${output}\u0000${desktop}`;
}

export interface AddOptions {
  /** Insert at this column index instead of to the right of the focused column. */
  index?: number;
  /** Column width fraction; defaults to config.defaultWidth. */
  width?: number;
  /** Whether the new window takes focus. Defaults to true. */
  focus?: boolean;
}

export interface MoveResult {
  stripKey: StripKey;
  changed: boolean;
  focusId: WindowId | null;
}

export interface MinimizeResult {
  stripKey: StripKey;
  changed: boolean;
  /** The visible window that should hold focus after this change, if any. */
  focusId: WindowId | null;
}

/**
 * The window-management model. It knows nothing about KWin, pixels or geometry: it only
 * stores strips, columns, focus, minimized windows and floating-window memory. The adapter
 * turns its answers into KWin calls, and `layoutStrip` turns a strip into rectangles.
 *
 * Minimized windows stay in their column (so they return to the exact same stack slot and
 * keep their column width), but they are hidden: layout skips them and focus navigation
 * never lands on them.
 */
export class ScrollModel {
  private readonly strips = new Map<StripKey, Strip>();
  private readonly locations = new Map<WindowId, { stripKey: StripKey; columnId: string }>();
  private readonly floating = new Map<WindowId, FloatMemory>();
  private readonly minimized = new Set<WindowId>();
  private columnCounter = 0;

  readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  // ---------------------------------------------------------------- strips and queries

  getStrip(key: StripKey): Strip | undefined {
    return this.strips.get(key);
  }

  getStrips(): Strip[] {
    return Array.from(this.strips.values());
  }

  getOrCreateStrip(output: string, desktop: string): Strip {
    const key = stripKey(output, desktop);
    let strip = this.strips.get(key);
    if (!strip) {
      strip = { key, output, desktop, columns: [], focusedWindow: null };
      this.strips.set(key, strip);
    }
    return strip;
  }

  locate(windowId: WindowId): WindowLocation | null {
    const entry = this.locations.get(windowId);
    if (!entry) return null;
    const strip = this.strips.get(entry.stripKey);
    if (!strip) return null;
    const columnIndex = strip.columns.findIndex((column) => column.id === entry.columnId);
    if (columnIndex < 0) return null;
    const column = strip.columns[columnIndex]!;
    const windowIndex = column.windows.indexOf(windowId);
    if (windowIndex < 0) return null;
    return { strip, column, columnIndex, windowIndex, windowId };
  }

  isTiled(windowId: WindowId): boolean {
    return this.locations.has(windowId);
  }

  isFloating(windowId: WindowId): boolean {
    return this.floating.has(windowId);
  }

  isMinimized(windowId: WindowId): boolean {
    return this.minimized.has(windowId);
  }

  /** The set to pass to `layoutStrip` so minimized windows take no space. */
  minimizedSet(): ReadonlySet<WindowId> {
    return this.minimized;
  }

  focusedWindow(strip: Strip): WindowId | null {
    const focused = strip.focusedWindow;
    if (
      focused !== null &&
      !this.minimized.has(focused) &&
      strip.columns.some((column) => column.windows.includes(focused))
    ) {
      return focused;
    }
    for (const column of strip.columns) {
      const visible = this.preferredWindowInColumn(column);
      if (visible !== null) return visible;
    }
    return null;
  }

  focusedLocation(strip: Strip): WindowLocation | null {
    const focused = this.focusedWindow(strip);
    return focused === null ? null : this.locate(focused);
  }

  private visibleWindowInColumn(column: Column): WindowId | null {
    for (const windowId of column.windows) {
      if (!this.minimized.has(windowId)) return windowId;
    }
    return null;
  }

  private preferredWindowInColumn(column: Column): WindowId | null {
    const active = column.windows[column.active];
    if (active !== undefined && !this.minimized.has(active)) return active;
    return this.visibleWindowInColumn(column);
  }

  private columnHasVisible(column: Column): boolean {
    return this.visibleWindowInColumn(column) !== null;
  }

  /** Next column with a visible window after `from` in `direction`, or -1. */
  private nextVisibleColumnIndex(strip: Strip, from: number, direction: 1 | -1): number {
    for (let i = from + direction; i >= 0 && i < strip.columns.length; i += direction) {
      if (this.columnHasVisible(strip.columns[i]!)) return i;
    }
    return -1;
  }

  private firstVisibleColumnIndex(strip: Strip, direction: 1 | -1): number {
    if (direction < 0) {
      for (let i = strip.columns.length - 1; i >= 0; i--) {
        if (this.columnHasVisible(strip.columns[i]!)) return i;
      }
    } else {
      for (let i = 0; i < strip.columns.length; i++) {
        if (this.columnHasVisible(strip.columns[i]!)) return i;
      }
    }
    return -1;
  }

  private focusColumnInternal(strip: Strip, columnIndex: number): MoveResult {
    const column = strip.columns[columnIndex];
    if (!column) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    const focusId = this.preferredWindowInColumn(column);
    if (focusId === null) {
      return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    }
    column.active = column.windows.indexOf(focusId);
    const changed = focusId !== strip.focusedWindow;
    strip.focusedWindow = focusId;
    return { stripKey: strip.key, changed, focusId };
  }

  /**
   * The visible window to focus when `windowId` is hidden or removed: another visible
   * window in the same column (below, then above), then the next visible column to the
   * right, then to the left.
   */
  private neighborFocusId(strip: Strip, location: WindowLocation): WindowId | null {
    const { column, columnIndex, windowIndex } = location;
    for (let i = windowIndex + 1; i < column.windows.length; i++) {
      const candidate = column.windows[i]!;
      if (!this.minimized.has(candidate)) return candidate;
    }
    for (let i = windowIndex - 1; i >= 0; i--) {
      const candidate = column.windows[i]!;
      if (!this.minimized.has(candidate)) return candidate;
    }
    for (let i = columnIndex + 1; i < strip.columns.length; i++) {
      const candidate = this.preferredWindowInColumn(strip.columns[i]!);
      if (candidate !== null) return candidate;
    }
    for (let i = columnIndex - 1; i >= 0; i--) {
      const candidate = this.preferredWindowInColumn(strip.columns[i]!);
      if (candidate !== null) return candidate;
    }
    return null;
  }

  // ---------------------------------------------------------------- membership

  /**
   * Adds a window as a new one-window column. By default it opens to the right of the
   * focused column and takes focus, like niri.
   */
  addWindow(windowId: WindowId, output: string, desktop: string, options: AddOptions = {}): Strip {
    const strip = this.getOrCreateStrip(output, desktop);
    if (this.locations.has(windowId)) return strip;

    let index = strip.columns.length;
    if (options.index !== undefined) {
      index = clamp(Math.trunc(options.index), 0, strip.columns.length);
    } else {
      const focused = this.focusedLocation(strip);
      if (focused) index = focused.columnIndex + 1;
    }

    const column: Column = {
      id: this.newColumnId(),
      windows: [windowId],
      active: 0,
      width: clamp(options.width ?? this.config.defaultWidth, 0.1, this.config.maxColumnWidth),
    };
    strip.columns.splice(index, 0, column);
    this.locations.set(windowId, { stripKey: strip.key, columnId: column.id });
    this.floating.delete(windowId);
    this.minimized.delete(windowId);
    if (options.focus !== false || strip.focusedWindow === null) {
      strip.focusedWindow = windowId;
    }
    return strip;
  }

  /** Removes a window from its strip. Returns null if the window was not tiled. */
  removeWindow(windowId: WindowId): RemoveResult {
    const location = this.locate(windowId);
    if (!location) return null;
    const { strip, column, columnIndex, windowIndex } = location;
    const wasFocused = strip.focusedWindow === windowId || this.focusedWindow(strip) === windowId;
    column.windows.splice(windowIndex, 1);
    column.active = clamp(column.active, 0, Math.max(0, column.windows.length - 1));

    if (column.windows.length === 0) {
      strip.columns.splice(columnIndex, 1);
    }

    let nextFocusId: WindowId | null;
    if (wasFocused) {
      const columnStillPresent = strip.columns.includes(column);
      const inColumn = columnStillPresent ? this.preferredWindowInColumn(column) : null;
      if (inColumn !== null) {
        nextFocusId = inColumn;
        column.active = column.windows.indexOf(inColumn);
      } else {
        // Search right from the old slot, then left. When the column was removed, the
        // right neighbour now sits at `columnIndex`; when it remains (all remaining
        // windows hidden), start after it.
        const rightStart = columnStillPresent ? columnIndex + 1 : columnIndex;
        let found: WindowId | null = null;
        for (let i = rightStart; i < strip.columns.length && found === null; i++) {
          found = this.preferredWindowInColumn(strip.columns[i]!);
        }
        for (let i = columnIndex - 1; i >= 0 && found === null; i--) {
          found = this.preferredWindowInColumn(strip.columns[i]!);
        }
        nextFocusId = found;
      }
      strip.focusedWindow = nextFocusId;
    } else {
      nextFocusId = this.focusedWindow(strip);
      if (strip.focusedWindow !== null && this.minimized.has(strip.focusedWindow)) {
        strip.focusedWindow = nextFocusId;
      }
    }

    this.locations.delete(windowId);
    this.floating.delete(windowId);
    this.minimized.delete(windowId);
    return { stripKey: strip.key, wasFocused, nextFocusId };
  }

  /**
   * Moves a window to the strip of another output/desktop, appending it as a new column.
   * Used when KWin moves a window between desktops or outputs. Returns the target strip.
   */
  relocateWindow(windowId: WindowId, output: string, desktop: string, focus = false): Strip | null {
    const location = this.locate(windowId);
    if (!location) return null;
    const oldStrip = location.strip;
    const oldKey = oldStrip.key;
    const oldWasFocused = this.focusedWindow(oldStrip) === windowId;
    const width = location.column.width;
    const wasMinimized = this.minimized.has(windowId);
    // Detach without forgetting the column width.
    this.removeWindow(windowId);
    const target = this.getOrCreateStrip(output, desktop);
    if (target.key === oldKey) {
      // Same strip: put it back where it was.
      this.addWindow(windowId, output, desktop, { index: location.columnIndex, width, focus: focus || oldWasFocused });
    } else {
      this.addWindow(windowId, output, desktop, { index: target.columns.length, width, focus });
    }
    if (wasMinimized) this.setMinimized(windowId, true);
    return target;
  }

  /** Drops empty strips, e.g. after their desktop was removed. */
  pruneEmptyStrips(): void {
    for (const [key, strip] of this.strips) {
      if (strip.columns.length === 0) this.strips.delete(key);
    }
    for (const [windowId, entry] of this.locations) {
      if (!this.strips.has(entry.stripKey)) this.locations.delete(windowId);
    }
    for (const windowId of this.minimized) {
      if (!this.locations.has(windowId)) this.minimized.delete(windowId);
    }
  }

  // ---------------------------------------------------------------- minimize / restore

  /**
   * Marks a tiled window as minimized or restored. A minimized window stays in its column
   * and keeps its width, but is hidden from layout and focus. If the minimized window had
   * focus, `focusId` is the visible neighbour that should take over.
   */
  setMinimized(windowId: WindowId, minimized: boolean): MinimizeResult | null {
    const location = this.locate(windowId);
    if (!location) return null;
    const strip = location.strip;
    const wasMinimized = this.minimized.has(windowId);
    if (wasMinimized === minimized) {
      return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    }

    if (minimized) {
      const hadFocus = strip.focusedWindow === windowId;
      this.minimized.add(windowId);
      let focusId = this.focusedWindow(strip);
      if (hadFocus || strip.focusedWindow === null) {
        focusId = this.neighborFocusId(strip, location);
        strip.focusedWindow = focusId;
        if (focusId !== null) {
          const nextLocation = this.locate(focusId);
          if (nextLocation) nextLocation.column.active = nextLocation.windowIndex;
        }
      }
      return { stripKey: strip.key, changed: true, focusId };
    }

    this.minimized.delete(windowId);
    const current = this.focusedWindow(strip);
    if (current !== null) {
      const currentLocation = this.locate(current);
      if (currentLocation) currentLocation.column.active = currentLocation.windowIndex;
      strip.focusedWindow = current;
    } else {
      strip.focusedWindow = null;
    }
    return { stripKey: strip.key, changed: true, focusId: current };
  }

  // ---------------------------------------------------------------- focus

  setFocus(windowId: WindowId): Strip | null {
    const location = this.locate(windowId);
    if (!location) return null;
    if (this.minimized.has(windowId)) return null;
    location.column.active = location.windowIndex;
    location.strip.focusedWindow = windowId;
    return location.strip;
  }

  /** Makes sure a non-empty strip has a visible focused window, e.g. after adoption. */
  ensureFocus(strip: Strip): WindowId | null {
    const focused = this.focusedWindow(strip);
    if (focused !== null) {
      this.setFocus(focused);
      return focused;
    }
    strip.focusedWindow = null;
    return null;
  }

  focusColumn(strip: Strip, delta: number): MoveResult {
    if (strip.columns.length === 0) return { stripKey: strip.key, changed: false, focusId: null };
    const current = this.focusedLocation(strip);
    let targetIndex: number;
    if (current) {
      if (delta === 0) targetIndex = current.columnIndex;
      else targetIndex = this.nextVisibleColumnIndex(strip, current.columnIndex, delta > 0 ? 1 : -1);
    } else {
      targetIndex = this.firstVisibleColumnIndex(strip, delta < 0 ? -1 : 1);
    }
    if (targetIndex < 0) {
      return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    }
    return this.focusColumnInternal(strip, targetIndex);
  }

  focusColumnAt(strip: Strip, columnIndex: number): MoveResult {
    if (strip.columns.length === 0) return { stripKey: strip.key, changed: false, focusId: null };
    const clamped = clamp(Math.trunc(columnIndex), 0, strip.columns.length - 1);
    let target = clamped;
    if (!this.columnHasVisible(strip.columns[target]!)) {
      let found = -1;
      for (let i = target + 1; i < strip.columns.length; i++) {
        if (this.columnHasVisible(strip.columns[i]!)) {
          found = i;
          break;
        }
      }
      if (found < 0) {
        for (let i = target - 1; i >= 0; i--) {
          if (this.columnHasVisible(strip.columns[i]!)) {
            found = i;
            break;
          }
        }
      }
      if (found < 0) {
        return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
      }
      target = found;
    }
    return this.focusColumnInternal(strip, target);
  }

  focusColumnEdge(strip: Strip, edge: "first" | "last"): MoveResult {
    return this.focusColumnAt(strip, edge === "first" ? 0 : strip.columns.length - 1);
  }

  /** Moves focus up/down inside the focused column, skipping minimized windows. */
  focusInColumn(strip: Strip, delta: number): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: null };
    const windows = current.column.windows;
    let target = current.windowIndex;
    const step = delta > 0 ? 1 : -1;
    for (let i = current.windowIndex + step; delta !== 0 && i >= 0 && i < windows.length; i += step) {
      if (!this.minimized.has(windows[i]!)) {
        target = i;
        break;
      }
    }
    if (target === current.windowIndex) {
      return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    }
    const focusId = windows[target]!;
    current.column.active = target;
    strip.focusedWindow = focusId;
    return { stripKey: strip.key, changed: true, focusId };
  }

  // ---------------------------------------------------------------- columns and windows

  /** Swaps the focused column with the nearest visible neighbour in that direction. */
  moveColumn(strip: Strip, delta: number): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    if (delta === 0) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const target = this.nextVisibleColumnIndex(strip, current.columnIndex, delta > 0 ? 1 : -1);
    if (target < 0) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const columns = strip.columns;
    [columns[current.columnIndex], columns[target]] = [columns[target]!, columns[current.columnIndex]!];
    return { stripKey: strip.key, changed: true, focusId: strip.focusedWindow };
  }

  /** Moves a column to an absolute index (0..columns.length-1), including hidden columns. */
  moveColumnTo(strip: Strip, columnId: string, targetIndex: number): MoveResult {
    const from = strip.columns.findIndex((column) => column.id === columnId);
    if (from < 0) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const to = clamp(Math.trunc(targetIndex), 0, strip.columns.length - 1);
    if (to === from) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const [column] = strip.columns.splice(from, 1);
    strip.columns.splice(to, 0, column!);
    return { stripKey: strip.key, changed: true, focusId: strip.focusedWindow };
  }

  /**
   * Moves a column to a position counted only among visible columns. `visibleIndex` is the
   * index the column should have after the move (0..visibleCount-1). Minimized-only columns
   * stay where they are and do not affect the visible ordering.
   */
  moveColumnToVisibleIndex(strip: Strip, columnId: string, visibleIndex: number): MoveResult {
    const column = strip.columns.find((candidate) => candidate.id === columnId);
    if (!column) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const visibleOthers = strip.columns.filter(
      (candidate) => candidate.id !== columnId && this.columnHasVisible(candidate),
    );
    const clamped = clamp(Math.trunc(visibleIndex), 0, visibleOthers.length);
    const anchor = clamped < visibleOthers.length ? visibleOthers[clamped]! : null;

    const from = strip.columns.indexOf(column);
    const visibleBefore = strip.columns
      .slice(0, from)
      .filter((candidate) => candidate.id !== columnId && this.columnHasVisible(candidate)).length;
    const visibleCount = visibleOthers.length + 1;
    const currentVisibleIndex = visibleBefore;
    if (clamped === currentVisibleIndex) {
      return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    }

    strip.columns.splice(from, 1);
    let insertAt: number;
    if (anchor !== null) {
      insertAt = strip.columns.indexOf(anchor);
    } else {
      // Append after the last visible column, keeping any trailing hidden-only columns after it.
      let lastVisible = -1;
      for (let i = 0; i < strip.columns.length; i++) {
        if (this.columnHasVisible(strip.columns[i]!)) lastVisible = i;
      }
      insertAt = lastVisible >= 0 ? lastVisible + 1 : strip.columns.length;
    }
    if (insertAt < 0) insertAt = strip.columns.length;
    strip.columns.splice(insertAt, 0, column);
    void visibleCount;
    return { stripKey: strip.key, changed: true, focusId: strip.focusedWindow };
  }

  /** Reorders the focused window inside its column, skipping minimized siblings. */
  moveWindowInColumn(strip: Strip, delta: number): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: null };
    if (delta === 0) return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    const windows = current.column.windows;
    const step = delta > 0 ? 1 : -1;
    let target = current.windowIndex;
    for (let i = current.windowIndex + step; i >= 0 && i < windows.length; i += step) {
      if (!this.minimized.has(windows[i]!)) {
        target = i;
        break;
      }
    }
    if (target === current.windowIndex) {
      return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    }
    [windows[current.windowIndex], windows[target]] = [windows[target]!, windows[current.windowIndex]!];
    current.column.active = target;
    return { stripKey: strip.key, changed: true, focusId: strip.focusedWindow };
  }

  /**
   * niri's consume-or-expel:
   * - A window in a stacked column (more than one visible window) is expelled into its own
   *   column on the chosen side.
   * - A window alone in its column is consumed into the adjacent visible column on that side.
   * `side` is -1 for left, +1 for right.
   */
  consumeOrExpel(strip: Strip, side: -1 | 1): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: null };
    const { column, columnIndex, windowIndex, windowId } = current;
    const visibleCount = column.windows.filter((id) => !this.minimized.has(id)).length;

    if (visibleCount > 1) {
      const [moved] = column.windows.splice(windowIndex, 1);
      column.active = clamp(column.active, 0, column.windows.length - 1);
      const newColumn: Column = {
        id: this.newColumnId(),
        windows: [moved!],
        active: 0,
        width: column.width,
      };
      const insertAt = columnIndex + (side < 0 ? 0 : 1);
      strip.columns.splice(insertAt, 0, newColumn);
      this.locations.set(windowId, { stripKey: strip.key, columnId: newColumn.id });
      strip.focusedWindow = windowId;
      return { stripKey: strip.key, changed: true, focusId: windowId };
    }

    const targetIndex = this.nextVisibleColumnIndex(strip, columnIndex, side);
    if (targetIndex < 0) {
      return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    }
    const target = strip.columns[targetIndex]!;
    const [movedWindow] = column.windows.splice(windowIndex, 1);
    column.active = clamp(column.active, 0, Math.max(0, column.windows.length - 1));
    if (column.windows.length === 0) {
      const at = strip.columns.indexOf(column);
      if (at >= 0) strip.columns.splice(at, 1);
    }
    target.windows.push(movedWindow!);
    target.active = target.windows.length - 1;
    this.locations.set(movedWindow!, { stripKey: strip.key, columnId: target.id });
    strip.focusedWindow = movedWindow!;
    return { stripKey: strip.key, changed: true, focusId: movedWindow! };
  }

  /** Expels the focused window from its column if another visible window shares it. */
  expelWindow(strip: Strip, side: -1 | 1): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: null };
    const visibleCount = current.column.windows.filter((id) => !this.minimized.has(id)).length;
    if (visibleCount <= 1) {
      return { stripKey: strip.key, changed: false, focusId: strip.focusedWindow };
    }
    return this.consumeOrExpel(strip, side);
  }

  // ---------------------------------------------------------------- width

  setColumnWidth(strip: Strip, width: number): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    return this.setColumnWidthById(strip, current.column.id, width);
  }

  setColumnWidthById(strip: Strip, columnId: string, width: number): MoveResult {
    const column = strip.columns.find((candidate) => candidate.id === columnId);
    if (!column) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    const next = clamp(width, 0.1, this.config.maxColumnWidth);
    const changed = Math.abs(next - column.width) > 0.0005;
    column.width = next;
    column.previousWidth = undefined;
    return { stripKey: strip.key, changed, focusId: this.focusedWindow(strip) };
  }

  /** Steps to the next/previous width preset, wrapping around. */
  cycleWidth(strip: Strip, step: 1 | -1): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    const presets = this.config.widthPresets;
    const width = current.column.width;
    let next: number;
    if (step > 0) {
      next = presets.find((preset) => preset > width + 0.005) ?? presets[0]!;
    } else {
      const reversed = presets.slice().reverse();
      next = reversed.find((preset) => preset < width - 0.005) ?? presets[presets.length - 1]!;
    }
    return this.setColumnWidthById(strip, current.column.id, next);
  }

  /** Toggles the focused column between its normal width and full work-area width. */
  toggleFullWidth(strip: Strip): MoveResult {
    const current = this.focusedLocation(strip);
    if (!current) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    return this.toggleFullWidthById(strip, current.column.id);
  }

  /** Toggles a specific column to/from full width, even if its window is not focused. */
  toggleFullWidthById(strip: Strip, columnId: string): MoveResult {
    const column = strip.columns.find((candidate) => candidate.id === columnId);
    if (!column) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    if (column.width >= 0.995) {
      return this.setColumnWidthById(strip, column.id, column.previousWidth ?? this.config.defaultWidth);
    }
    column.previousWidth = column.width;
    column.width = 1;
    return { stripKey: strip.key, changed: true, focusId: this.focusedWindow(strip) };
  }

  /** Sets every column on the strip back to the default width. */
  resetWidths(strip: Strip): MoveResult {
    let changed = false;
    for (const column of strip.columns) {
      if (Math.abs(column.width - this.config.defaultWidth) > 0.0005) changed = true;
      column.width = this.config.defaultWidth;
      column.previousWidth = undefined;
    }
    return { stripKey: strip.key, changed, focusId: this.focusedWindow(strip) };
  }

  /**
   * Sets a column's width from a pixel width measured on the usable work area.
   * Inverse of the layout formula: pixels = f * (usableWidth + gap) - gap.
   */
  setWidthFromPixels(strip: Strip, columnId: string, pixels: number, usableWidth: number, gap: number): MoveResult {
    const base = usableWidth + gap;
    if (base <= 0 || pixels <= 0) return { stripKey: strip.key, changed: false, focusId: this.focusedWindow(strip) };
    return this.setColumnWidthById(strip, columnId, (pixels + gap) / base);
  }

  // ---------------------------------------------------------------- floating

  /**
   * Toggles floating for a window.
   * - Tiled -> floating: leaves the strip and remembers where it was.
   * - Floating -> tiled: returns to the remembered spot if its strip still exists, otherwise
   *   opens to the right of the focused column on the fallback strip.
   * - Unknown -> tiled: adds it on the fallback strip (if one is given).
   */
  toggleFloat(windowId: WindowId, fallback?: { output: string; desktop: string }): ToggleFloatResult {
    const location = this.locate(windowId);
    if (location) {
      const memory: FloatMemory = {
        stripKey: location.strip.key,
        columnIndex: location.columnIndex,
        width: location.column.width,
      };
      const result = this.removeWindow(windowId)!;
      this.floating.set(windowId, memory);
      return { floating: true, ...result };
    }

    const memory = this.floating.get(windowId);
    if (memory) {
      const existing = this.strips.get(memory.stripKey);
      const targetKey = existing ? memory.stripKey : fallback ? stripKey(fallback.output, fallback.desktop) : null;
      if (targetKey === null) return null;
      const strip = existing ?? this.getOrCreateStrip(fallback!.output, fallback!.desktop);
      this.floating.delete(windowId);
      this.addWindow(windowId, strip.output, strip.desktop, {
        // Return to the old spot when the old strip still exists. On a different strip,
        // open to the right of its focused column like any other new window.
        index: existing ? clamp(memory.columnIndex, 0, strip.columns.length) : strip.columns.length,
        width: memory.width,
        focus: true,
      });
      return { floating: false, stripKey: strip.key, nextFocusId: windowId, wasFocused: false };
    }

    if (!fallback) return null;
    const strip = this.addWindow(windowId, fallback.output, fallback.desktop, { focus: true });
    return { floating: false, stripKey: strip.key, nextFocusId: windowId, wasFocused: false };
  }

  /** Forgets floating and minimized memory for a window that is closing or no longer exists. */
  forgetWindow(windowId: WindowId): void {
    this.floating.delete(windowId);
    this.locations.delete(windowId);
    this.minimized.delete(windowId);
  }

  /** All floating windows with remembered strips; used by tests and diagnostics. */
  floatingMemory(windowId: WindowId): FloatMemory | undefined {
    return this.floating.get(windowId);
  }

  private newColumnId(): string {
    this.columnCounter++;
    return `c${this.columnCounter}`;
  }
}
