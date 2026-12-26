// VoiceOver reads the screen aloud through the loudspeaker while the
// microphone is open (echo cancellation is off under VoiceOver). Those words
// are not the person's.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { Conversation, type ConversationDeps } from '../../brain/conversation';
import type { Turn } from '../../brain/types';
import { EchoTracker } from '../echoFilter';
import { Listener, type ListenMode, type ListenResult } from '../listener';
import { SCREEN, stripScreenWords } from '../screenWords';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

const HOME = 'home button saves your draft and returns to the home screen';
const SETTINGS = 'Settings button voice speed account and help Tyto pauses while it is open';
const MAIN = 'Tyto double tap to talk double tap also interrupts or finishes';

describe('which words are the screen being read out', () => {
  it.each([
    HOME, SETTINGS, MAIN,
    'Home, button. Returns to the home screen.',
    'home button returns to the home screen your email keeps sending',
    'Saves your draft and returns to the home screen.',
    'title double tap to talk',
    'Options button shows check sent and read draft listening pauses while they are open',
    'two finger double tap pauses or resumes swipe up or down for help actions available',
    `${HOME} ${SETTINGS}`,
    'Home, keeps your draft',
  ])('drops "%s"', (heard) => {
    expect(stripScreenWords(heard)).toEqual({ text: '', removed: true });
  });

  it.each([
    'home', 'settings', 'help', 'pause', 'options', 'paused', 'home button', 'go home',
    'read draft', 'check sent', 'read it back', 'done speaking', 'pause or resume', 'choose voice',
    'go home and save my draft', 'save your draft and go home', 'open settings', 'change the voice speed',
    'tell him to double tap to talk to it', 'double tap to talk is broken', 'swipe up or down and you will see',
    'the app returns to the home screen', 'returns to the home screen when you press it',
    'I saved your draft and returned home', 'send it',
  ])('keeps "%s"', (heard) => {
    expect(stripScreenWords(heard)).toEqual({ text: heard, removed: false });
  });

  it.each([
    [`${HOME} check my email`, 'check my email'],
    [`Dear Sam, see you Friday. ${SETTINGS}`, 'Dear Sam, see you Friday.'],
    [`${MAIN} Reply to Sam`, 'Reply to Sam'],
  ])('takes it off the front or the end of "%s"', (heard, left) => {
    expect(stripScreenWords(heard)).toEqual({ text: left, removed: true });
  });

  it('never leaves behind words that send', () => {
    for (const rest of ['send', 'send it', 'send it now', 'resend']) {
      expect(stripScreenWords(`${HOME} ${rest}`).text).toBe('');
    }
  });

  it('knows every phrase the screen uses', () => {
    for (const hint of Object.values(SCREEN.homeHint)) {
      expect(stripScreenWords(`${SCREEN.homeLabel} button ${hint}`).text).toBe('');
    }
    expect(stripScreenWords(`${SCREEN.mainLabelVoiceOver} ${SCREEN.mainHint}`).text).toBe('');
    expect(stripScreenWords(`${SCREEN.settingsLabel} button ${SCREEN.settingsHint}`).text).toBe('');
    expect(stripScreenWords(`${SCREEN.optionsLabel} button ${SCREEN.optionsHint}`).text).toBe('');
  });
});

class Mic {
  private handlers: Record<string, ((e?: any) => void)[]> = {};
  private words = '';
  starts = 0;
  native = {
    addListener: (event: string, fn: (e?: any) => void) => { (this.handlers[event] ??= []).push(fn); },
    start: () => { this.starts += 1; this.words = ''; setTimeout(() => this.emit('start'), 50); },
    stop: () => {
      const words = this.words;
      setTimeout(() => {
        if (words) this.emit('result', result(words, true));
        this.emit('end');
      }, 100);
    },
    abort: () => {},
  };
  emit(event: string, payload?: any) { for (const fn of this.handlers[event] ?? []) fn(payload); }
  hear(words: string) { this.words = words; this.emit('result', result(words, false)); }
}
const result = (transcript: string, isFinal: boolean) => ({ isFinal, results: [{ transcript, confidence: 0.9 }] });

function listen(mode: ListenMode, voiceOverRunning: boolean) {
  const mic = new Mic();
  const listener = new Listener(mic.native, new EchoTracker());
  const out: { result?: ListenResult } = {};
  listener.listen(mode, [], undefined, { voiceOverRunning }).then((r) => { out.result = r; });
  return { mic, listener, out };
}

describe('the microphone under VoiceOver', () => {
  it('VoiceOver reading Home is not something the person said', async () => {
    const { mic, out } = listen('command', true);
    await advance(100);
    mic.hear(HOME);
    await advance(8000);
    expect(out.result).toMatchObject({ kind: 'silence', screenOnly: true });
  });

  it('keeps their words and drops what was read after them', async () => {
    const { mic, out } = listen('dictation', true);
    await advance(100);
    mic.hear(`See you Friday ${SETTINGS}`);
    await advance(12000);
    expect(out.result).toMatchObject({ kind: 'heard', text: 'See you Friday' });
  });

  it('a pause does not keep the read-out words in the draft', async () => {
    const { mic, listener } = listen('dictation', true);
    await advance(100);
    mic.hear(`See you Friday ${HOME}`);
    expect(listener.partial()).toBe('See you Friday');
  });

  it('a call does not keep them either', async () => {
    const { mic, out } = listen('dictation', true);
    await advance(100);
    mic.hear(`See you Friday ${HOME}`);
    mic.emit('error', { error: 'interrupted' });
    await advance(10);
    expect(out.result).toMatchObject({ kind: 'cancelled', text: 'See you Friday' });
  });

  it('does not act on the first two words of a reading while the rest is coming', async () => {
    const { mic, out } = listen('command', true);
    await advance(100);
    mic.hear('home button');
    await advance(1800);
    expect(out.result).toBeUndefined();
    mic.hear(HOME);
    await advance(8000);
    expect(out.result).toMatchObject({ kind: 'silence', screenOnly: true });
  });

  it('changes nothing with VoiceOver off', async () => {
    const { mic, listener, out } = listen('command', false);
    await advance(100);
    mic.hear(HOME);
    expect(listener.partial()).toBe(HOME);
    await advance(8000);
    expect(out.result).toMatchObject({ kind: 'heard', text: HOME });
  });
});

function talk(voiceOver = true) {
  const mic = new Mic();
  const listener = new Listener(mic.native, new EchoTracker());
  const understood: string[] = [];
  const said: string[] = [];
  let silences = 0;
  const turn = (): Turn => ({ say: '', listen: 'command' });
  const deps: ConversationDeps = {
    speaker: { speak: async (t) => { said.push(t); return 'done'; }, stop: () => {} },
    listener,
    cues: { listening: async () => {}, ready: () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
    brain: {
      opener: turn,
      handle: async (text) => { understood.push(text); return turn(); },
      onSilence: () => { silences += 1; return { say: 'Pausing.', then: 'pause' }; },
      hints: () => [],
    },
    isVoiceOverRunning: () => voiceOver,
    keepAwake: { on: () => {}, off: () => {} },
  };
  const convo = new Conversation(deps);
  return { mic, convo, understood, said, silences: () => silences };
}

describe('when VoiceOver is all that was heard', () => {
  it('carries on listening instead of pausing or saying it missed that', async () => {
    const t = talk();
    t.convo.tap();
    await advance(300);
    t.mic.hear(HOME);
    await advance(6000);
    expect(t.silences()).toBe(0);
    expect(t.said).toEqual([]);
    expect(t.convo.state.get().phase).toBe('listening');
    t.mic.hear('check my email');
    await advance(6000);
    expect(t.understood).toEqual(['check my email']);
  });

  it('gives up after a few, so it cannot go round for ever', async () => {
    const t = talk();
    t.convo.tap();
    for (let i = 0; i < 6 && t.silences() === 0; i++) {
      await advance(300);
      t.mic.hear(HOME);
      await advance(6000);
    }
    expect(t.silences()).toBe(1);
    expect(t.mic.starts).toBe(3);
    expect(t.convo.active).toBe(false);
  });

  it.each(['trash it', 'archive that', 'yes'])('asks again before "%s" left over from a reading', async (rest) => {
    const t = talk();
    t.convo.tap();
    await advance(300);
    t.mic.hear(`${HOME} ${rest}`);
    await advance(6000);
    expect(t.understood).toEqual([]);
    expect(t.said.join(' ')).toMatch(/missed part/i);
    t.mic.hear(rest);
    await advance(6000);
    expect(t.understood).toEqual([rest]);
  });
});
