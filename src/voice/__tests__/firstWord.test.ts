// Where the first word can vanish between the iPhone's microphone and the
// transcript. The phone here is a fake that follows expo-speech-recognition's
// Swift: a word reaches the recognizer only if the audio engine was running
// while it was said, and the engine is rebuilt on every route change without
// the app being told. When a real iPhone does these things still needs a phone.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { Conversation, type ConversationDeps } from '../../brain/conversation';
import { Assistant } from '../../brain/assistant';
import { makeDeps, NOW } from '../../brain/__tests__/fakes';
import type { Turn } from '../../brain/types';
import { EchoTracker } from '../echoFilter';
import { Listener, type ListenMode } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

const ROOM = 0.4;
const VOICE = 6;
const SILENT = -2;
const WORD_MS = 300;
const ASK_AGAIN = /missed part/i;

class FakePhone {
  room = ROOM;
  openMs = 300;          // start() to a running engine
  deadLinkMs = 0;        // Bluetooth: running, but only silence arrives at first
  rebuildAfter?: number; // every time the engine opens, it is rebuilt this much later
  dropReadings = false;  // the app's main thread is stuck: readings queue up
  starts = 0;
  private handlers: Record<string, ((e?: any) => void)[]> = {};
  private words: { text: string; from: number; to: number }[] = [];
  private task = 0;
  private on = false;
  private liveFrom = Infinity;
  private heard: string[] = [];
  private queued: number[] = [];

  native = {
    addListener: (event: string, fn: (e?: any) => void) => { (this.handlers[event] ??= []).push(fn); },
    start: () => this.start(),
    stop: () => this.stop(),
    abort: () => { this.close(); setTimeout(() => { this.emit('error', { error: 'aborted' }); this.emit('end'); }, 1); },
  };

  emit(event: string, payload?: any) { for (const fn of this.handlers[event] ?? []) fn(payload); }

  private start() {
    this.close();
    const task = this.task;
    this.starts += 1;
    setTimeout(() => {
      if (task !== this.task) return;
      this.on = true;
      this.liveFrom = Date.now() + this.deadLinkMs;
      this.emit('start');
      if (this.rebuildAfter !== undefined) setTimeout(() => { if (task === this.task) this.rebuildEngine(270); }, this.rebuildAfter);
      const meter = () => {
        if (task !== this.task) return;
        if (this.on) this.read();
        setTimeout(meter, 100);
      };
      setTimeout(meter, 100);
    }, this.openMs);
  }

  private read() {
    const now = Date.now();
    const talking = this.words.some((w) => w.from < now && w.to > now - 100);
    const value = now <= this.liveFrom ? SILENT : talking ? VOICE : this.room;
    if (this.dropReadings) { this.queued.push(value); return; }
    for (const v of this.queued.splice(0)) this.emit('volumechange', { value: v });
    this.emit('volumechange', { value });
  }

  private close() { this.task += 1; this.on = false; this.heard = []; this.queued = []; }

  private stop() {
    const words = this.heard;
    this.close();
    setTimeout(() => {
      if (words.length) this.emit('result', this.result(words, true));
      else this.emit('error', { error: 'no-speech' });
      this.emit('end');
    }, 250);
  }

  private result(words: string[], isFinal: boolean) {
    return { isFinal, results: [{ transcript: words.join(' '), confidence: 0.9 }] };
  }

  // Someone says this, starting now.
  say(sentence: string) {
    let at = Date.now();
    for (const text of sentence.split(' ')) {
      const word = { text, from: at, to: at + WORD_MS };
      at = word.to;
      this.words.push(word);
      let whole = this.on && word.from >= this.liveFrom;
      let task = this.task;
      setTimeout(() => { whole = this.on && Date.now() >= this.liveFrom; task = this.task; }, word.from - Date.now());
      const check = setInterval(() => { if (!this.on || task !== this.task) whole = false; }, 20);
      setTimeout(() => {
        clearInterval(check);
        if (!whole || task !== this.task) return;
        this.heard.push(text);
        const soFar = [...this.heard];
        setTimeout(() => { if (task === this.task) this.emit('result', this.result(soFar, false)); }, 250);
      }, word.to - Date.now());
    }
  }

  // The library stops the engine, builds another and says nothing.
  rebuildEngine(ms: number) {
    this.on = false;
    const task = this.task;
    setTimeout(() => { if (task === this.task) this.on = true; }, ms);
  }

  killEngine() { this.on = false; }
  // iOS ends the recognition by itself.
  closeTask() { this.close(); this.emit('end'); }
}

function setup(opts: { mode?: ListenMode; opener?: string; voiceOver?: boolean; brain?: ConversationDeps['brain'] } = {}) {
  const phone = new FakePhone();
  const echo = new EchoTracker();
  const listener = new Listener(phone.native, echo);
  const log = { tones: [] as number[], hapticOnly: 0, understood: [] as string[], said: [] as string[], silences: 0 };
  let stopSpeech: (() => void) | undefined;
  const turn = (): Turn => ({ say: 'Okay.', listen: opts.mode ?? 'command' });
  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => new Promise((resolve) => {
        log.said.push(text);
        echo.markSpeechStart(text);
        const done = (o: 'done' | 'stopped') => { clearTimeout(timer); echo.markSpeechEnd(text); resolve(o); };
        const timer = setTimeout(() => done('done'), 1000);
        stopSpeech = () => done('stopped');
      }),
      stop: () => stopSpeech?.(),
    },
    listener,
    cues: {
      listening: async () => {},
      ready: () => { log.tones.push(Date.now()); },
      interruptListen: () => { log.hapticOnly += 1; },
      thinking: () => {}, ended: async () => {}, tap: () => {},
    },
    brain: opts.brain ?? {
      opener: () => ({ ...turn(), say: opts.opener ?? 'Archive it, or next?' }),
      handle: async (text) => { log.understood.push(text); return turn(); },
      onSilence: () => { log.silences += 1; return turn(); },
      hints: () => [],
    },
    isVoiceOverRunning: () => !!opts.voiceOver,
    keepAwake: { on: () => {}, off: () => {} },
  };
  const convo = new Conversation(deps);
  const untilTone = async (n = 1) => { for (let i = 0; i < 400 && log.tones.length < n; i++) await advance(20); expect(log.tones).toHaveLength(n); };
  return { phone, convo, log, untilTone };
}

describe('talking over the tone', () => {
  it.each([0, 60, 150, 300])('keeps the first word when it starts %ims after the tone', async (ms) => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    await advance(ms);
    phone.say("don't archive that");
    await advance(6000);
    expect(log.understood).toEqual(["don't archive that"]);
  });
});

describe('after a tap cuts Tyto off', () => {
  // iOS mutes haptics while an app uses the microphone, so a haptic alone
  // told nobody that it was open.
  it('the microphone being open is something you can hear', async () => {
    const { convo, log, untilTone } = setup({ voiceOver: true });
    convo.tap();
    await advance(400);
    convo.tap();
    await untilTone();
    expect(log.hapticOnly).toBe(0);
  });
});

describe('the audio engine is rebuilt just after the tone (Bluetooth, route changes)', () => {
  it('never acts on what is left of a sentence that lost its start', async () => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    phone.say("don't archive that");
    await advance(20);
    phone.rebuildEngine(270); // just "don't"
    await advance(7000);
    expect(log.understood).toEqual([]);
    expect(log.said.at(-1)).toMatch(ASK_AGAIN);
    phone.say("don't archive that");
    await advance(6000);
    expect(log.understood).toEqual(["don't archive that"]);
  });

  it('gives the tone again when the whole answer fell into the gap', async () => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    phone.say('next');
    await advance(20);
    phone.rebuildEngine(700);
    await advance(1200);
    expect(log.tones).toHaveLength(2);
    phone.say('next');
    await advance(4000);
    expect(log.understood).toEqual(['next']);
  });

  it('opens the microphone again, with a tone, when it never comes back', async () => {
    const { phone, convo, log, untilTone } = setup({ mode: 'decision' });
    convo.tap();
    await untilTone();
    phone.killEngine();
    await advance(3500);
    expect(log.tones).toHaveLength(2);
    phone.say('next');
    await advance(4000);
    expect(log.understood).toEqual(['next']);
    expect(log.silences).toBe(0);
  });

  it.each([200, 300, 500, 800])('does not mistake a phone busy for %ims for a gap', async (ms) => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    phone.dropReadings = true; // readings are late, but no sound was missed
    await advance(ms);
    phone.dropReadings = false;
    await advance(600);
    expect(log.tones).toHaveLength(1);
    phone.say('archive that');
    await advance(6000);
    expect(log.understood).toEqual(['archive that']);
  });

  it.each([150, 250, 600, 1100])('that rebuilds %ims after opening every time: the tone learns to wait for it', async (ms) => {
    const { phone, convo, log, untilTone } = setup();
    phone.rebuildAfter = ms;
    convo.tap();
    await advance(3500);
    const first = log.tones.length;
    phone.say('next');
    for (let i = 0; i < 400 && log.tones.length === first; i++) await advance(20);
    // From here on: one tone, and a sentence begun with it is whole.
    phone.say("don't archive that");
    await advance(1400);
    expect(log.tones).toHaveLength(first + 1);
    await advance(5000);
    expect(log.understood).toEqual(['next', "don't archive that"]);
  });
});

it('a dropout that happens once does not slow every later turn down', async () => {
  const { phone, convo, log, untilTone } = setup();
  convo.tap();
  await untilTone();
  await advance(900);
  phone.rebuildEngine(400); // headphones going on
  await untilTone(2);
  const waits: number[] = [];
  for (let turn = 3; turn <= 5; turn++) {
    phone.say('next');
    const starts = phone.starts;
    while (phone.starts === starts) await advance(20);
    const asked = Date.now();
    while (log.tones.length < turn) await advance(20);
    waits.push(log.tones[turn - 1] - asked);
  }
  expect(waits[0]).toBeGreaterThan(1000);
  expect(waits[1]).toBeLessThan(700);
  expect(waits[2]).toBeLessThan(700);
});

describe('iOS closes the microphone by itself after the tone', () => {
  it('gives the tone again for the one that replaces it', async () => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    await advance(200);
    phone.closeTask();
    await untilTone(2);
    phone.say('next');
    await advance(4000);
    expect(log.understood).toEqual(['next']);
  });
});

describe('a Bluetooth microphone that starts out silent', () => {
  it('gets its tone when sound arrives, once a room is known not to be silent', async () => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    await advance(1500);
    phone.say('next');
    await advance(3000);
    expect(log.understood).toEqual(['next']);
    phone.deadLinkMs = 1500;
    const before = Date.now();
    await untilTone(2);
    phone.say('previous');
    await advance(4000);
    expect(Date.now()).toBeGreaterThan(before);
    expect(log.understood).toEqual(['next', 'previous']);
  });

  it('still gets a tone in the end if the room really is silent', async () => {
    const { phone, convo, log, untilTone } = setup();
    convo.tap();
    await untilTone();
    await advance(1500);
    phone.say('next');
    phone.room = SILENT;
    await advance(9000);
    expect(log.tones.length).toBeGreaterThanOrEqual(2);
  });
});

describe('talking before the microphone is open', () => {
  // Starts `early` ms before the engine runs, so the first word is cut off.
  const talkEarly = async (s: ReturnType<typeof setup>, sentence: string, early = 200) => {
    s.convo.tap();
    await advance(1000); // Tyto speaks
    await advance(s.phone.openMs - early);
    s.phone.say(sentence);
    await advance(6000);
  };

  it.each(["don't send it", "don't archive that", "don't delete it", 'never mind send that one later'])('asks again rather than act on the rest of "%s"', async (sentence) => {
    const s = setup();
    await talkEarly(s, sentence);
    expect(s.log.understood).toEqual([]);
    expect(s.log.said.at(-1)).toMatch(ASK_AGAIN);
  });

  it('asks once, then takes them at their word', async () => {
    const s = setup();
    await talkEarly(s, 'please archive that');
    await advance(3000);
    expect(s.log.said.filter((t) => ASK_AGAIN.test(t))).toHaveLength(1);
    const asked = s.log.tones.length;
    await s.untilTone(asked);
    s.phone.say('archive that');
    await advance(6000);
    expect(s.log.understood).toEqual(['archive that']);
  });

  it('does not ask when the words left can do no harm', async () => {
    const s = setup();
    await talkEarly(s, 'okay next');
    expect(s.log.understood).toEqual(['next']);
  });

  it('does not ask in a steadily noisy room', async () => {
    const s = setup();
    s.phone.room = 3.5;
    s.convo.tap();
    await s.untilTone();
    await advance(200);
    s.phone.say('archive that');
    await advance(9000);
    expect(s.log.understood).toEqual(['archive that']);
  });

  it('does not ask when they waited for the tone', async () => {
    const s = setup();
    s.convo.tap();
    await s.untilTone();
    s.phone.say('archive that');
    await advance(6000);
    expect(s.log.understood).toEqual(['archive that']);
  });
});

describe('with the real assistant and a draft that has just been read out', () => {
  async function drafted(): Promise<ReturnType<typeof setup> & { sent: unknown[] }> {
    jest.setSystemTime(NOW); // one clock for the phone and the assistant
    const fake = makeDeps({
      emails: [{ id: 'sam-1', from: 'Sam Lee <sam@work.example>', subject: 'Lunch', minutesAgo: 5, body: 'Are you free for lunch on Friday?' }],
      ai: { draftEmail: async ({ dictation }) => ({ subject: 'Re: Lunch', body: dictation }) },
    });
    const a = new Assistant({ ...fake.deps, now: () => Date.now() });
    const s = setup({
      brain: {
        opener: (r) => a.opener(r), advance: (w) => a.advance(w), handle: (t, m) => a.handle(t, m),
        onSilence: (n) => a.onSilence(n), hints: () => a.hints(), onPartial: (t) => a.onPartial(t),
      },
    });
    const answer = async (text: string) => {
      const tones = s.log.tones.length;
      s.phone.say(text);
      for (let i = 0; i < 900 && s.log.tones.length === tones; i++) await advance(20);
    };
    s.convo.tap();
    await s.untilTone();
    await answer('read the newest one');
    await answer('reply Friday works for me');
    expect(s.log.said.at(-1)).toMatch(/Friday works for me.*send it/i);
    return { ...s, sent: fake.mail.sent };
  }
  // Another tap: the readback is over, and the next words start before the mic does.
  const nextTurnEarly = async (s: Awaited<ReturnType<typeof drafted>>, sentence: string) => {
    s.phone.say('read it back');
    const starts = s.phone.starts;
    const spoken = s.log.said.length;
    while (s.phone.starts === starts) await advance(10);
    expect(s.log.said.slice(spoken).join(' ')).toMatch(/Friday works for me/i);
    await advance(s.phone.openMs - 200);
    s.phone.say(sentence);
    await advance(6000);
  };

  it('"don\'t send it" with its start missing does not send', async () => {
    const s = await drafted();
    await nextTurnEarly(s, "don't send it");
    expect(s.log.said.at(-1)).toMatch(ASK_AGAIN);
    expect(s.sent).toHaveLength(0);
  });

  it('"send it" said after the tone sends without being asked twice', async () => {
    const s = await drafted();
    s.phone.say('send it');
    await advance(8000);
    expect(s.sent).toHaveLength(1);
    expect(s.log.said.join(' ')).not.toMatch(ASK_AGAIN);
  });

  it('a "send it" that is asked for again still sends, once', async () => {
    const s = await drafted();
    await nextTurnEarly(s, 'please send it');
    expect(s.sent).toHaveLength(0);
    s.phone.say('send it');
    await advance(8000);
    expect(s.sent).toHaveLength(1);
  });
});
