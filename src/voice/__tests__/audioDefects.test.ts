// Each test reproduces a way the microphone or voice could let someone down.
// The native recognizer is a fake that follows expo-speech-recognition's iOS
// event order; iOS's own timing still needs a real iPhone.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(async () => {}),
  isSpeakingAsync: jest.fn(async () => true),
  getAvailableVoicesAsync: jest.fn(async () => []),
}));

import { EchoTracker, echoTracker } from '../echoFilter';
import { Listener, MIC_START_TIMEOUT_MS } from '../listener';
import { Speaker } from '../speaker';

function fakeNative() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(),
    stop: jest.fn(() => emit('end')),
    abort: jest.fn(),
    isRecognitionAvailable: () => true,
  };
  return { native, emit };
}

const result = (isFinal: boolean, ...texts: string[]) => ({
  isFinal,
  results: texts.map((transcript, i) => ({ transcript, confidence: 0.6 - i * 0.05 })),
});

function watch<T>(p: Promise<T>): { value: T | undefined } {
  const box: { value: T | undefined } = { value: undefined };
  p.then((v) => { box.value = v; });
  return box;
}

beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
afterEach(() => { echoTracker.clear(); jest.useRealTimers(); });

describe('a microphone that does not open', () => {
  it('is reported as a microphone failure, not as the person saying nothing', async () => {
    const { native } = fakeNative();
    native.stop = jest.fn();
    const r = watch(new Listener(native, new EchoTracker()).listen('command'));
    await jest.advanceTimersByTimeAsync(MIC_START_TIMEOUT_MS + 500);
    expect(r.value).toEqual({ kind: 'error', reason: 'other' });
    expect(native.abort).toHaveBeenCalled();
  });

  it('failing to open (input busy) can be retried, unlike a route change while hearing', async () => {
    const { native, emit } = fakeNative();
    const r = watch(new Listener(native, new EchoTracker()).listen('command'));
    emit('error', { error: 'audio-capture' });
    await jest.advanceTimersByTimeAsync(0);
    expect(r.value).toEqual({ kind: 'error', reason: 'other' });
  });

  it('Done before the mic opens never leaves it running afterwards', async () => {
    const { native, emit } = fakeNative();
    const listener = new Listener(native, new EchoTracker());
    const r = watch(listener.listen('command'));
    listener.finish('button'); // iOS answers stop() with 'end' before start() finishes
    await jest.advanceTimersByTimeAsync(3000);
    expect(r.value).toEqual({ kind: 'silence' });
    native.abort.mockClear();
    emit('start'); // the delayed start() now turns the mic on
    expect(native.abort).toHaveBeenCalledTimes(1);
  });

  it('a mic that opens after the turn was cancelled is switched straight off', async () => {
    const { native, emit } = fakeNative();
    const listener = new Listener(native, new EchoTracker());
    listener.listen('command');
    listener.cancel();
    native.abort.mockClear();
    emit('start');
    expect(native.abort).toHaveBeenCalledTimes(1);
  });
});

describe('late events from the turn before', () => {
  it('do not orphan a new barge-in monitor', () => {
    const { native, emit } = fakeNative();
    const listener = new Listener(native, new EchoTracker());
    let heard = '';
    listener.startBargeIn({ onUserSpeech: ({ preview }) => { heard = preview; } });
    emit('error', { error: 'aborted' });
    emit('end');
    emit('start');
    emit('result', result(false, 'wait'));
    expect(heard).toBe('wait');
  });
});

describe('Tyto never hears itself', () => {
  it('a superseded speak() cannot switch off echo protection for the line now playing', async () => {
    const speaker = new Speaker();
    speaker.speak('Still working on it.');
    speaker.speak('Send it, or change it?');
    await jest.advanceTimersByTimeAsync(500);
    expect(echoTracker.isSpeaking).toBe(true);
    speaker.cancel();
  });

  function bargeIn(line: string) {
    const echo = new EchoTracker();
    const { native, emit } = fakeNative();
    const listener = new Listener(native, echo);
    echo.markSpeechStart(line);
    listener.startBargeIn({ onUserSpeech: () => {} });
    emit('start');
    return { echo, emit, listener };
  }

  it('keeps stripping its own words from the cumulative transcript long after a barge-in', async () => {
    const line = 'Alex moved the Friday meeting to four.';
    const { echo, emit, listener } = bargeIn(line);
    emit('result', result(false, 'meeting to four wait please'));
    echo.markSpeechEnd(line);
    const r = watch(listener.promoteBargeInToListen('command')!);
    await jest.advanceTimersByTimeAsync(1500);
    emit('result', result(false, 'meeting to four wait please what time'));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(r.value).toMatchObject({ kind: 'heard', text: 'wait please what time' });
  });
});

describe('a noisy room', () => {
  async function noisy(say: string | null, forMs: number) {
    const { native, emit } = fakeNative();
    const r = watch(new Listener(native, new EchoTracker()).listen('command'));
    emit('start');
    if (say) emit('result', result(false, say));
    for (let t = 0; t < forMs; t += 100) {
      emit('volumechange', { value: 4 });
      await jest.advanceTimersByTimeAsync(100);
    }
    return r.value;
  }

  it('does not hold a finished command open until the 30 second limit', async () => {
    expect(await noisy('next', 8000)).toMatchObject({ kind: 'heard', text: 'next' });
  });

  it('does not hold an unanswered turn open either', async () => {
    expect(await noisy(null, 14_000)).toMatchObject({ kind: 'silence' });
  });
});

describe('dictation survives the recognizer dropping mid-sentence', () => {
  for (const code of ['audio-capture', 'network']) {
    it(`restarts after "${code}" while the person is still talking`, async () => {
      const { native, emit } = fakeNative();
      const r = watch(new Listener(native, new EchoTracker()).listen('dictation'));
      emit('start');
      emit('result', result(false, 'I will be there'));
      await jest.advanceTimersByTimeAsync(500);
      emit('error', { error: code });
      emit('end');
      expect(native.start).toHaveBeenCalledTimes(2);
      emit('start');
      emit('result', result(true, 'at four'));
      await jest.advanceTimersByTimeAsync(10_000);
      expect(r.value).toMatchObject({ kind: 'heard', text: 'I will be there at four' });
    });
  }

  it('still settles with the words if the restart fails too', async () => {
    const { native, emit } = fakeNative();
    const r = watch(new Listener(native, new EchoTracker()).listen('dictation'));
    emit('start');
    emit('result', result(false, 'I will be there'));
    emit('error', { error: 'network' });
    emit('error', { error: 'network' });
    await jest.advanceTimersByTimeAsync(0);
    expect(r.value).toMatchObject({ kind: 'heard', text: 'I will be there' });
  });
});
