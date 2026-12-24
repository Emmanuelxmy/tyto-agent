// How soon a finished turn ends, and what must not end early. The level meter
// and recognizer are modelled (see eval/endpointSim.ts): nothing here says what
// a real iPhone does. SIM_TABLE=1 prints the timing table.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

import { diagnostics } from '../diagnostics';
import { EchoTracker } from '../echoFilter';
import { simulateAll, summarize, type SimRun } from '../eval/endpointSim';
import { Listener, NoiseFloor, STOP_FALLBACK_MS, STOP_GRACE_MS, STOP_GRACE_TAP_MS, type ListenMode, type ListenResult } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  jest.useFakeTimers({ now: 1_000_000 });
  diagnostics.clear();
});
afterEach(() => jest.useRealTimers());

describe('simulated end-of-speech timing', () => {
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const of = (runs: SimRun[], category: string) => runs.filter((r) => r.category === category);

  it('ends finished turns quickly in every condition and keeps unfinished ones open', async () => {
    const runs = await simulateAll(300, advance);
    if (process.env.SIM_TABLE) process.stdout.write(`${summarize(runs)}\n`);

    // The one sentence that sounds finished and is not.
    expect(runs.filter((r) => r.cutOff).map((r) => r.said)).toEqual(Array(3).fill('check my email from Sam'));
    for (const category of ['command', 'answer']) {
      expect(median(of(runs, category).map((r) => r.decisionMs))).toBeLessThanOrEqual(1600);
      expect(Math.max(...of(runs, category).filter((r) => r.said !== 'send it').map((r) => r.decisionMs))).toBeLessThanOrEqual(2200);
      for (const r of of(runs, category).filter((x) => x.said === 'send it')) {
        expect(r.decisionMs).toBeLessThanOrEqual(3300);
      }
    }
    for (const r of of(runs, 'unfinished')) expect(r.decisionMs).toBeGreaterThanOrEqual(5200);
    for (const r of of(runs, 'dictation')) expect(r.decisionMs).toBeGreaterThanOrEqual(5200);
  });

  it('waits less for a final that never comes, except where one matters', async () => {
    const runs = await simulateAll(null, advance);
    for (const r of runs.filter((x) => x.category === 'command' || x.category === 'answer')) {
      expect(r.settleMs).toBe(r.said === 'send it' ? STOP_FALLBACK_MS : STOP_GRACE_MS);
    }
    for (const r of [...of(runs, 'unfinished'), ...of(runs, 'dictation')]) {
      expect(r.settleMs).toBe(STOP_FALLBACK_MS);
    }
  });
});

function open(mode: ListenMode = 'command') {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
  };
  const listener = new Listener(native, new EchoTracker());
  const begin = () => {
    const out: { value?: ListenResult } = {};
    void listener.listen(mode).then((r) => { out.value = r; });
    emit('start');
    return out;
  };
  const say = (transcript: string, isFinal = false) => emit('result', { isFinal, results: [{ transcript }] });
  // `level` for `ms`, one reading every 100 ms.
  const sound = async (level: number | ((i: number) => number), ms: number) => {
    for (let i = 0; i < ms / 100; i++) {
      emit('volumechange', { value: typeof level === 'number' ? level : level(i) });
      await advance(100);
    }
  };
  return { native, emit, listener, begin, say, sound, result: begin() };
}

describe('what restarts the silence timer', () => {
  it('not the same words with new capitals, punctuation, spacing or alternatives', async () => {
    const t = open();
    t.say('check my email');
    await advance(600);
    t.say('Check my email.');
    t.emit('result', { isFinal: false, results: [{ transcript: 'Check  my email' }, { transcript: 'check my mail' }] });
    await advance(300);
    t.say('Check my email.', true);
    await advance(450);
    expect(t.native.stop).toHaveBeenCalledTimes(1);
  });

  it('a new word does, including an accented one', async () => {
    const t = open();
    t.say('é');
    await advance(1500);
    t.say('é è');
    await advance(1500);
    expect(t.native.stop).not.toHaveBeenCalled();
  });
});

describe('sound, measured against the room', () => {
  it('ignores a constant hum once it has been heard for a moment', async () => {
    const t = open();
    await t.sound(4, 2000);
    t.say('next');
    await t.sound(4, 1500);
    expect(t.native.stop).toHaveBeenCalledTimes(1);
  });

  it('still waits for a voice rising above that hum, but not for ever', async () => {
    const t = open();
    await t.sound(3, 3000);
    t.say('check my email');
    await t.sound((i) => (i % 3 ? 7 : 3), 1800);
    expect(t.native.stop).not.toHaveBeenCalled();
    // No new words: a finished command is held one second longer at most.
    await t.sound((i) => (i % 3 ? 7 : 3), 600);
    expect(t.native.stop).toHaveBeenCalledTimes(1);
    expect(diagnostics.recent().some((e) => e.kind === 'listen_timing')).toBe(false);
    t.emit('end');
    expect(diagnostics.recent().find((e) => e.kind === 'listen_timing')).toMatchObject({ trigger: 'sound_cap', settledBy: 'end' });
  });

  it('keeps the longer hold for an unfinished sentence', async () => {
    const t = open();
    t.say('reply to');
    await t.sound((i) => (i % 3 ? 7 : 1), 8800);
    expect(t.native.stop).not.toHaveBeenCalled();
    await t.sound((i) => (i % 3 ? 7 : 1), 800);
    expect(t.native.stop).toHaveBeenCalledTimes(1);
  });

  it('never counts less than the old absolute level, however quiet the room', () => {
    const floor = new NoiseFloor();
    expect(floor.isSpeech(-2, 0)).toBe(false);
    expect(floor.isSpeech(2, 100)).toBe(false);
    expect(floor.isSpeech(2.3, 200)).toBe(true);
  });
});

describe('after deciding they have finished', () => {
  it('uses the words so far after a short wait, and a late final reaches no later turn', async () => {
    const t = open();
    t.say('next');
    await advance(1350);
    expect(t.native.stop).toHaveBeenCalledTimes(1);
    await advance(STOP_GRACE_MS);
    expect(t.result.value).toMatchObject({ kind: 'heard', text: 'next' });
    expect(t.native.abort).toHaveBeenCalledTimes(1);

    const second: { value?: ListenResult } = {};
    void t.listener.listen('command').then((r) => { second.value = r; });
    t.say('next', true);
    t.emit('error', { error: 'aborted' });
    t.emit('end');
    t.emit('start');
    t.say('stop', true);
    t.emit('end');
    await advance(0);
    expect(second.value).toMatchObject({ kind: 'heard', text: 'stop' });
  });

  it('gives a late word time to arrive, never past the old limit', async () => {
    const t = open();
    t.say('next');
    t.listener.finish('button');
    await advance(1000);
    t.say('next one');
    await advance(STOP_FALLBACK_MS - 1100);
    expect(t.result.value).toBeUndefined();
    t.say('next one please now');
    await advance(100);
    expect(t.result.value).toMatchObject({ kind: 'heard', text: 'next one please now' });
  });

  it.each<[ListenMode, string]>([
    ['command', 'send it'],
    ['command', 'delete'],
    ['command', 'reply to'],
    ['dictation', 'see you then'],
    ['command', ''],
  ])('waits the full time in %s mode after "%s"', async (mode, said) => {
    const t = open(mode);
    if (said) t.say(said);
    t.listener.finish('button');
    await advance(STOP_FALLBACK_MS - 1);
    expect(t.result.value).toBeUndefined();
    await advance(1);
    expect(t.result.value).toBeDefined();
  });

  it('does not put "that\'s all" back into the draft', async () => {
    const t = open('dictation');
    t.say('I will be there', true);
    await advance(1000);
    t.say("that's all");
    t.say("that's all", true);
    t.emit('end');
    await advance(0);
    expect(t.result.value).toMatchObject({ kind: 'heard', text: 'I will be there', endpointReason: 'explicitDone' });
  });
});

describe('timing diagnostics', () => {
  it('record where the time went, and no words', async () => {
    const t = open();
    await t.sound(0.5, 500);
    t.say('archive the zebra invoice');
    await advance(2000);
    await advance(2000);
    const timing = diagnostics.recent().find((e) => e.kind === 'listen_timing')!;
    expect(timing).toMatchObject({ code: 'heard', trigger: 'quiet', profile: 'standard_command', lastWordMs: 500, settledBy: 'grace', stopToResultMs: STOP_GRACE_MS });
    expect(timing.wordToDecisionMs).toBe(timing.decisionMs! - 500);
    diagnostics.stage('brain_start', timing.sessionId, 1);
    expect(diagnostics.timingReport()).toContain('code=brain_start');
    expect(`${JSON.stringify(diagnostics.recent())}${diagnostics.timingReport()}`).not.toMatch(/zebra|invoice|archive/);
  });
});
