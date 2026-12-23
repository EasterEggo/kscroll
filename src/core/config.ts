export interface Config {
  /** Gap between two tiled windows, and between stacked windows in a column. */
  innerGap: number;
  /** Gap between the work-area edge and the strip. */
  outerGap: number;
  /** Width of a new column, as a fraction of the work-area width. */
  defaultWidth: number;
  minColumnWidth: number;
  /** Maximum column width, as a fraction of the work-area width. */
  maxColumnWidth: number;
  widthPresets: number[];
  focusOnNewWindow: boolean;
  excludedClasses: string[];
  debug: boolean;
}

export const DEFAULT_CONFIG: Config = {
  innerGap: 16,
  outerGap: 16,
  defaultWidth: 0.5,
  minColumnWidth: 240,
  maxColumnWidth: 1.5,
  widthPresets: [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1],
  focusOnNewWindow: true,
  excludedClasses: [],
  debug: false,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function numberOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
  }
  if (typeof value === "number") return value !== 0;
  return fallback;
}

/** Accepts either fractions ("0.25,0.5,1") or percentages ("25,50,100"). */
export function parsePresets(value: unknown, fallback: number[]): number[] {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(/[,;\s]+/);
  const parsed = parts
    .map((part) => numberOr(String(part).replace("%", "").trim(), NaN))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => (n > 1.5 ? n / 100 : n))
    .map((n) => clamp(n, 0.1, 3))
    .sort((a, b) => a - b);
  const unique = parsed.filter((n, i) => i === 0 || Math.abs(n - parsed[i - 1]) > 0.0001);
  return unique.length > 0 ? unique : fallback.slice();
}

export function parseExcluded(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(/[,;\n]+/);
  return parts
    .map((part) => String(part).trim().toLowerCase())
    .filter((part) => part.length > 0);
}

/** Raw values are what KWin's readConfig() returns for the Script-scrolltile group. */
export function parseConfig(raw: Record<string, unknown> = {}): Config {
  const innerGap = clamp(Math.round(numberOr(raw.innerGap, DEFAULT_CONFIG.innerGap)), 0, 200);
  const outerGap = clamp(Math.round(numberOr(raw.outerGap, DEFAULT_CONFIG.outerGap)), 0, 200);
  const defaultWidth = clamp(
    numberOr(raw.defaultWidthPercent, DEFAULT_CONFIG.defaultWidth * 100) / 100,
    0.1,
    1,
  );
  const minColumnWidth = clamp(Math.round(numberOr(raw.minColumnWidth, DEFAULT_CONFIG.minColumnWidth)), 80, 4000);
  const maxColumnWidth = clamp(numberOr(raw.maxColumnWidthPercent, DEFAULT_CONFIG.maxColumnWidth * 100) / 100, 0.5, 3);
  return {
    innerGap,
    outerGap,
    defaultWidth,
    minColumnWidth,
    maxColumnWidth,
    widthPresets: parsePresets(raw.widthPresets, DEFAULT_CONFIG.widthPresets),
    focusOnNewWindow: boolOr(raw.focusOnNewWindow, DEFAULT_CONFIG.focusOnNewWindow),
    excludedClasses: parseExcluded(raw.excludedClasses),
    debug: boolOr(raw.debug, DEFAULT_CONFIG.debug),
  };
}
