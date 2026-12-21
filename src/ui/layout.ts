// Where things go on the main screen, as plain arithmetic so it can be tested
// at every size without a device.

// The circle of dust: radius in screen widths (matches the renderer).
export const DUST_RADIUS = 0.86;
// The highest point of the dust by default, as a share of the height.
export const HORIZON = 0.54;
// The dust's textured rim needs this much clear paper (in screen widths)
// above the action before it gets in the way.
const RIM_FADE = 0.25;
const QUIET_ROOM = 0.12;

export interface Insets { top: number; bottom: number }

// No safe-area native module (it would block over-the-air updates), so these
// follow the iPhone shapes: Face ID phones have a sensor housing on top and
// a Home indicator below; Home-button phones have a 20 pt status bar.
export function insetsFor(width: number, height: number): Insets {
  const tall = Math.max(width, height) >= 812;
  return tall ? { top: 59, bottom: 34 } : { top: 20, bottom: 0 };
}

// Persistent bottom Home bar: ~15% of usable height (between safe-area insets),
// plus the bottom safe-area inset so the solid bar sits flush to the bottom edge
// while keeping its label and icon comfortably above the iPhone Home indicator.
export interface HomeBarMetrics {
  contentHeight: number;
  totalHeight: number;
  bottomInset: number;
}

export function homeBarMetrics(width: number, height: number): HomeBarMetrics {
  const insets = insetsFor(width, height);
  const usable = Math.max(320, height - insets.top - insets.bottom);
  const contentHeight = Math.round(Math.max(84, usable * 0.15));
  return {
    contentHeight,
    totalHeight: contentHeight + insets.bottom,
    bottomInset: insets.bottom,
  };
}

export type DustMode = 'full' | 'quiet' | 'none';

export interface HorizonPlan {
  horizon: number; // 0–1 down the screen
  y: number;       // in points
  mode: DustMode;
}

// Text first, dust second. The horizon starts at 54% and moves down as the
// upper text grows; when there is too little paper left above the action it
// becomes a still edge, then goes.
export function planHorizon(p: { width: number; height: number; textBottom: number; actionTop: number; gap: number }): HorizonPlan {
  const { width, height, textBottom, actionTop, gap } = p;
  const want = Math.max(HORIZON * height, textBottom + gap);
  const room = actionTop - want;
  if (room >= RIM_FADE * width) return { horizon: want / height, y: want, mode: 'full' };
  if (room >= QUIET_ROOM * width) return { horizon: want / height, y: want, mode: 'quiet' };
  return { horizon: Math.min(0.98, want / height), y: Math.min(height, want), mode: 'none' };
}

// The black receipt field is everything above the circle of dust. Drawn as a
// thick black ring round a clear disc that matches the dust exactly, so the
// edge between black and paper is the same curve as the horizon.
export function receiptRing(width: number, height: number, horizonY: number) {
  const r = DUST_RADIUS * width;
  const band = Math.max(width, height) * 1.5;
  const outer = r + band;
  return {
    left: width / 2 - outer,
    top: horizonY - band,
    size: outer * 2,
    radius: outer,
    border: band,
  };
}
