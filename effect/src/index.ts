// ScrollTile Motion — a small JavaScript KWin effect that animates geometry changes made
// by the ScrollTile script. It never changes window geometry itself; it only paints a
// window along a short eased path from its previous frame to the new one, so scrolling the
// strip glides instead of jumping. Interactive drags/resizes, fullscreen, and KWin's own
// maximize transitions are left alone.
//
// The retarget-from-current-position approach is inspired by Ribbon Glide (MIT) by
// George Dumitrescu.

declare const effect: any;
declare const effects: any;
declare const animate: (options: any) => number;
declare const cancel: (id: number) => void;
declare const animationTime: (ms: number) => number;
declare const Effect: any;
declare const QEasingCurve: any;
declare const print: (...args: unknown[]) => void;

interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Glide {
  id: number;
  from: RectLike;
  to: RectLike;
  start: number;
  duration: number;
}

function outCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rectOf(value: any): RectLike {
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

function sameRect(a: RectLike, b: RectLike): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

class ScrollTileMotion {
  private readonly managed = new Set<any>();
  private duration = 220;

  constructor() {
    effect.configChanged.connect(() => this.loadConfig());
    effects.windowAdded.connect((window: any) => this.manage(window));
    effects.windowClosed.connect((window: any) => this.managed.delete(window));
    effect.animationEnded.connect((window: any, animationId: number) => {
      const current: Glide | undefined = window.scrollTileGlide;
      if (current && current.id === animationId) delete window.scrollTileGlide;
    });
    for (const window of effects.stackingOrder) this.manage(window);
    this.loadConfig();
  }

  private loadConfig(): void {
    try {
      this.duration = animationTime(220);
    } catch {
      this.duration = 220;
    }
  }

  private manage(window: any): void {
    if (this.managed.has(window)) return;
    this.managed.add(window);
    try {
      window.windowFrameGeometryChanged.connect((w: any, old: any) => this.onGeometryChanged(w, old));
      window.windowMaximizedStateAboutToChange.connect((w: any) => {
        w.scrollTileSkip = true;
      });
    } catch (error) {
      print(`[scrolltile-motion] could not watch window: ${String(error)}`);
    }
  }

  private visualRect(window: any, fallback: RectLike): RectLike {
    const glide: Glide | undefined = window.scrollTileGlide;
    if (!glide) return fallback;
    const t = outCubic(Math.min((Date.now() - glide.start) / Math.max(1, glide.duration), 1));
    return {
      x: lerp(glide.from.x, glide.to.x, t),
      y: lerp(glide.from.y, glide.to.y, t),
      width: lerp(glide.from.width, glide.to.width, t),
      height: lerp(glide.from.height, glide.to.height, t),
    };
  }

  private isFullScreenSized(window: any, rect: RectLike): boolean {
    const screen = window.screen && window.screen.geometry;
    return !!screen && rect.width >= screen.width - 1 && rect.height >= screen.height - 1;
  }

  private onGeometryChanged(window: any, oldGeometry: any): void {
    if (window.scrollTileSkip) {
      delete window.scrollTileSkip;
      return;
    }
    try {
      if (!window.visible || !window.normalWindow || window.move || window.resize) return;
      if (window.deleted || window.minimized || window.fullScreen || window.popupWindow) return;

      const to = rectOf(window.geometry);
      const old = rectOf(oldGeometry);
      if (old.width <= 1 || old.height <= 1 || sameRect(old, to)) return;
      if (this.isFullScreenSized(window, old) || this.isFullScreenSized(window, to)) return;

      const from = this.visualRect(window, old);
      if (sameRect(from, to)) return;
      const previous: Glide | undefined = window.scrollTileGlide;
      if (previous) {
        try {
          cancel(previous.id);
        } catch {
          // The animation may already have ended.
        }
      }

      const duration = this.duration;
      const id = animate({
        window,
        duration,
        animations: [
          {
            type: Effect.Size,
            from: { value1: from.width, value2: from.height },
            to: { value1: to.width, value2: to.height },
            curve: QEasingCurve.OutCubic,
          },
          {
            // Size is animated around the centre, so the translation is centre-to-centre.
            type: Effect.Translation,
            from: {
              value1: from.x + from.width / 2 - (to.x + to.width / 2),
              value2: from.y + from.height / 2 - (to.y + to.height / 2),
            },
            to: { value1: 0, value2: 0 },
            curve: QEasingCurve.OutCubic,
          },
        ],
      });
      const glide: Glide = { id, from, to, start: Date.now(), duration };
      window.scrollTileGlide = glide;
    } catch (error) {
      print(`[scrolltile-motion] animation failed: ${String(error)}`);
    }
  }
}

new ScrollTileMotion();
