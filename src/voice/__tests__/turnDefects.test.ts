// Faults in turn-taking, each as it would happen: words lost, a microphone that
// never comes back, one gesture counted twice, a loop left stuck.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { Conversation, DOUBLE_TAP_MS, type ConversationDeps } from '../../brain/conversation';
import type { Turn } from '../../brain/types';
import { EchoTracker } from '../echoFilter';
import { Listener, MIC_START_TIMEOUT_MS, type ListenMode, type ListenResult } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

function phone() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
  };
  const echo = new EchoTracker();
  const listener = new Listener(native, echo);
  const say = (transcript: string, isFinal = false) => emit('result', { isFinal, results: [{ transcript, confidence: 0.9 }] });
  const sound = async (level: number, ms: number) => {
    for (let i = 0; i < ms / 100; i++) { emit('volumechange', { value: level }); await advance(100); }
  };
  const listen = (mode: ListenMode = 'command') => {
    const out: { value?: ListenResult } = {};
    void listener.listen(mode).then((r) => { out.value = r; });
    emit('start');
    return out;
  };
  return { native, emit, say, sound, listen, listener, echo };
}

describe('a dictation restarted after a quiet opening', () => {
  it('gives up in seconds, not minutes, when the microphone never comes back', async () => {
    const t = phone();
    const out = t.listen('dictation');
    await advance(3000);
    t.emit('end'); // iOS ends the task; the restart is never answered
    await advance(MIC_START_TIMEOUT_MS + 500);
    expect(out.value).toEqual({ kind: 'error', reason: 'other' });
  });
});

describe('the recognizer stops while they are still talking', () => {
  it.each(['end', 'error'])('marks what it has as cut short (%s)', async (how) => {
    const t = phone();
    const out = t.listen('decision');
    await t.sound(6, 900);
    t.say('send it');
    await t.sound(6, 200); // "...tomorrow" is being said
    if (how === 'end') t.emit('end');
    else t.emit('error', { error: 'network' });
    await advance(100);
    expect(out.value).toMatchObject({ kind: 'heard', text: 'send it', cutShort: true });
  });

  it('does not mark words they had clearly finished', async () => {
    const t = phone();
    const out = t.listen('decision');
    await t.sound(6, 900);
    t.say('send it');
    await t.sound(0.3, 800);
    t.emit('end');
    await advance(100);
    expect(out.value).toMatchObject({ kind: 'heard', text: 'send it' });
    expect(out.value).not.toHaveProperty('cutShort');
  });
});

describe('talking over Tyto', () => {
  const bargeIn = () => {
    const t = phone();
    t.echo.markSpeechStart('Priya asks whether the Friday meeting can move to four.');
    const onUserSpeech = jest.fn();
    t.listener.startBargeIn({ onUserSpeech });
    t.emit('start');
    return { ...t, onUserSpeech };
  };

  it('keeps the rest of the sentence when it repeats words Tyto was saying', async () => {
    const t = bargeIn();
    t.say('what about');
    expect(t.onUserSpeech).toHaveBeenCalled();
    t.echo.markSpeechEnd();
    t.say('what about the Friday meeting');
    expect(t.listener.partial()).toBe('what about the Friday meeting');
  });

  it("does not let Tyto's own words come back into a later partial", async () => {
    const t = bargeIn();
    t.say('move to four wait hang on');
    t.echo.markSpeechEnd();
    await advance(1000);
    t.say('move to four wait hang on a second');
    expect(t.listener.partial()).toBe('wait hang on a second');
  });
});

// --- The whole loop ---

function loop(over: Partial<ConversationDeps['brain']> = {}, extra: Partial<ConversationDeps> = {}) {
  const t = phone();
  const log = { tones: 0, understood: [] as string[], said: [] as string[] };
  let stopSpeech: (() => void) | undefined;
  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => new Promise((resolve) => {
        log.said.push(text);
        const done = (o: 'done' | 'stopped') => { clearTimeout(timer); resolve(o); };
        const timer = setTimeout(() => done('done'), 2000);
        stopSpeech = () => done('stopped');
      }),
      stop: () => stopSpeech?.(),
    },
    listener: t.listener,
    cues: {
      listening: async () => {},
      ready: () => { log.tones += 1; },
      thinking: () => {}, ended: async () => {}, tap: () => {},
    },
    brain: {
      opener: () => ({ say: 'Hello.' }),
      handle: async (text): Promise<Turn> => { log.understood.push(text); return { say: 'Okay.' }; },
      onSilence: () => ({ say: '', then: 'pause' }),
      hints: () => [],
      ...over,
    },
    keepAwake: { on: () => {}, off: () => {} },
    doubleTapMs: DOUBLE_TAP_MS,
    ...extra,
  };
  const convo = new Conversation(deps);
  // Start iOS's microphone and let sound arrive, so the tone is given.
  const micOn = async () => { t.emit('start'); await t.sound(0.3, 500); };
  return { ...t, convo, log, micOn };
}

describe('the loop', () => {
  it('asks again instead of sending what is left of a sentence the recognizer dropped', async () => {
    const t = loop();
    t.convo.tap();
    await advance(2100);
    await t.micOn();
    await t.sound(6, 900);
    t.say('send it');
    await t.sound(6, 200);
    t.emit('end');
    await advance(100);
    expect(t.log.understood).toEqual([]);
    expect(t.log.said.at(-1)).toMatch(/missed part/i);
  });

  it('gives a tone when the microphone that was hearing them over Tyto has gone', async () => {
    const t = loop({}, { bargeInEnabled: () => true });
    t.convo.tap();
    await advance(10);
    t.emit('start');
    t.say('wait'); // cuts Tyto off
    t.emit('end'); // and the monitor dies before it is taken over
    await advance(50);
    expect(t.convo.state.get().phase).toBe('listening');
    await t.micOn();
    expect(t.log.tones).toBe(1);
  });

  it('a double tap starts Tyto once and does not cut the greeting off', async () => {
    const t = loop();
    t.convo.tap();
    await advance(400);
    t.convo.tap();
    await advance(100);
    expect(t.convo.state.get().phase).toBe('speaking');
  });

  it('a second tap just after cutting Tyto off does not pause before the tone', async () => {
    const t = loop();
    t.convo.tap();
    await advance(1000);
    t.convo.tap(); // cut off
    await advance(100);
    t.emit('start');
    await advance(300);
    t.convo.tap(); // the other half of the double tap
    await t.sound(0.3, 500);
    await advance(2500);
    expect(t.convo.active).toBe(true);
    expect(t.convo.state.get().phase).toBe('listening');
    expect(t.log.tones).toBe(1);
  });

  it('a double tap that ends their turn does not also throw the answer away', async () => {
    const t = loop({ handle: () => new Promise((r) => setTimeout(() => r({ say: 'Two new emails.' }), 1500)) });
    t.convo.tap();
    await advance(2100);
    await t.micOn();
    t.say('check my email');
    t.convo.tap();
    await advance(50);
    t.emit('end');
    await advance(300);
    expect(t.convo.state.get().phase).toBe('thinking');
    t.convo.tap();
    await advance(2000);
    expect(t.log.said.at(-1)).toBe('Two new emails.');
  });

  it('a tap before the first word is spoken is not swallowed', async () => {
    let release!: () => void;
    const t = loop({}, {
      cues: { listening: async () => {}, ready: () => {}, thinking: () => {}, ended: async () => {}, tap: () => {},
        beforeSpeak: () => new Promise((r) => { release = r; }) },
    });
    t.convo.tap();
    await advance(1000); // VoiceOver is still talking
    t.convo.tap();
    release();
    await advance(100);
    expect(t.log.said).toEqual([]);
    expect(t.convo.state.get().phase).toBe('listening');
  });

  it('is not left stuck when the opening line cannot be made', async () => {
    let fail = true;
    const t = loop({ opener: () => { if (fail) { fail = false; throw new Error('boom'); } return { say: 'Hello.' }; } });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    t.convo.tap();
    await advance(3000);
    expect(t.convo.active).toBe(false);
    t.convo.tap();
    await advance(100);
    expect(t.log.said.at(-1)).toBe('Hello.');
  });
});
