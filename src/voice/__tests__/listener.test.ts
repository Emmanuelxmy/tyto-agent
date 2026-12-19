jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { Listener } from '../listener';

function makeFakeNative() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => {
      (handlers[event] ??= []).push(fn);
    },
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
    isRecognitionAvailable: () => true,
    getPermissionsAsync: async () => ({ granted: true }),
    requestPermissionsAsync: async () => ({ granted: true }),
  };
  const emit = (event: string, payload?: any) => {
    for (const fn of handlers[event] ?? []) fn(payload);
  };
  return { native, emit };
}

describe('Listener stale recognition guards', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('ignores stale native result events arriving before the new session starts', async () => {
    const { native, emit } = makeFakeNative();
    const listener = new Listener(native);

    const p = listener.listen('command');
    // Stale "send" from a prior session arrives BEFORE native 'start' fires:
    emit('result', { isFinal: true, results: [{ transcript: 'send' }] });
    emit('error', { error: 'no-speech' });

    // Now the new native session actually starts and hears "cancel":
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: 'cancel' }] });
    emit('end');

    const res = await p;
    expect(res.kind).toBe('heard');
    if (res.kind === 'heard') {
      expect(res.text).toBe('cancel');
      expect(res.sessionId).toBe(1);
      expect(typeof res.startedAt).toBe('number');
      expect(typeof res.heardAt).toBe('number');
    }
  });

  it('ignores late result events after cancel()', async () => {
    const { native, emit } = makeFakeNative();
    const listener = new Listener(native);

    const p = listener.listen('command');
    emit('start');
    listener.cancel();
    emit('result', { isFinal: true, results: [{ transcript: 'send' }] });
    emit('end');

    expect(await p).toEqual({ kind: 'cancelled' });
  });

  it('reports audio_route on Bluetooth/audio-capture failure and cancelled on phone-call interruption', async () => {
    const { native, emit } = makeFakeNative();
    const listener = new Listener(native);

    const p1 = listener.listen('command');
    emit('start');
    emit('error', { error: 'audio-capture' });
    expect(await p1).toEqual({ kind: 'error', reason: 'audio_route' });

    const p2 = listener.listen('command');
    emit('start');
    emit('error', { error: 'interrupted' });
    expect(await p2).toEqual({ kind: 'cancelled', interrupted: true, text: '' });
  });
});
