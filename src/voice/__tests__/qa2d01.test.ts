// After a pause Tyto says "Carry on, or tell me that's all." Said on its own,
// that phrase was taken off by the listener, leaving nothing to act on, so
// nothing happened.
import { EchoTracker } from '../echoFilter';
import { Listener, type ListenResult } from '../listener';

jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each(["that's all", 'That’s all'])('hands on "%s" said on its own', async (phrase) => {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(), stop: jest.fn(), abort: jest.fn(),
  };
  const listener = new Listener(native, new EchoTracker());
  let result: ListenResult | undefined;
  void listener.listen('dictation').then((r) => { result = r; });
  emit('start');
  emit('result', { isFinal: false, results: [{ transcript: phrase, confidence: 0.9 }] });
  await jest.advanceTimersByTimeAsync(12_000);
  expect(result).toMatchObject({ kind: 'heard', text: phrase });
});
