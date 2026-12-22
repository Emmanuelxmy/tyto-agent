// Two reports from blind testers on iPhone 15 and 18 Pro. The recognizer here
// is a fake: this proves what the app does with what iOS reports, not what a
// given iPhone reports. That still needs a phone.
//  1. After they finished, Tyto sometimes sat there until they double-tapped.
//  2. They had to wait about a second after the tone, or lost the first word.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

import { EchoTracker } from '../echoFilter';
import { adaptivePauseThreshold, HESITATION_COMMAND_PAUSE_MS, LIKELY_FINISHED_PAUSE_MS } from '../endpointing';
import { Listener, type ListenMode, type ListenResult } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

function rig(mode: ListenMode = 'command') {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = { addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); }, start: jest.fn(), stop: jest.fn(), abort: jest.fn() };
  const listener = new Listener(native, new EchoTracker());
  const turn: { value?: ListenResult; ready: number } = { ready: 0 };
  void listener.listen(mode, [], () => { turn.ready += 1; }).then((r) => { turn.value = r; });
  const levels = async (value: number, count: number) => { for (let i = 0; i < count; i++) { await advance(100); emit('volumechange', { value }); } };
  const words = (transcript: string, isFinal = false) => emit('result', { isFinal, results: [{ transcript, confidence: 0.9 }] });
  return { native, emit, listener, turn, levels, words };
}

describe('the tone means the microphone is really hearing', () => {
  it('waits for sound to arrive, not for iOS to say it has started', async () => {
    const { emit, turn, levels } = rig();
    emit('start');
    await advance(700); // started, but nothing is coming through yet
    expect(turn.ready).toBe(0);
    await levels(0.4, 2);
    expect(turn.ready).toBe(1);
    await levels(0.4, 10);
    expect(turn.ready).toBe(1);
  });
  it('starts again if the engine restarts just after', async () => {
    const { emit, turn, levels } = rig();
    emit('start');
    await levels(0.4, 1);
    await advance(450);
    await levels(0.4, 1);
    expect(turn.ready).toBe(0);
    await levels(0.4, 1);
    expect(turn.ready).toBe(1);
  });
  it('takes a silent room as live after a little longer', async () => {
    const { emit, turn, levels } = rig();
    emit('start');
    await levels(-2, 3);
    expect(turn.ready).toBe(0);
    await levels(-2, 1);
    expect(turn.ready).toBe(1);
  });
  it('is always given, even if iOS never reports a level', async () => {
    const { emit, turn } = rig();
    emit('start');
    await advance(1000);
    expect(turn.ready).toBe(1);
  });
  it('keeps words said before the tone', async () => {
    const { emit, turn, words, levels } = rig();
    emit('start');
    words('next');
    await levels(0.4, 20);
    emit('end');
    await advance(1400);
    expect(turn.value).toMatchObject({ kind: 'heard', text: 'next' });
  });
});

describe('a voice with no words yet', () => {
  const speak = async (r: ReturnType<typeof rig>) => { r.emit('start'); await r.levels(0.3, 8); await r.levels(6, 5); await r.levels(0.3, 37); };

  it('asks for the words soon after the voice stops, with no tap needed', async () => {
    const r = rig('decision');
    await speak(r);
    expect(r.native.stop).toHaveBeenCalledTimes(1);
    r.words('yes', true);
    r.emit('end');
    await advance(50);
    expect(r.turn.value).toMatchObject({ kind: 'heard', text: 'yes' });
  });
  it.each([['a bare end', false], ['"no speech", then end', true]])('listens on without a word or a second tone if it was only a noise (%s)', async (_how, error) => {
    const r = rig('decision');
    await speak(r);
    if (error) r.emit('error', { error: 'no-speech' });
    r.emit('end');
    await advance(50);
    expect(r.turn.value).toBeUndefined();
    expect(r.native.start).toHaveBeenCalledTimes(2);
    r.emit('start');
    await r.levels(0.3, 3);
    expect(r.turn.ready).toBe(1);
    r.words('archive that');
    await r.levels(0.3, 34);
    r.emit('end');
    await advance(50);
    expect(r.turn.value).toMatchObject({ kind: 'heard', text: 'archive that' });
  });
  it('does not keep doing it in a noisy place', async () => {
    const r = rig('decision');
    for (let i = 0; i < 4; i++) { await speak(r); r.emit('end'); await advance(50); }
    expect(r.native.stop).toHaveBeenCalledTimes(2);
  });
});

describe('finished sentences that end in a small word', () => {
  it.each(['archive that', 'actually undo that', 'yes send that', 'yeah send him that', "what's the other one about", "who's it from", 'send it to her', 'nah leave it then', 'then ring her',
    'can you pay her', 'oh sorry i touched it carry on', 'what time does my train actually get in', 'is that alright do you think', 'how much was that and when', 'read this'])('"%s" gets a short wait, not the long one', (s) => {
    expect(adaptivePauseThreshold('command', s).pauseMs).toBeLessThanOrEqual(LIKELY_FINISHED_PAUSE_MS);
  });
  it.each(['tell him that', 'reply to', 'change it to', 'what did sam say about', 'read the one from', 'send it to', 'add that', 'reply saying i can come but', 'and then', 'yes and', 'email', 'archive that and',
    'open the', "i'm going to", 'can you'])('"%s" still is', (s) => {
    expect(adaptivePauseThreshold('command', s).pauseMs).toBeGreaterThan(LIKELY_FINISHED_PAUSE_MS);
  });
  it('dictation keeps its long pauses', () => {
    expect(adaptivePauseThreshold('dictation', 'can you send me that').pauseMs).toBeGreaterThan(HESITATION_COMMAND_PAUSE_MS);
  });
});
