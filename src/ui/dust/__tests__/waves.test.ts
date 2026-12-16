import { Waves } from '../waves';

const run = (w: Waves, seconds: number, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) w.step(dt);
};
const peak = (xs: ArrayLike<number>) => Math.max(...Array.from(xs, Math.abs));

describe('dust waves', () => {
  it('spread out from where they start', () => {
    const w = new Waves(48);
    w.push(0.5, 1);
    run(w, 0.05);
    const far = Math.abs(w.light[8]);
    run(w, 0.3);
    expect(Math.abs(w.light[8])).toBeGreaterThan(far);
  });

  it('swing back past rest instead of oozing to a stop', () => {
    const w = new Waves(48);
    w.push(0.5, 1);
    let lowest = 0;
    for (let t = 0; t < 2; t += 1 / 60) { w.step(1 / 60); lowest = Math.min(lowest, w.light[24]); }
    expect(lowest).toBeLessThan(-0.02);
  });

  it('come to rest', () => {
    const w = new Waves(48);
    w.push(0.3, 1);
    run(w, 8);
    expect(peak(w.light)).toBeLessThan(0.01);
    expect(peak(w.heavy)).toBeLessThan(0.01);
  });

  it('stay on screen through loud, constant talking', () => {
    const w = new Waves(48);
    for (let t = 0; t < 20; t += 1 / 60) {
      w.lift(0.35, 1);
      w.push(0.7, 1);
      w.step(1 / 60);
      expect(peak(w.light)).toBeLessThan(1.6);
    }
  });

  it('survive a long pause between frames', () => {
    const w = new Waves(48);
    w.push(0.5, 1);
    w.step(30);
    expect(Array.from(w.light).every(Number.isFinite)).toBe(true);
    expect(peak(w.light)).toBeLessThan(1.6);
  });
});
