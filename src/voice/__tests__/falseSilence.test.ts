// WALK-001: Tyto said "Take your time, I'm still here" a second after opening
// the microphone, over the person's own words. The recognizer library lets a
// cancelled task's late callback shut the next one down, so the app sees
// 'start' and then a bare 'end' with nobody having had time to speak.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

import { EchoTracker } from '../echoFilter';
import { Listener, NO_SPEECH_MS, type ListenMode, type ListenResult } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

function rig() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(), stop: jest.fn(), abort: jest.fn(),
  };
  const listener = new Listener(native, new EchoTracker());
  const listen = (mode: ListenMode = 'command') => {
    const out: { value?: ListenResult; ready: number } = { ready: 0 };
    void listener.listen(mode, [], () => { out.ready += 1; }).then((r) => { out.value = r; });
    return out;
  };
  const say = (transcript: string) => emit('result', { isFinal: false, results: [{ transcript }] });
  return { native, emit, listener, listen, say };
}

// The ways a listen has been seen (or could be) cut off with nothing said.
const ENDINGS: [string, (emit: ReturnType<typeof rig>['emit']) => void][] = [
  ['a bare end', (emit) => emit('end')],
  ['aborted, then end', (emit) => { emit('error', { error: 'aborted' }); emit('end'); }],
  ['no-speech, then end', (emit) => { emit('error', { error: 'no-speech' }); emit('end'); }],
  ['speech-timeout, then end', (emit) => { emit('error', { error: 'speech-timeout' }); emit('end'); }],
];

describe.each(['command', 'decision', 'dictation'] as ListenMode[])('a %s turn cut off early', (mode) => {
  it.each(ENDINGS)('reopens without a word after %s', async (_name, cut) => {
    const { native, emit, listen, say } = rig();
    const turn = listen(mode);
    emit('start');
    await advance(300);
    cut(emit);
    await advance(100);
    expect(turn.value).toBeUndefined();
    expect(native.start).toHaveBeenCalledTimes(2);

    emit('start');
    await advance(400);
    say('check my email');
    await advance(12_000);
    emit('end');
    await advance(3000);
    expect(turn.value).toMatchObject({ kind: 'heard', text: 'check my email' });
  });
});

it('still ends as silence once the person really has had the whole time', async () => {
  const { emit, listen } = rig();
  const turn = listen();
  emit('start');
  await advance(300);
  emit('end');
  emit('start');
  await advance(NO_SPEECH_MS.command - 1000);
  expect(turn.value).toBeUndefined();
  await advance(1500);
  emit('end');
  await advance(2500);
  expect(turn.value?.kind).toBe('silence');
});

it('stops trying when the microphone keeps dying, and says it is the microphone', async () => {
  const { native, emit, listen } = rig();
  const turn = listen();
  for (let i = 0; i < 12 && !turn.value; i++) {
    emit('start');
    await advance(100);
    emit('end');
    await advance(50);
  }
  expect(turn.value).toEqual({ kind: 'error', reason: 'other' });
  expect(native.start.mock.calls.length).toBeLessThanOrEqual(5);
});

it('reports the microphone when a reopened one never comes on', async () => {
  const { emit, listen } = rig();
  const turn = listen('decision');
  emit('start');
  await advance(300);
  emit('end');
  await advance(8000);
  expect(turn.value).toEqual({ kind: 'error', reason: 'other' });
});

it('gives the tone once, for the microphone that stayed on', async () => {
  const { emit, listener, listen } = rig();
  listener.startBargeIn({ onUserSpeech: () => {} });
  emit('start');
  const turn = listen(); // aborts the monitor, then opens at once
  emit('start');
  expect(turn.ready).toBe(0); // not yet proven
  await advance(50);
  emit('end'); // the old task's late callback took it down
  emit('start');
  await advance(300);
  expect(turn.ready).toBe(1);
});

it('gives the tone at once when nothing was cancelled just before', () => {
  const { emit, listen } = rig();
  const turn = listen();
  emit('start');
  expect(turn.ready).toBe(1);
});

it('a tap still finishes the turn', async () => {
  const { native, emit, listener, listen } = rig();
  const turn = listen();
  emit('start');
  await advance(500);
  listener.finish();
  emit('end');
  await advance(50);
  expect(turn.value?.kind).toBe('silence');
  expect(native.start).toHaveBeenCalledTimes(1);
});
