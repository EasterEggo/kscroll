export type WindowId = string;
export type StripKey = string;

/** Logical-pixel rectangle, in KWin's global coordinate space. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Column {
  id: string;
  /** Tiled windows, top to bottom. A column always has at least one window. */
  windows: WindowId[];
  /** Index into `windows` of the window that was last focused in this column. */
  active: number;
  /** Column width as a fraction of the work-area width. May exceed 1. */
  width: number;
  /** Width remembered while the column is temporarily expanded to full width. */
  previousWidth?: number;
}

export interface Strip {
  key: StripKey;
  output: string;
  desktop: string;
  columns: Column[];
  /** The tiled window that has focus on this strip, or null if the strip is empty. */
  focusedWindow: WindowId | null;
}

export interface WindowLocation {
  strip: Strip;
  column: Column;
  columnIndex: number;
  windowIndex: number;
  windowId: WindowId;
}

export interface Placement {
  windowId: WindowId;
  columnId: string;
  columnIndex: number;
  windowIndex: number;
  rect: Rect;
}

export interface ColumnRect extends Rect {
  columnId: string;
  index: number;
  windowCount: number;
}

export interface LayoutResult {
  placements: Placement[];
  columns: ColumnRect[];
  focusedColumnIndex: number;
  workArea: Rect;
  usableWidth: number;
  usableHeight: number;
  stripWidth: number;
  /** Positive means the strip starts this many pixels to the left of the viewport. */
  offset: number;
  fits: boolean;
}

export interface FloatMemory {
  stripKey: StripKey;
  columnIndex: number;
  width: number;
}

export type RemoveResult = {
  stripKey: StripKey;
  wasFocused: boolean;
  nextFocusId: WindowId | null;
} | null;

export type ToggleFloatResult = {
  floating: boolean;
  stripKey: StripKey;
  nextFocusId: WindowId | null;
  wasFocused: boolean;
} | null;
