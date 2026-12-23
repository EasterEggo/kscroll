import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, parseConfig, parsePresets } from "../src/core/config.ts";
import { dropColumnIndex, layoutStrip } from "../src/core/layout.ts";
import { ScrollModel, stripKey } from "../src/core/model.ts";
import type { Strip } from "../src/core/types.ts";

const config = parseConfig();
const AREA = { x: 0, y: 0, width: 1920, height: 1036 };

function makeStrip(...columnWidths: number[][]): Strip {
  return {
    key: "out\u0000d1",
    output: "out",
    desktop: "d1",
    focusedWindow: null,
    columns: columnWidths.map((windows, i) => ({
      id: `c${i + 1}`,
      windows: windows.map((n) => `w${n}`),
      active: 0,
      width: 0.5,
    })),
  };
}

test("config defaults and parsing", () => {
  assert.equal(config.innerGap, 16);
  assert.equal(config.outerGap, 16);
  assert.equal(config.defaultWidth, 0.5);
  assert.deepEqual(parsePresets("25, 50, 100", [0.5]), [0.25, 0.5, 1]);
  assert.deepEqual(parsePresets("0.25,0.5,1", [0.5]), [0.25, 0.5, 1]);
  assert.deepEqual(parsePresets("bad", [0.3]), [0.3]);
  const parsed = parseConfig({
    innerGap: "20",
    defaultWidthPercent: "40",
    widthPresets: "30, 60",
    focusOnNewWindow: "false",
    excludedClasses: "KRunner, org.example.Game",
    debug: "true",
  });
  assert.equal(parsed.innerGap, 20);
  assert.equal(parsed.defaultWidth, 0.4);
  assert.deepEqual(parsed.widthPresets, [0.3, 0.6]);
  assert.equal(parsed.focusOnNewWindow, false);
  assert.deepEqual(parsed.excludedClasses, ["krunner", "org.example.game"]);
  assert.equal(parsed.debug, true);
});

test("a single column is centred in the work area", () => {
  const strip = makeStrip([1]);
  strip.focusedWindow = "w1";
  const result = layoutStrip(strip, AREA, config);
  assert.equal(result.fits, true);
  // usable = 1920 - 32 = 1888, width = 0.5 * (1888 + 16) - 16 = 936, centred.
  assert.deepEqual(result.placements[0]!.rect, { x: 492, y: 16, width: 936, height: 1004 });
});

test("two half-width columns fill the work area with the gap between them", () => {
  const strip = makeStrip([1], [2]);
  strip.focusedWindow = "w1";
  let result = layoutStrip(strip, AREA, config);
  assert.equal(result.fits, true);
  assert.equal(result.offset, 0);
  assert.deepEqual(result.placements.map((p) => p.rect.x), [16, 968]);
  assert.equal(result.placements[1]!.rect.x + result.placements[1]!.rect.width, 1920 - 16);

  strip.focusedWindow = "w2";
  result = layoutStrip(strip, AREA, config);
  assert.equal(result.fits, true);
  assert.deepEqual(result.placements.map((p) => p.rect.x), [16, 968]);
});

test("a third half-width column overflows and scrolling keeps the focused one centred", () => {
  const strip = makeStrip([1], [2], [3]);
  strip.focusedWindow = "w1";
  let result = layoutStrip(strip, AREA, config);
  assert.equal(result.fits, false);
  assert.equal(result.offset, 0);
  assert.deepEqual(result.placements.map((p) => p.rect.x), [16, 968, 1920]);

  strip.focusedWindow = "w2";
  result = layoutStrip(strip, AREA, config);
  assert.equal(result.focusedColumnIndex, 1);
  assert.equal(result.placements[1]!.rect.x, 492);
  assert.equal(result.offset, 476);

  strip.focusedWindow = "w3";
  result = layoutStrip(strip, AREA, config);
  assert.equal(result.placements[2]!.rect.x + result.placements[2]!.rect.width, 1920 - 16);
});

test("a column wider than the viewport aligns its left edge to the viewport", () => {
  const strip = makeStrip([1]);
  strip.focusedWindow = "w1";
  strip.columns[0]!.width = 1.5;
  const result = layoutStrip(strip, AREA, config);
  assert.equal(result.placements[0]!.rect.x, 16);
  // 1.5 * (1888 + 16) - 16 = 2840.
  assert.equal(result.placements[0]!.rect.width, 2840);
});

test("stacked windows share a column's height and the last one takes the remainder", () => {
  const strip = makeStrip([1, 2, 3]);
  strip.focusedWindow = "w2";
  const area = { x: 10, y: 20, width: 1010, height: 1000 };
  // usable height = 1000 - 32 = 968; gaps = 2 * 16 = 32; 936 / 3 = 312 exactly.
  let result = layoutStrip(strip, area, config);
  assert.deepEqual(result.placements.map((p) => p.rect.height), [312, 312, 312]);
  assert.deepEqual(result.placements.map((p) => p.rect.y), [36, 364, 692]);

  const oddArea = { x: 0, y: 0, width: 1000, height: 999 };
  // usable height = 967; minus 32 = 935; floor(935 / 3) = 311; remainder 2 goes to the last.
  result = layoutStrip(strip, oddArea, config);
  assert.deepEqual(result.placements.map((p) => p.rect.height), [311, 311, 313]);
  assert.equal(result.placements[2]!.rect.y + result.placements[2]!.rect.height, 999 - 16);
});

test("column widths, gaps and outer edges stay exact after rounding", () => {
  const strip = makeStrip([1], [2], [3], [4]);
  for (const [i, width] of [0.25, 1 / 3, 0.5, 2 / 3].entries()) strip.columns[i]!.width = width;
  strip.focusedWindow = "w1";
  const result = layoutStrip(strip, { x: 0, y: 0, width: 1366, height: 768 }, config);
  for (let i = 1; i < result.placements.length; i++) {
    const prev = result.placements[i - 1]!.rect;
    const cur = result.placements[i]!.rect;
    assert.equal(cur.x - (prev.x + prev.width), config.innerGap);
  }
  assert.equal(result.columns.reduce((sum, c) => sum + c.width, 0) + config.innerGap * 3, result.stripWidth);
});

test("dropColumnIndex ignores the dragged column and picks the gap nearest the pointer", () => {
  const strip = makeStrip([1], [2], [3]);
  strip.focusedWindow = "w2";
  const result = layoutStrip(strip, AREA, config);
  const cols = result.columns;
  const dragged = cols[1]!.columnId;
  assert.equal(dropColumnIndex(cols, dragged, -1000), 0);
  // The dragged middle column is ignored: x=100 lies between the first and last columns.
  assert.equal(dropColumnIndex(cols, dragged, 100), 1);
  assert.equal(dropColumnIndex(cols, dragged, 1500), 1);
  assert.equal(dropColumnIndex(cols, dragged, 5000), 2);
});

// ---------------------------------------------------------------- model

test("new windows open to the right of focus and take focus", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["b"]]);
  assert.equal(strip.focusedWindow, "b");

  model.setFocus("a");
  model.addWindow("c", "out", "d1");
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["c"], ["b"]]);
  assert.equal(strip.focusedWindow, "c");
});

test("new windows can open without taking focus", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1", { focus: false });
  const strip = model.getStrip(stripKey("out", "d1"))!;
  assert.equal(strip.focusedWindow, "a");
});

test("closing the focused window picks the right neighbour, then the left", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.addWindow("c", "out", "d1");
  model.setFocus("b");
  let result = model.removeWindow("b")!;
  assert.equal(result.wasFocused, true);
  assert.equal(result.nextFocusId, "c");
  assert.equal(model.getStrip(stripKey("out", "d1"))!.focusedWindow, "c");

  result = model.removeWindow("c")!;
  assert.equal(result.nextFocusId, "a");
  result = model.removeWindow("a")!;
  assert.equal(result.nextFocusId, null);
  assert.equal(model.getStrips().length, 1); // strip object remains, but is empty
});

test("closing a stacked window keeps focus in the column", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  // Consume b into a's column (b is focused and alone, so it moves left).
  model.consumeOrExpel(model.getStrip(stripKey("out", "d1"))!, -1);
  const strip = model.getStrip(stripKey("out", "d1"))!;
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a", "b"]]);
  assert.equal(strip.focusedWindow, "b");
  const result = model.removeWindow("b")!;
  assert.equal(result.nextFocusId, "a");
  assert.equal(strip.focusedWindow, "a");
});

test("focusing moves between columns and within a stacked column", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.consumeOrExpel(model.getStrip(stripKey("out", "d1"))!, -1); // [a,b]
  model.addWindow("c", "out", "d1"); // [a,b] [c]
  const strip = model.getStrip(stripKey("out", "d1"))!;
  assert.equal(strip.focusedWindow, "c");

  model.focusColumn(strip, -1);
  assert.equal(strip.focusedWindow, "b");
  model.focusInColumn(strip, -1);
  assert.equal(strip.focusedWindow, "a");
  assert.equal(model.focusInColumn(strip, -1).changed, false);
  model.focusColumn(strip, 1);
  assert.equal(strip.focusedWindow, "c");
  model.focusColumnEdge(strip, "first");
  assert.equal(strip.focusedWindow, "a");
  model.focusColumnEdge(strip, "last");
  assert.equal(strip.focusedWindow, "c");
});

test("consume-or-expel merges a lone window and splits a stacked one", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.addWindow("c", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  // c alone, consume left -> joins b.
  let result = model.consumeOrExpel(strip, -1);
  assert.equal(result.changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["b", "c"]]);
  assert.equal(strip.focusedWindow, "c");

  // c is stacked, consume-or-expel left -> expelled to its own column left of [b,c].
  result = model.consumeOrExpel(strip, -1);
  assert.equal(result.changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["c"], ["b"]]);
  assert.equal(strip.focusedWindow, "c");

  // c is now alone and has a left neighbour: consuming left joins [a].
  result = model.consumeOrExpel(strip, -1);
  assert.equal(result.changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a", "c"], ["b"]]);

  // c is stacked again: expelling left puts it in its own column at the left edge.
  result = model.consumeOrExpel(strip, -1);
  assert.equal(result.changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["c"], ["a"], ["b"]]);

  // At the left edge with a lone window, consuming left does nothing.
  result = model.consumeOrExpel(strip, -1);
  assert.equal(result.changed, false);

  // Expelling a lone window is a no-op.
  assert.equal(model.expelWindow(strip, 1).changed, false);
});

test("consuming into the right neighbour targets the correct column", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.addWindow("c", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("b");
  const result = model.consumeOrExpel(strip, 1);
  assert.equal(result.changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["c", "b"]]);
  assert.equal(strip.focusedWindow, "b");
});

test("moving columns and reordering windows in a column", () => {
  const model = new ScrollModel(config);
  for (const id of ["a", "b", "c"]) model.addWindow(id, "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("a");
  assert.equal(model.moveColumn(strip, 1).changed, true);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["b"], ["a"], ["c"]]);
  assert.equal(model.moveColumn(strip, -1).changed, true);
  assert.equal(model.moveColumn(strip, -1).changed, false);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a"], ["b"], ["c"]]);

  model.setFocus("b");
  model.consumeOrExpel(strip, -1); // [a,b] [c]
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a", "b"], ["c"]]);
  assert.equal(strip.focusedWindow, "b");
  model.moveWindowInColumn(strip, -1);
  assert.deepEqual(strip.columns.map((c) => c.windows), [["b", "a"], ["c"]]);
  assert.equal(strip.focusedWindow, "b");
  assert.equal(model.moveWindowInColumn(strip, -1).changed, false);
});

test("moving a column by absolute index", () => {
  const model = new ScrollModel(config);
  for (const id of ["a", "b", "c", "d"]) model.addWindow(id, "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  const id = strip.columns[0]!.id;
  model.moveColumnTo(strip, id, 3);
  assert.deepEqual(strip.columns.map((c) => c.windows[0]), ["b", "c", "d", "a"]);
  model.moveColumnTo(strip, id, 0);
  assert.deepEqual(strip.columns.map((c) => c.windows[0]), ["a", "b", "c", "d"]);
});

test("width presets cycle, wrap, and full width toggles back", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  assert.equal(strip.columns[0]!.width, 0.5);
  model.cycleWidth(strip, 1);
  assert.ok(Math.abs(strip.columns[0]!.width - 2 / 3) < 1e-9);
  model.cycleWidth(strip, 1);
  assert.equal(strip.columns[0]!.width, 0.75);
  model.cycleWidth(strip, 1);
  assert.equal(strip.columns[0]!.width, 1);
  model.cycleWidth(strip, 1);
  assert.equal(strip.columns[0]!.width, 0.25);
  model.cycleWidth(strip, -1);
  assert.equal(strip.columns[0]!.width, 1);

  strip.columns[0]!.width = 0.5;
  model.toggleFullWidth(strip);
  assert.equal(strip.columns[0]!.width, 1);
  model.toggleFullWidth(strip);
  assert.equal(strip.columns[0]!.width, 0.5);

  model.setWidthFromPixels(strip, strip.columns[0]!.id, 768, 1888, 16);
  assert.ok(Math.abs(strip.columns[0]!.width - (768 + 16) / (1888 + 16)) < 1e-9);
  model.resetWidths(strip);
  assert.equal(strip.columns[0]!.width, 0.5);
});

test("widths are clamped to configured limits", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setColumnWidth(strip, 100);
  assert.equal(strip.columns[0]!.width, config.maxColumnWidth);
  model.setColumnWidth(strip, -5);
  assert.equal(strip.columns[0]!.width, 0.1);
});

test("floating remembers the column and returns to it", () => {
  const model = new ScrollModel(config);
  for (const id of ["a", "b", "c"]) model.addWindow(id, "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("b");
  model.setColumnWidth(strip, 0.75);
  model.addWindow("d", "out", "d1"); // right of b, focus d
  model.setFocus("b");

  const out = model.toggleFloat("b")!;
  assert.equal(out.floating, true);
  assert.equal(out.wasFocused, true);
  assert.equal(out.nextFocusId, "d");
  assert.deepEqual(strip.columns.map((c) => c.windows[0]), ["a", "d", "c"]);
  assert.equal(model.locate("b"), null);
  assert.equal(model.isFloating("b"), true);

  const back = model.toggleFloat("b")!;
  assert.equal(back.floating, false);
  assert.deepEqual(strip.columns.map((c) => c.windows[0]), ["a", "b", "d", "c"]);
  assert.equal(strip.focusedWindow, "b");
  assert.equal(strip.columns[1]!.width, 0.75);
});

test("a floating window whose strip is gone falls back to the current strip", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.toggleFloat("a");
  model.pruneEmptyStrips();
  model.getOrCreateStrip("out", "d2");
  model.addWindow("b", "out", "d2");
  const result = model.toggleFloat("a", { output: "out", desktop: "d2" })!;
  assert.equal(result.floating, false);
  assert.equal(result.stripKey, stripKey("out", "d2"));
  assert.deepEqual(model.getStrip(result.stripKey)!.columns.map((c) => c.windows[0]), ["b", "a"]);
});

test("a window dragged to another desktop is appended to that desktop's strip", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.addWindow("x", "out", "d2");
  model.relocateWindow("a", "out", "d2");
  assert.deepEqual(model.getStrip(stripKey("out", "d1"))!.columns.map((c) => c.windows[0]), ["b"]);
  assert.deepEqual(model.getStrip(stripKey("out", "d2"))!.columns.map((c) => c.windows[0]), ["x", "a"]);
  assert.equal(model.locate("a")!.strip.desktop, "d2");
});

test("moving a window to another output keeps separate strips", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out1", "d1");
  model.relocateWindow("a", "out2", "d1");
  assert.equal(model.getStrip(stripKey("out1", "d1"))!.columns.length, 0);
  assert.equal(model.getStrip(stripKey("out2", "d1"))!.focusedWindow, "a");
});

test("ensureFocus repairs a missing focus pointer", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  strip.focusedWindow = "ghost";
  assert.equal(model.ensureFocus(strip), "a");
  assert.equal(strip.focusedWindow, "a");
});

test("custom defaults are used for new columns", () => {
  const model = new ScrollModel({ ...DEFAULT_CONFIG, defaultWidth: 0.4 });
  model.addWindow("a", "out", "d1");
  assert.equal(model.getStrip(stripKey("out", "d1"))!.columns[0]!.width, 0.4);
});

// ---------------------------------------------------------------- minimize

test("minimizing the focused window hides its column and moves focus", () => {
  const model = new ScrollModel(config);
  for (const id of ["a", "b", "c"]) model.addWindow(id, "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("b");

  const result = model.setMinimized("b", true)!;
  assert.equal(result.changed, true);
  assert.equal(result.focusId, "c");
  assert.equal(strip.focusedWindow, "c");
  assert.equal(model.isMinimized("b"), true);
  assert.equal(model.locate("b")!.column.windows[0], "b"); // still in its column

  const layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["a", "c"]);
  assert.equal(layout.columns.length, 2);
  // Two remaining half-width columns fill the work area again.
  assert.deepEqual(layout.placements.map((p) => p.rect.x), [16, 968]);

  // Focus navigation never lands on a minimized window.
  model.setFocus("a");
  model.focusColumn(strip, 1);
  assert.equal(strip.focusedWindow, "c");

  // Restoring brings the column back in place without stealing focus.
  const restored = model.setMinimized("b", false)!;
  assert.equal(restored.changed, true);
  assert.equal(model.isMinimized("b"), false);
  assert.equal(strip.focusedWindow, "c");
  const full = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(full.placements.map((p) => p.windowId), ["a", "b", "c"]);
  assert.equal(full.columns.length, 3);
});

test("minimizing a window in a stack lets the rest fill the column", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.consumeOrExpel(strip, -1); // [a, b]
  model.setFocus("a");
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a", "b"]]);

  const result = model.setMinimized("b", true)!;
  assert.equal(result.focusId, "a");
  assert.equal(strip.focusedWindow, "a");
  let layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["a"]);
  assert.equal(layout.placements[0]!.rect.height, AREA.height - 2 * config.outerGap);

  model.setMinimized("b", false);
  layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["a", "b"]);
  assert.deepEqual(layout.placements.map((p) => p.rect.height), [494, 494]);
});

test("minimizing stacked windows in order passes focus down the column then out", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.addWindow("c", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("b");
  model.consumeOrExpel(strip, -1); // [a, b] [c]
  assert.deepEqual(strip.columns.map((c) => c.windows), [["a", "b"], ["c"]]);
  assert.equal(strip.focusedWindow, "b");

  // b is hidden: focus goes to a, the remaining visible window in its column.
  let result = model.setMinimized("b", true)!;
  assert.equal(result.focusId, "a");
  assert.equal(strip.focusedWindow, "a");
  let layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["a", "c"]);

  // Minimizing the column's last visible window moves focus to the right column.
  result = model.setMinimized("a", true)!;
  assert.equal(result.focusId, "c");
  assert.equal(strip.focusedWindow, "c");
  layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["c"]);
  assert.equal(layout.placements[0]!.rect.width, 936); // a half-width column, centred
  assert.equal(layout.placements[0]!.rect.x, 492);
  assert.equal(layout.columns.length, 1);

  // Both windows in the first column are hidden, but the column itself stays in the model.
  assert.equal(strip.columns.length, 2);
  assert.deepEqual(strip.columns[0]!.windows, ["a", "b"]);

  // Restoring one of them brings the whole column back in its original place.
  model.setMinimized("b", false);
  layout = layoutStrip(strip, AREA, config, model.minimizedSet());
  assert.deepEqual(layout.placements.map((p) => p.windowId), ["b", "c"]);
  assert.deepEqual(layout.placements.map((p) => p.rect.x), [16, 968]);
  assert.equal(layout.placements[0]!.rect.height, AREA.height - 2 * config.outerGap);
});

test("minimizing does not disturb focus when another window is focused", () => {
  const model = new ScrollModel(config);
  for (const id of ["a", "b", "c"]) model.addWindow(id, "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  model.setFocus("c");
  const result = model.setMinimized("a", true)!;
  assert.equal(result.changed, true);
  assert.equal(result.focusId, "c");
  assert.equal(strip.focusedWindow, "c");
  // Restoring an unfocused window also keeps focus where it was.
  model.setMinimized("a", false);
  assert.equal(strip.focusedWindow, "c");
  // Repeating the same state is a no-op.
  assert.equal(model.setMinimized("a", false)!.changed, false);
});

test("a minimized window moved to another strip stays minimized there", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  model.setMinimized("a", true);
  model.relocateWindow("a", "out", "d2");
  assert.equal(model.isMinimized("a"), true);
  const target = model.getStrip(stripKey("out", "d2"))!;
  assert.deepEqual(target.columns.map((c) => c.windows[0]), ["a"]);
  const layout = layoutStrip(target, AREA, config, model.minimizedSet());
  assert.equal(layout.placements.length, 0);
});

test("toggling full width by column id targets an unfocused column and restores its old width", () => {
  const model = new ScrollModel(config);
  model.addWindow("a", "out", "d1");
  model.addWindow("b", "out", "d1");
  const strip = model.getStrip(stripKey("out", "d1"))!;
  const aId = strip.columns[0]!.id;
  model.setFocus("b");
  model.setColumnWidthById(strip, aId, 0.75);
  const result = model.toggleFullWidthById(strip, aId);
  assert.equal(result.changed, true);
  assert.equal(strip.columns[0]!.width, 1);
  assert.equal(strip.columns[1]!.width, 0.5);
  assert.equal(strip.focusedWindow, "b");
  // Toggling again (as a second maximize request does) returns to the old width.
  model.toggleFullWidthById(strip, aId);
  assert.equal(strip.columns[0]!.width, 0.75);
  // A third toggle expands again and remembers the restored width.
  model.toggleFullWidthById(strip, aId);
  assert.equal(strip.columns[0]!.width, 1);
  model.toggleFullWidthById(strip, aId);
  assert.equal(strip.columns[0]!.width, 0.75);
});
