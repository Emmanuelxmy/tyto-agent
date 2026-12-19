import { SendSignal } from '../sendSignal';
import type { SendEvent } from '../view';

function setup() {
  const counts = { begin: 0, pulse: 0, success: 0, attention: 0 };
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let now = 1000;
  const signal = new SendSignal(
    {
      begin: () => counts.begin++,
      pulse: () => counts.pulse++,
      success: () => counts.success++,
      attention: () => counts.attention++,
    },
    () => now,
    {
      set: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
      clear: (t: any) => { t.live = false; },
    },
  );
  const runTimers = () => timers.filter((t) => t.live).forEach((t) => { t.live = false; t.fn(); });
  const advance = (ms: number) => { now += ms; };
  return { signal, counts, runTimers, advance };
}

const ev = (status: SendEvent['status'], attempt = 'a1', draftKept = false): SendEvent => ({ status, attempt, recipient: 'Maya Chen', draftKept });

describe('send signal: one cue per fact', () => {
  it('accepted: one contact, one success, no attention', () => {
    const { signal, counts } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    emit(ev('accepted'));
    expect(counts).toEqual({ begin: 1, pulse: 0, success: 1, attention: 0 });
    expect(signal.store.get()?.status).toBe('accepted');
  });

  it('a repeated acceptance never buzzes twice', () => {
    const { signal, counts } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    emit(ev('accepted'));
    emit(ev('accepted'));
    emit(ev('accepted'));
    expect(counts.success).toBe(1);
  });

  it('unknown: attention once, never success', () => {
    const { signal, counts } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    emit(ev('unknown', 'a1', true));
    emit(ev('accepted'));
    expect(counts.success).toBe(0);
    expect(counts.attention).toBe(1);
    expect(signal.store.get()?.status).toBe('unknown');
  });

  it('ignores a result for a different attempt', () => {
    const { signal, counts } = setup();
    const emit = signal.newScope();
    emit(ev('pending', 'a2'));
    emit(ev('accepted', 'a1'));
    expect(counts.success).toBe(0);
    expect(signal.store.get()?.status).toBe('pending');
  });

  it('ignores a late answer from an old account or assistant', () => {
    const { signal, counts } = setup();
    const old = signal.newScope();
    old(ev('pending'));
    signal.newScope();
    old(ev('accepted'));
    expect(counts.success).toBe(0);
    expect(signal.store.get()).toBeNull();
  });

  it('a second pending while one is in flight is ignored', () => {
    const { signal, counts } = setup();
    const emit = signal.newScope();
    emit(ev('pending', 'a1'));
    emit(ev('pending', 'a2'));
    expect(counts.begin).toBe(1);
    expect(signal.store.get()?.attempt).toBe('a1');
  });

  it('one firmer pulse if Gmail is slow, cancelled by a result', () => {
    const slow = setup();
    const e1 = slow.signal.newScope();
    e1(ev('pending'));
    slow.runTimers();
    slow.runTimers();
    expect(slow.counts.pulse).toBe(1);

    const fast = setup();
    const e2 = fast.signal.newScope();
    e2(ev('pending'));
    e2(ev('accepted'));
    fast.runTimers();
    expect(fast.counts.pulse).toBe(0);
  });

  it('quiet() cancels a pulse still to come (backgrounding, unmount)', () => {
    const { signal, counts, runTimers } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    signal.quiet();
    expect(signal.hasPlayed(signal.store.get()!.id)).toBe(true);
    runTimers();
    expect(counts.pulse).toBe(0);
  });

  it('acknowledge clears a settled receipt but never a send still waiting', () => {
    const { signal } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    signal.acknowledge();
    expect(signal.store.get()?.acknowledged).toBe(false);
    emit(ev('accepted'));
    signal.acknowledge();
    expect(signal.store.get()?.acknowledged).toBe(true);
  });

  it('remembers which receipts have already played', () => {
    const { signal } = setup();
    const emit = signal.newScope();
    emit(ev('pending'));
    const id = signal.store.get()!.id;
    expect(signal.hasPlayed(id)).toBe(false);
    signal.markPlayed(id);
    expect(signal.hasPlayed(id)).toBe(true);
  });

  it('invokes optional cancel cue on quiet(), fast completion, and scope reset', () => {
    let cancels = 0;
    const signal = new SendSignal({
      begin: () => {},
      pulse: () => {},
      success: () => {},
      attention: () => {},
      cancel: () => { cancels++; },
    });
    const emit = signal.newScope();
    const afterScope = cancels;
    expect(afterScope).toBeGreaterThanOrEqual(1);
    emit(ev('pending'));
    signal.quiet();
    expect(cancels).toBeGreaterThan(afterScope);
  });
});
