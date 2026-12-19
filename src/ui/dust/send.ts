// The graphite send, as motion over time. No drawing here: the renderer reads
// a frame and moves grains and ink to match, and the tests read it directly.
//
// Lengths are in screen widths. Times are seconds. The curves are physical
// rather than "eased":
//   - grains arrive like a critically damped spring (no wobble, no snap);
//   - the bead rises on a slightly underdamped spring, so it has weight;
//   - the neck stretches and thins to keep its volume, then pinches off like
//     a capillary thread, r ∝ (t_break − t)^(2/3), fastest at the very end;
//   - a failed send falls back under something like gravity and lands.
// Nothing here decides an outcome. begin/accept/fail are called only from the
// send signal's authoritative events.

export const BEAD_R = 0.06; // 12% of the screen's width, across

export type SendStage = 'rest' | 'building' | 'released' | 'receipt' | 'settling' | 'clearing';

export interface SendFrame {
  stage: SendStage;
  gather: number;  // 0–1, how far recruited grains have travelled to the bead
  lift: number;    // bead centre above the horizon (negative: still a mound)
  neck: number;    // 0–1 bridge thickness; 0 = broken
  snap: number;    // 0–1 after the break: bridge grains choose a side
  core: number;    // radius of the bead's solid dark centre
  ink: number;     // 0–1 growth of the black upper field
  drain: number;   // 0–1 receding of the black field back into the horizon
}

export type SendCue = 'break' | 'land';

const REST: SendFrame = { stage: 'rest', gather: 0, lift: -0.8 * BEAD_R, neck: 1, snap: 0, core: 0, ink: 0, drain: 0 };

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// Critically damped approach to 1 with time constant tau.
export function settle(t: number, tau: number): number {
  if (t <= 0) return 0;
  const x = t / tau;
  return 1 - Math.exp(-x) * (1 + x);
}

// Underdamped spring approach to 1: overshoots a little, then rests.
export function spring(t: number, omega: number, zeta: number): number {
  if (t <= 0) return 0;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * t));
}

// Capillary pinch-off: thickness of the thread `t` seconds before it breaks.
export function pinch(t: number, breakAt: number): number {
  if (t >= breakAt) return 0;
  if (t <= 0) return 1;
  return Math.pow(1 - t / breakAt, 2 / 3);
}

const MOUND_LIFT = -0.8 * BEAD_R;
const BEAD_LIFT = 1.9 * BEAD_R;
const BREAK_S = 0.07;          // neck snaps 70 ms after acceptance
const INK_FROM_S = 0.14;       // black field starts growing
const INK_DONE_S = 0.42;       // and is complete
const RISE_SPEED = 0.9;        // screen widths per second, lifting off
const FALL_G = 3.2;            // screen widths per second², a failed send
const DRAIN_S = 0.55;

export class SendMotion {
  private stage: SendStage = 'rest';
  private since = 0;
  private from: SendFrame = REST;
  private last: SendFrame = REST;
  private landed = false;
  private broke = false;
  private cues: SendCue[] = [];

  get active(): boolean {
    return this.stage !== 'rest';
  }

  // Still changing on screen (needs frames).
  get moving(): boolean {
    return this.stage !== 'rest' && this.stage !== 'receipt';
  }

  get current(): SendStage {
    return this.stage;
  }

  begin(now: number): void {
    if (this.stage === 'building') return;
    this.enter('building', now);
  }

  // Gmail accepted. From wherever the build-up got to: a fast answer skips
  // the rest of the build-up rather than playing it out first.
  accept(now: number): void {
    if (this.stage !== 'building') {
      // No build-up seen (e.g. first frame after resume): start from a mound.
      this.from = { ...REST, gather: 0.6, lift: 0, core: 0.5 * BEAD_R };
      this.stage = 'released';
      this.since = now;
      this.broke = false;
      return;
    }
    this.enter('released', now);
    this.broke = false;
  }

  // Not sent, or can't tell: the bead sinks back, still attached.
  fail(now: number): void {
    if (this.stage === 'rest' || this.stage === 'settling') return;
    this.enter('settling', now);
    this.landed = false;
  }

  // The receipt has been acknowledged: the black drains back into the
  // horizon it came from.
  clear(now: number): void {
    if (this.stage !== 'receipt' && this.stage !== 'released') return;
    this.enter('clearing', now);
  }

  reset(): void {
    this.stage = 'rest';
    this.from = REST;
    this.last = REST;
    this.cues = [];
  }

  // Cues raised since the last call ('break' dents the horizon, 'land' lets a
  // settled bead touch down). Each fires once per send.
  takeCues(): SendCue[] {
    const out = this.cues;
    this.cues = [];
    return out;
  }

  frame(now: number): SendFrame {
    const t = Math.max(0, now - this.since);
    const f = this.from;
    let next: SendFrame;
    switch (this.stage) {
      case 'rest':
        next = REST;
        break;
      case 'building': {
        const gather = f.gather + (1 - f.gather) * settle(t, 0.06);
        const rise = spring(t - 0.06, 13, 0.72);
        const lift = f.lift + (BEAD_LIFT - f.lift) * rise;
        next = { stage: 'building', gather, lift, neck: 1, snap: 0, core: BEAD_R * 0.78 * settle(t, 0.09), ink: 0, drain: 0 };
        break;
      }
      case 'released': {
        if (!this.broke && t >= BREAK_S) {
          this.broke = true;
          this.cues.push('break');
        }
        const lift = f.lift + RISE_SPEED * t - 0.5 * RISE_SPEED * t * t;
        const inkT = t - INK_FROM_S;
        const ink = inkT <= 0 ? 0 : t >= INK_DONE_S ? 1 : Math.min(1, settle(inkT, 0.05) / settle(INK_DONE_S - INK_FROM_S, 0.05));
        // Bead grains stay with the bead until the black has covered them,
        // then fall back to refill the horizon.
        const gather = t < 0.18 ? Math.max(f.gather, 0.85) : Math.max(f.gather, 0.85) * Math.exp(-(t - 0.18) / 0.12);
        next = {
          stage: 'released',
          gather,
          lift,
          neck: pinch(t, BREAK_S) * f.neck,
          snap: clamp01((t - BREAK_S) / 0.1),
          core: Math.max(f.core, BEAD_R * 0.6),
          ink,
          drain: 0,
        };
        if (t >= INK_DONE_S) this.stage = 'receipt';
        break;
      }
      case 'receipt':
        next = { ...this.last, stage: 'receipt', gather: 0, neck: 0, snap: 1, ink: 1 };
        break;
      case 'settling': {
        const lift = Math.max(MOUND_LIFT, f.lift - 0.5 * FALL_G * t * t);
        const down = lift <= MOUND_LIFT;
        const fallTime = Math.sqrt((2 * Math.max(0, f.lift - MOUND_LIFT)) / FALL_G);
        if (down && !this.landed) {
          this.landed = true;
          this.cues.push('land');
        }
        const after = Math.max(0, t - fallTime);
        const gather = f.gather * Math.exp(-after / 0.22);
        next = {
          stage: 'settling',
          gather,
          lift,
          neck: 1,
          snap: 0,
          core: f.core * clamp01(1 - after / 0.15) * clamp01((lift - MOUND_LIFT) / (BEAD_LIFT - MOUND_LIFT) + 0.3),
          ink: 0,
          drain: 0,
        };
        if (gather < 0.01 && after > 0.1) this.stage = 'rest';
        break;
      }
      case 'clearing': {
        const p = clamp01(t / DRAIN_S);
        next = { ...REST, stage: 'clearing', ink: 1, drain: p * p, snap: 1, neck: 0 };
        if (p >= 1) this.stage = 'rest';
        break;
      }
    }
    this.last = next;
    return next;
  }

  private enter(stage: SendStage, now: number) {
    this.from = this.stage === 'rest' ? REST : this.frame(now);
    this.stage = stage;
    this.since = now;
  }
}
