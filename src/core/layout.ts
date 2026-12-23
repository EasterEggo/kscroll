import { clamp, type Config } from "./config.ts";
import type {
  Column,
  ColumnRect,
  LayoutResult,
  Placement,
  Rect,
  Strip,
  WindowId,
} from "./types.ts";

/**
 * Pure layout calculation. No KWin objects, no side effects.
 *
 * Geometry contract:
 * - `workArea` is the area left after panel struts (KWin's MaximizeArea).
 * - `hidden` windows (minimized) take no space: a column whose windows are all hidden is
 *   skipped entirely, and a partially hidden stack lays out only its visible windows.
 * - A strip that fits is centred as a whole. A strip that overflows is scrolled so the
 *   focused column is centred when it fits the viewport, or aligned to the viewport start
 *   when the column itself is wider than the viewport. The scroll position is clamped to
 *   the strip, so there is never empty space beyond either end.
 * - Column widths are fractions of the usable width, gap-aware: two 0.5 columns plus
 *   their gap fill the work area exactly. Widths are rounded once, so gaps and totals
 *   stay exact.
 * - Windows stacked in a column split its height; the last one takes the rounding remainder.
 */
export function layoutStrip(
  strip: Strip,
  workArea: Rect,
  config: Config,
  hidden?: ReadonlySet<WindowId>,
): LayoutResult {
  const x = Math.round(workArea.x);
  const y = Math.round(workArea.y);
  const w = Math.max(0, Math.round(workArea.width));
  const h = Math.max(0, Math.round(workArea.height));
  const area: Rect = { x, y, width: w, height: h };

  const gap = config.innerGap;
  const usableWidth = Math.max(0, w - 2 * config.outerGap);
  const usableHeight = Math.max(0, h - 2 * config.outerGap);
  // A column's width fraction f maps to f * (usableWidth + gap) - gap pixels. This way n
  // columns of width 1/n, plus the n-1 gaps between them, fill the usable width exactly,
  // and f = 1 fills it with a single column.
  const widthBase = usableWidth + gap;
  const minWidth = Math.min(config.minColumnWidth, Math.max(1, usableWidth));
  const maxWidth = Math.max(minWidth, Math.round(config.maxColumnWidth * widthBase - gap));

  interface VisibleColumn {
    column: Column;
    windows: WindowId[];
    width: number;
  }
  const visibleColumns: VisibleColumn[] = [];
  for (const column of strip.columns) {
    const windows = hidden
      ? column.windows.filter((windowId) => !hidden.has(windowId))
      : column.windows.slice();
    if (windows.length === 0) continue;
    visibleColumns.push({
      column,
      windows,
      width: clamp(Math.round(column.width * widthBase - gap), minWidth, maxWidth),
    });
  }
  const widths = visibleColumns.map((entry) => entry.width);
  const stripWidth =
    widths.reduce((sum, width) => sum + width, 0) +
    gap * Math.max(0, visibleColumns.length - 1);

  const fits = stripWidth <= usableWidth;
  const foundFocused = findFocusedColumn(strip, hidden);
  const focusedColumnIndex =
    foundFocused >= 0 ? foundFocused : visibleColumns.length > 0 ? 0 : -1;
  let offset: number;
  if (fits) {
    offset = Math.round((stripWidth - usableWidth) / 2);
  } else if (focusedColumnIndex >= 0) {
    const focusedLeft = widths
      .slice(0, focusedColumnIndex)
      .reduce((sum, width) => sum + width, 0) + gap * focusedColumnIndex;
    const focusedWidth = widths[focusedColumnIndex]!;
    const target =
      focusedWidth >= usableWidth ? focusedLeft : focusedLeft + focusedWidth / 2 - usableWidth / 2;
    offset = Math.round(clamp(target, 0, stripWidth - usableWidth));
  } else {
    offset = 0;
  }

  const placements: Placement[] = [];
  const columns: ColumnRect[] = [];
  let columnLeft = 0;
  for (let ci = 0; ci < visibleColumns.length; ci++) {
    const { column, windows, width: columnWidth } = visibleColumns[ci]!;
    const columnX = x + config.outerGap + columnLeft - offset;
    const count = windows.length;
    columns.push({
      columnId: column.id,
      index: ci,
      x: columnX,
      y: y + config.outerGap,
      width: columnWidth,
      height: usableHeight,
      windowCount: count,
    });
    const totalGap = gap * Math.max(0, count - 1);
    const baseHeight = Math.max(1, Math.floor((usableHeight - totalGap) / count));
    const remainder = Math.max(0, usableHeight - totalGap - baseHeight * count);
    let windowTop = y + config.outerGap;
    for (let wi = 0; wi < count; wi++) {
      const windowHeight = baseHeight + (wi === count - 1 ? remainder : 0);
      placements.push({
        windowId: windows[wi]!,
        columnId: column.id,
        columnIndex: ci,
        windowIndex: wi,
        rect: { x: columnX, y: windowTop, width: columnWidth, height: windowHeight },
      });
      windowTop += windowHeight + gap;
    }
    columnLeft += columnWidth + gap;
  }

  return {
    placements,
    columns,
    focusedColumnIndex,
    workArea: area,
    usableWidth,
    usableHeight,
    stripWidth,
    offset,
    fits,
  };
}

/** Index among the visible columns of the strip, or -1 if the focused window is hidden. */
export function findFocusedColumn(strip: Strip, hidden?: ReadonlySet<WindowId>): number {
  if (strip.focusedWindow === null || hidden?.has(strip.focusedWindow)) return -1;
  let visibleIndex = 0;
  for (const column of strip.columns) {
    const hasVisible = hidden
      ? column.windows.some((windowId) => !hidden.has(windowId))
      : column.windows.length > 0;
    if (!hasVisible) continue;
    if (column.windows.includes(strip.focusedWindow)) return visibleIndex;
    visibleIndex++;
  }
  return -1;
}

/**
 * The index a dragged column should occupy, given the pointer's x position in the same
 * global coordinates as `columns`. The dragged column itself is ignored.
 */
export function dropColumnIndex(columns: ColumnRect[], draggedColumnId: string, pointerX: number): number {
  const others = columns.filter((column) => column.columnId !== draggedColumnId);
  let index = 0;
  for (const column of others) {
    if (pointerX > column.x + column.width / 2) index++;
    else break;
  }
  return clamp(index, 0, others.length);
}
