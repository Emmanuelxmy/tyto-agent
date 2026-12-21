// Beta feedback: after the listening tone, a blind tester had to wait about a
// second before speaking or his first words were lost. Two causes, both fixed:
//  1. The tone played BEFORE the microphone was asked to start, and starting
//     it (audio mode switch, engine, recognizer) took most of a second.
//     Now the mic starts first and the tone plays when iOS reports it live.
//  2. Answers said quickly after Tyto spoke ("send it" after "Send it, or
//     change it?") could be thrown away as Tyto's own echo, even though the
//     mic was off while Tyto spoke. Now a turn whose mic opened after Tyto
//     went quiet skips the echo filter; barge-in keeps it.
// The native recognizer is a fake here: this proves the app's ordering and
// filtering, not iOS's own start-up time, which needs a real iPhone.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { Conversation, type ConversationDeps, READY_CUE_BACKSTOP_MS } from '../../brain/conversation';
import type { Turn } from '../../brain/types';
import { EchoTracker } from '../echoFilter';
import { Listener } from '../listener';

function fakeNative() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(),
    stop: jest.fn(() => emit('end')),
    abort: jest.fn(),
    isRecognitionAvailable: () => true,
  };
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  return { native, emit };
}

const said = (text: string, isFinal = false) => ({ isFinal, results: [{ transcript: text, confidence: 0.9 }] });

const PROMPTS: [string, string][] = [
  ['readback confirmation', 'Your reply to Sarah. Thursday works. Send it, or change it?'],
  ['after an email', 'Sarah Jones: Thursday dinner. Reply, or next?'],
  ['a follow-up question', 'Which one, Sarah Jones or Sarah Lee?'],
  ['a yes or no question', 'Delete all your Tyto data? Say yes or no.'],
];
const ANSWERS: Record<string, string> = {
  'readback confirmation': 'send it',
  'after an email': 'next',
  'a follow-up question': 'Sarah Jones',
  'a yes or no question': 'no',
};

describe('speaking right after the tone', () => {
  beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => jest.useRealTimers());

  for (const [where, prompt] of PROMPTS) {
    for (const delay of [0, 100, 250, 500, 1000]) {
      it(`keeps "${ANSWERS[where]}" said ${delay}ms after the tone (${where})`, async () => {
        const echo = new EchoTracker();
        const { native, emit } = fakeNative();
        const listener = new Listener(native, echo);
        echo.markSpeechStart(prompt);
        echo.markSpeechEnd(prompt);
        const p = listener.listen('command');
        // iOS takes ~200ms to open the mic after Tyto's voice stops.
        jest.advanceTimersByTime(200);
        emit('start'); // the tone plays now
        jest.advanceTimersByTime(delay);
        emit('result', said(ANSWERS[where]));
        emit('result', said(ANSWERS[where], true));
        jest.advanceTimersByTime(3000);
        const r = await p;
        expect(r).toMatchObject({ kind: 'heard', text: ANSWERS[where] });
      });
    }
  }

  it('a deliberate pause before speaking is still waited for', async () => {
    const echo = new EchoTracker();
    const { native, emit } = fakeNative();
    const listener = new Listener(native, echo);
    const p = listener.listen('decision');
    emit('start');
    jest.advanceTimersByTime(6000);
    emit('result', said('reply'));
    emit('result', said('reply', true));
    jest.advanceTimersByTime(10000);
    expect(await p).toMatchObject({ kind: 'heard', text: 'reply' });
  });

  it('the no-speech timer starts when the mic opens, not when it was asked to', async () => {
    const { native, emit } = fakeNative();
    const listener = new Listener(native, new EchoTracker());
    const p = listener.listen('command');
    jest.advanceTimersByTime(1200); // a slow Bluetooth start
    emit('start');
    jest.advanceTimersByTime(6500); // 7.7s since asked, 6.5s since the mic opened
    emit('result', said('check my email', true));
    jest.advanceTimersByTime(3000);
    expect(await p).toMatchObject({ kind: 'heard', text: 'check my email' });
  });

  it('when Tyto is still audible (barge-in), its own words are still filtered', async () => {
    const echo = new EchoTracker();
    const { native, emit } = fakeNative();
    const listener = new Listener(native, echo);
    echo.markSpeechStart('Send it, or change it?');
    let heard = '';
    listener.startBargeIn({ onUserSpeech: ({ preview }) => { heard = preview; } });
    emit('start');
    emit('result', said('send it or change it'));
    expect(heard).toBe('');
  });

  it('a mic that opened while Tyto was still finishing keeps the echo filter', async () => {
    const echo = new EchoTracker();
    const { native, emit } = fakeNative();
    const listener = new Listener(native, echo);
    echo.markSpeechStart('Send it, or change it?');
    echo.markSpeechEnd('Send it, or change it?');
    const p = listener.listen('command');
    jest.advanceTimersByTime(20); // far too soon for the speaker to be silent
    emit('start');
    emit('result', said('send it', true));
    jest.advanceTimersByTime(8000);
    expect((await p).kind).toBe('silence');
  });
});

describe('the tone comes when the mic is live', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  function setup(opts: { nativeStartsAfter?: number | null; tapCutOff?: boolean } = {}) {
    const events: string[] = [];
    let ready: (() => void) | undefined;
    let finish: ((r: any) => void) | undefined;
    const deps: ConversationDeps = {
      speaker: { speak: async (t) => { events.push(`say:${t}`); return 'done'; }, stop: () => {} },
      listener: {
        listen: (_mode, _hints, onReady) => {
          events.push('mic-start');
          ready = onReady;
          return new Promise((r) => { finish = r; });
        },
        finish: () => finish?.({ kind: 'silence' }),
        cancel: () => finish?.({ kind: 'cancelled' }),
      },
      cues: {
        listening: async () => { events.push('old-chime'); },
        ready: () => { events.push('tone'); },
        interruptListen: () => { events.push('tap-haptic'); },
        thinking: () => {},
        ended: async () => {},
        tap: () => {},
      },
      brain: {
        opener: (): Turn => ({ say: 'Send it, or change it?' }),
        handle: async (): Promise<Turn> => ({ say: 'Sent.', then: 'end' }),
        onSilence: (): Turn => ({ say: '', then: 'end' }),
        hints: () => [],
      },
      keepAwake: { on: () => {}, off: () => {} },
    };
    const convo = new Conversation(deps);
    return { convo, events, ready: () => ready?.(), heard: (text: string) => finish?.({ kind: 'heard', text }) };
  }

  it('starts the mic first, then plays the tone when iOS reports it live', async () => {
    const { convo, events, ready, heard } = setup();
    convo.tap();
    await flush(); await flush();
    expect(events).toEqual(['say:Send it, or change it?', 'mic-start']);
    expect(convo.state.get().micReady).toBe(false);
    ready();
    expect(events).toEqual(['say:Send it, or change it?', 'mic-start', 'tone']);
    expect(convo.state.get().micReady).toBe(true);
    expect(events).not.toContain('old-chime');
    heard('send it');
    await flush(); await flush();
    expect(events).toContain('say:Sent.');
  });

  it('if iOS never reports the mic, the tone still comes, once', async () => {
    jest.useFakeTimers();
    try {
      const { convo, events, ready } = setup();
      convo.tap();
      await jest.advanceTimersByTimeAsync(0);
      expect(events).not.toContain('tone');
      await jest.advanceTimersByTimeAsync(READY_CUE_BACKSTOP_MS);
      expect(events.filter((e) => e === 'tone')).toHaveLength(1);
      ready();
      expect(events.filter((e) => e === 'tone')).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
