// What endpointing does with speech right after the tone and with thinking
// pauses, on a simulated recognizer. A pause here is silence between two
// partial transcripts; iOS's own lag needs a real iPhone.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

import { EchoTracker } from '../echoFilter';
import { Listener, type ListenMode } from '../listener';

// The person says `first`, is silent for `pauseMs`, then finishes with `rest`.
async function run(mode: ListenMode, delayMs: number, first: string, pauseMs = 0, rest = '') {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: () => {},
    stop: () => emit('end'),
    abort: () => {},
  };
  const echo = new EchoTracker();
  echo.markSpeechEnd('Send it, or change it?', Date.now() - 200);
  const listener = new Listener(native, echo);
  let text = '';
  let done = false;
  listener.listen(mode).then((r) => {
    done = true;
    text = r.kind === 'heard' ? r.text : '';
  });
  emit('start'); // the tone
  await jest.advanceTimersByTimeAsync(delayMs);
  const say = (transcript: string) => emit('result', { isFinal: false, results: [{ transcript, confidence: 0.9 }] });
  say(first);
  if (rest) {
    await jest.advanceTimersByTimeAsync(pauseMs);
    if (!done) say(`${first} ${rest}`);
  }
  await jest.advanceTimersByTimeAsync(12_000);
  return text;
}

beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
afterEach(() => jest.useRealTimers());

describe('words right after the tone', () => {
  for (const mode of ['command', 'dictation'] as ListenMode[]) {
    it.each([0, 100, 250, 500, 1000])(`are all kept in ${mode} mode at %ims`, async (delay) => {
      expect(await run(mode, delay, 'send it to Sam')).toBe('send it to Sam');
    });
  }
});

describe('a pause in mid-sentence', () => {
  // mode, before the pause, after it, survives 3 s, survives 5 s
  it.each<[ListenMode, string, string, boolean, boolean]>([
    ['command', 'next', 'email', false, false],
    ['command', 'check my email', 'from Sam', false, false],
    ['command', 'what did Sam say', 'on Monday', false, false],
    ['command', 'reply', 'yes I can', true, true],
    ['command', 'tell Sam yes', 'Friday works', true, false],
    ['command', 'tell Sam I will', 'be late', true, true],
    ['command', 'read the email from', 'Sam', true, true],
    ['dictation', 'I will be there', 'at four', true, true],
    ['dictation', 'I will be there and', 'bring lunch', true, true],
  ])('%s: "%s" ... "%s"', async (mode, first, rest, at3, at5) => {
    const whole = `${first} ${rest}`;
    expect((await run(mode, 250, first, 3000, rest)) === whole).toBe(at3);
    expect((await run(mode, 250, first, 5000, rest)) === whole).toBe(at5);
  });
});
