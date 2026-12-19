import { BEAD_R, pinch, SendMotion, settle, spring } from '../send';

const STEP = 1 / 120;
const run = (m: SendMotion, from: number, to: number, dt = STEP) => {
  const frames = [];
  const cues: string[] = [];
  for (let t = from; t <= to + 1e-9; t += dt) {
    frames.push({ t, ...m.frame(t) });
    cues.push(...m.takeCues());
  }
  return { frames, cues };
};

describe('send motion curves', () => {
  it('grains arrive without overshoot; the bead rises with a little', () => {
    let last = 0;
    for (let t = 0; t < 1; t += 0.01) {
      const v = settle(t, 0.06);
      expect(v).toBeGreaterThanOrEqual(last - 1e-12);
      expect(v).toBeLessThanOrEqual(1);
      last = v;
    }
    const peak = Math.max(...Array.from({ length: 100 }, (_, i) => spring(i / 100, 13, 0.72)));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.06);
  });

  it('the neck pinches fastest at the very end, like a capillary thread', () => {
    const early = pinch(0.01, 0.07) - pinch(0.02, 0.07);
    const late = pinch(0.06, 0.07) - pinch(0.07, 0.07);
    expect(late).toBeGreaterThan(early * 2);
    expect(pinch(0.07, 0.07)).toBe(0);
  });
});

describe('send motion', () => {
  it('builds a mound, then a connected bead about 12% of the width across', () => {
    const m = new SendMotion();
    m.begin(0);
    const at180 = m.frame(0.18);
    expect(at180.neck).toBe(1);
    expect(at180.ink).toBe(0);
    expect(at180.lift).toBeLessThan(BEAD_R * 1.6);
    const at450 = m.frame(0.45);
    expect(at450.lift).toBeGreaterThan(BEAD_R * 1.4);
    expect(at450.neck).toBe(1); // still attached while pending
    expect(at450.gather).toBeGreaterThan(0.9);
    expect(BEAD_R * 2).toBeCloseTo(0.12);
  });

  it('holds the connected bead for a slow answer', () => {
    const m = new SendMotion();
    m.begin(0);
    const a = m.frame(1.5);
    const b = m.frame(5);
    expect(b.neck).toBe(1);
    expect(b.ink).toBe(0);
    expect(Math.abs(b.lift - a.lift)).toBeLessThan(BEAD_R * 0.05);
    expect(m.moving).toBe(true); // still drawn, but not drifting
  });

  it('on acceptance: the bridge breaks once, the field is black by 420 ms', () => {
    const m = new SendMotion();
    m.begin(0);
    m.frame(0.5);
    m.accept(0.5);
    const { frames, cues } = run(m, 0.5, 1.2);
    expect(cues.filter((c) => c === 'break')).toHaveLength(1);
    const broken = frames.find((f) => f.neck === 0)!;
    expect(broken.t - 0.5).toBeLessThanOrEqual(0.07 + STEP);
    const inkStart = frames.find((f) => f.ink > 0)!;
    expect(inkStart.t - 0.5).toBeGreaterThanOrEqual(0.139);
    const full = frames.find((f) => f.ink >= 1)!;
    expect(full.t - 0.5).toBeLessThanOrEqual(0.42 + STEP);
    expect(m.current).toBe('receipt');
    expect(m.moving).toBe(false); // a still receipt costs no frames
    // The bead lifts away from the surface.
    expect(frames[frames.length - 1].lift).toBeGreaterThan(frames[0].lift);
  });

  it('a fast acceptance skips the rest of the build-up', () => {
    const m = new SendMotion();
    m.begin(0);
    m.frame(0.05);
    m.accept(0.05);
    const { frames } = run(m, 0.05, 0.6);
    // Black within 420 ms of the acceptance, not of the request.
    expect(frames.find((f) => f.ink >= 1)!.t - 0.05).toBeLessThanOrEqual(0.42 + STEP);
  });

  it('acceptance with no build-up drawn still releases', () => {
    const m = new SendMotion();
    m.accept(0);
    const { cues, frames } = run(m, 0, 0.6);
    expect(cues).toContain('break');
    expect(frames[frames.length - 1].ink).toBe(1);
  });

  it('failure: the attached bead settles back, lands once, never inks', () => {
    const m = new SendMotion();
    m.begin(0);
    m.frame(0.6);
    m.fail(0.6);
    const { frames, cues } = run(m, 0.6, 2.5);
    expect(cues.filter((c) => c === 'land')).toHaveLength(1);
    expect(cues).not.toContain('break');
    expect(frames.every((f) => f.ink === 0)).toBe(true);
    expect(frames.every((f) => f.stage === 'rest' || f.neck === 1)).toBe(true);
    // It falls: each step down is longer than the one before, at first.
    const lifts = frames.slice(0, 20).map((f) => f.lift);
    const d1 = lifts[1] - lifts[2];
    const d2 = lifts[10] - lifts[11];
    expect(d2).toBeGreaterThan(d1);
    expect(m.current).toBe('rest');
  });

  it('clearing drains the black back into the horizon, slowly at first', () => {
    const m = new SendMotion();
    m.accept(0);
    run(m, 0, 0.6);
    m.clear(1);
    const a = m.frame(1.05).drain;
    const b = m.frame(1.5).drain;
    expect(a).toBeLessThan(0.02);
    expect(b).toBeGreaterThan(0.5);
    m.frame(1.6);
    expect(m.current).toBe('rest');
  });

  it('reset stops everything at once', () => {
    const m = new SendMotion();
    m.begin(0);
    m.reset();
    expect(m.active).toBe(false);
    expect(m.frame(1).gather).toBe(0);
  });
});
