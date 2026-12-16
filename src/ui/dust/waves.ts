// The physics behind the dust circle: two strings stretched along its rim,
// plucked by voices and taps. Light grains ride the quick string and heavy
// grains the slow one, so a ripple leaves the big grains trailing behind.

const STEP = 1 / 120;
const LIMIT = 1.5;

interface StringTuning {
  tension: number; // how fast ripples travel
  pull: number;    // how strongly the rim returns to rest
  drag: number;    // how quickly the motion dies down
}
const LIGHT: StringTuning = { tension: 460, pull: 42, drag: 5.5 };
const HEAVY: StringTuning = { tension: 200, pull: 16, drag: 4 };

export class Waves {
  readonly light: Float32Array;
  readonly heavy: Float32Array;
  private lightV: Float32Array;
  private heavyV: Float32Array;
  private force: Float32Array;
  private left = 0;

  constructor(readonly size: number) {
    this.light = new Float32Array(size);
    this.heavy = new Float32Array(size);
    this.lightV = new Float32Array(size);
    this.heavyV = new Float32Array(size);
    this.force = new Float32Array(size);
  }

  // A sudden knock at `at` (0 = left edge, 1 = right edge): a tap or a word.
  push(at: number, strength: number, width = 0.07) {
    this.spread(at, width, (i, w) => {
      this.lightV[i] += strength * 5 * w;
      this.heavyV[i] += strength * 3 * w;
    });
  }

  // A steady lift for the coming frame, such as a voice that's still talking.
  lift(at: number, strength: number, width = 0.07) {
    this.spread(at, width, (i, w) => { this.force[i] += strength * 30 * w; });
  }

  step(dt: number) {
    // After a pause (app in the background) carry on rather than catch up.
    this.left += Math.min(dt, 0.1);
    while (this.left >= STEP) {
      this.left -= STEP;
      this.advance(this.light, this.lightV, LIGHT, 1);
      this.advance(this.heavy, this.heavyV, HEAVY, 0.5);
    }
    this.force.fill(0);
  }

  private spread(at: number, width: number, apply: (i: number, weight: number) => void) {
    for (let i = 0; i < this.size; i++) {
      const d = (i / (this.size - 1) - at) / width;
      apply(i, Math.exp(-d * d));
    }
  }

  private advance(h: Float32Array, v: Float32Array, { tension, pull, drag }: StringTuning, share: number) {
    const last = this.size - 1;
    for (let i = 0; i <= last; i++) {
      const bend = h[Math.max(0, i - 1)] + h[Math.min(last, i + 1)] - 2 * h[i];
      v[i] += (bend * tension * 0.25 - h[i] * pull - v[i] * drag + this.force[i] * share) * STEP;
    }
    for (let i = 0; i <= last; i++) {
      const next = h[i] + v[i] * STEP;
      h[i] = Math.max(-LIMIT, Math.min(LIMIT, next));
      if (Math.abs(next) > LIMIT) v[i] = 0;
    }
  }
}
