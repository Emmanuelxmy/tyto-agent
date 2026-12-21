import { sendStep } from '../dust/sendStep';
import { HORIZON, homeBarMetrics, insetsFor, planHorizon, receiptRing, DUST_RADIUS } from '../layout';
import { colors, contrast } from '../theme';

describe('contrast: every word-carrying colour on its real surface', () => {
  it.each([
    ['ink on paper', colors.ink, colors.paper],
    ['secondary on paper', colors.inkSoft, colors.paper],
    ['paper on the receipt', colors.paper, colors.ink],
    ['secondary on the receipt', colors.paperSoft, colors.ink],
    ['legacy dim on paper', colors.dim, colors.paper],
  ])('%s is at least 7:1', (_name, fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(7);
  });
});

describe('horizon', () => {
  const compact = { width: 375, height: 667 };
  const standard = { width: 390, height: 844 };

  it('sits at 54% with a short heading', () => {
    const p = planHorizon({ ...standard, textBottom: 200, actionTop: 720, gap: 20 });
    expect(p.horizon).toBeCloseTo(HORIZON);
    expect(p.mode).toBe('full');
  });

  it('moves down as the words grow, keeping 20 pt clear', () => {
    const p = planHorizon({ ...standard, textBottom: 480, actionTop: 720, gap: 20 });
    expect(p.y).toBe(500);
    expect(p.mode).toBe('full');
  });

  it('becomes a still edge, then goes, rather than crowd the action', () => {
    expect(planHorizon({ ...standard, textBottom: 630, actionTop: 720, gap: 20 }).mode).toBe('quiet');
    expect(planHorizon({ ...standard, textBottom: 700, actionTop: 720, gap: 20 }).mode).toBe('none');
    expect(planHorizon({ ...compact, textBottom: 560, actionTop: 590, gap: 20 }).mode).toBe('none');
  });

  it('insets follow the phone shape', () => {
    expect(insetsFor(390, 844)).toEqual({ top: 59, bottom: 34 });
    expect(insetsFor(375, 667)).toEqual({ top: 20, bottom: 0 });
  });

  it('home bar occupies ~15% of usable height plus safe area across iPhone sizes', () => {
    const faceId = homeBarMetrics(390, 844);
    expect(faceId.bottomInset).toBe(34);
    expect(faceId.contentHeight).toBe(Math.round((844 - 59 - 34) * 0.15));
    expect(faceId.totalHeight).toBe(faceId.contentHeight + 34);

    const compactHome = homeBarMetrics(375, 667);
    expect(compactHome.bottomInset).toBe(0);
    expect(compactHome.contentHeight).toBe(Math.round((667 - 20) * 0.15));
    expect(compactHome.totalHeight).toBe(compactHome.contentHeight);

    // At large Dynamic Type sizes above the Home bar, horizon degrades cleanly.
    const aboveBar = 844 - faceId.totalHeight;
    expect(planHorizon({ width: 390, height: aboveBar, textBottom: 560, actionTop: aboveBar - 80, gap: 20 }).mode).toBe('none');
  });

  it('the receipt edge is the same curve as the dust', () => {
    const r = receiptRing(390, 844, 456);
    // Inner circle: radius matches the dust, top touches the horizon.
    const inner = r.radius - r.border;
    expect(inner).toBeCloseTo(DUST_RADIUS * 390);
    expect(r.top + r.border).toBeCloseTo(456);
    expect(r.left + r.border + inner).toBeCloseTo(195);
    // The black reaches every top corner.
    expect(r.top).toBeLessThan(0);
    expect(r.left).toBeLessThan(0);
  });
});

describe('send motion steps', () => {
  const s = (id: number, status: any, animate = true) => ({ id, status, animate });
  it('one motion per change', () => {
    expect(sendStep(null, s(1, 'pending'), false)).toBe('begin');
    expect(sendStep(s(1, 'pending'), s(1, 'pending'), false)).toBeNull();
    expect(sendStep(s(1, 'pending'), s(1, 'accepted'), false)).toBe('accept');
    expect(sendStep(s(1, 'accepted'), s(1, 'accepted', false), false)).toBeNull();
    expect(sendStep(s(1, 'accepted'), s(1, 'cleared'), false)).toBe('clear');
    expect(sendStep(s(1, 'pending'), s(1, 'unknown'), false)).toBe('fail');
    expect(sendStep(s(1, 'pending'), s(1, 'rejected'), false)).toBe('fail');
  });
  it('a fast acceptance seen without its pending still releases', () => {
    expect(sendStep(null, s(2, 'accepted'), false)).toBe('accept');
  });
  it('never replays an old acceptance', () => {
    expect(sendStep(null, s(1, 'accepted', false), false)).toBe('reset');
  });
  it('Reduce Motion or a quiet edge: no motion at all', () => {
    expect(sendStep(null, s(1, 'pending'), true)).toBeNull();
    expect(sendStep(s(1, 'pending'), s(1, 'accepted'), true)).toBe('reset');
  });
});
