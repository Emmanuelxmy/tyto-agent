// When can Tyto's state change, or stick, without a person who can't see the
// screen being able to know? `it.failing` marks a gap; it starts failing (and
// should become `it`) once fixed. The AI is offline here (fakes), so answers
// to questions are what the phone alone can say.
import type { ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { Conversation } from '../conversation';
import { FakeEmail, INBOX, makeDeps } from './fakes';

const settle = async () => { for (let i = 0; i < 12; i++) await jest.advanceTimersByTimeAsync(0); };

function rig(emails: FakeEmail[] = INBOX.map((e) => ({ ...e, from: e.from.replace('work.com', 'example.com').replace('family.net', 'example.com') })), opts: Parameters<typeof makeDeps>[0] = {}) {
  const made = makeDeps({ emails, people: { sarah: [{ name: 'Sarah Jones', email: 'sarah@example.com', score: 1 }] }, ...opts });
  const a = new Assistant(made.deps);
  const log: string[] = []; // everything heard or felt, in order
  const spoken: string[] = [];
  let voice: ((o: SpeakOutcome) => void) | null = null;
  let mic: ((r: ListenResult) => void) | null = null;
  const say = (t: string) => { spoken.push(t); log.push(t); };
  const convo = new Conversation({
    speaker: {
      speak: (t) => { say(t); return new Promise((r) => { voice = (o) => { voice = null; r(o); }; }); },
      stop: () => voice?.('stopped'),
      cancel: () => voice?.('cancelled'),
      wordsSpoken: () => 0,
    },
    listener: {
      listen: () => new Promise((r) => { mic = (x) => { mic = null; r(x); }; }),
      finish: () => mic?.({ kind: 'silence' }),
      cancel: () => mic?.({ kind: 'cancelled' }),
      partial: () => '',
    },
    cues: {
      listening: async () => { log.push('<listen tone>'); },
      thinking: () => { log.push('<thinking haptic>'); },
      ended: async () => { log.push('<end tone>'); },
      tap: () => { log.push('<tap haptic>'); },
    },
    brain: {
      opener: (r) => a.opener(r), advance: (w) => a.advance(w), onPartial: (t) => a.onPartial(t),
      handle: (t, m) => a.handle(t, m), onSilence: (n) => a.onSilence(n), hints: () => [],
      onSessionEnd: () => a.onSessionEnd(), view: () => a.view(), goHome: (p) => a.goHome(p),
      // Not there yet: lines the loop says itself (mic errors) never reach the brain.
      ...({ onOwnLine: (s: string) => (a as any).onOwnLine?.(s) } as object),
    },
    keepAwake: { on: () => {}, off: () => {} },
  });
  const r = {
    ...made, a, convo, spoken, log,
    last: () => spoken[spoken.length - 1],
    micOpen: () => mic !== null,
    finish: async (o: SpeakOutcome = 'done') => { voice?.(o); await settle(); },
    hear: async (text: string) => { mic?.({ kind: 'heard', text }); await settle(); },
    result: async (x: ListenResult) => { mic?.(x); await settle(); },
    tap: async () => { convo.tap(); await settle(); },
    start: async () => { convo.tap(); await settle(); await r.finish(); },
    // The answer to a question, or '' if nothing was said.
    ask: async (q: string) => {
      if (!r.micOpen()) { await r.tap(); await r.finish(); }
      const n = spoken.length;
      await r.hear(q);
      const answer = spoken.slice(n).join(' ');
      await r.finish();
      return answer;
    },
    async open() {
      await r.start();
      await r.hear('list my email'); await r.finish();
      await r.hear('yes'); await r.finish();
    },
    async review() {
      await r.open();
      await r.hear('reply'); await r.finish();
      await r.hear('I can do Thursday at three'); await r.finish();
    },
  };
  return r;
}

// Holds a Gmail call until released.
function hold<T extends any[], R>(fn: (...a: T) => Promise<R>) {
  let go!: () => void;
  const gate = new Promise<void>((res) => { go = res; });
  return { fn: async (...a: T) => { await gate; return fn(...a); }, go: async () => { go(); await settle(); } };
}


beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

// A send that Gmail takes its time over.
function slowSend(r: ReturnType<typeof rig>) {
  let accept!: () => void;
  r.mail.onSend((m, t) => new Promise<void>((res) => { accept = () => { r.mail.recordServerAccepted(m, t); res(); }; }));
  return async () => { accept(); await settle(); await jest.advanceTimersByTimeAsync(3000); };
}

describe('asking where things stand', () => {
  // They hear "I couldn't work that out" when checking the app is alive.
  it.failing('answers "are you listening"', async () => {
    const r = rig(); await r.open();
    expect(await r.ask('are you listening')).toMatch(/^(yes|i'm (here|listening))/i);
  });

  // Lost their place, they are told Tyto couldn't work it out.
  it.failing('answers "where am I" with an email open', async () => {
    const r = rig(); await r.open();
    expect(await r.ask('where am i')).toMatch(/Sarah/);
  });

  // Lost in a reply, they hear "I didn't follow that".
  it.failing('answers "where am I" in a draft', async () => {
    const r = rig(); await r.review();
    expect(await r.ask('where am i')).toMatch(/Sarah/);
  });

  // They can't confirm the archive happened.
  it.failing('answers "did that work" after an archive', async () => {
    const r = rig(); await r.open();
    await r.hear('archive'); await r.finish();
    expect(await r.ask('did that work')).toMatch(/archived/i);
  });

  it('answers "did that work" truthfully about an unsent draft', async () => {
    const r = rig(); await r.review();
    expect(await r.ask('did that work')).toBe("No, it hasn't been sent.");
  });

  it('answers "what was I saying" by reading the draft', async () => {
    const r = rig(); await r.review();
    expect(await r.ask('what was i saying')).toMatch(/I can do Thursday at three/);
  });

  // "What did you say?" after a microphone error replays the email instead.
  it.failing('repeats the line the loop itself last said', async () => {
    const r = rig(); await r.open();
    await r.result({ kind: 'error', reason: 'audio_route' });
    const error = r.last();
    await r.finish();
    expect(await r.ask('what did you say')).toBe(error);
  });
});

describe('something happened while they were not hearing it', () => {
  // A call swallows "Archived"; on return they are told they're still on that email.
  it.failing('an archive confirmation cut off by a call is said again', async () => {
    const r = rig(); await r.open();
    await r.hear('archive'); await r.finish('interrupted');
    const n = r.spoken.length;
    await r.tap();
    expect(r.spoken.slice(n).join(' ')).toMatch(/archived/i);
  });

  // They tapped while it loaded; their reply was put away and nobody said so.
  it.failing('a draft set aside by a request that was tapped over is mentioned', async () => {
    const r = rig(); await r.review();
    const h = hold(r.deps.mail.unread); r.deps.mail.unread = h.fn;
    await r.hear('check my email');
    await r.tap(); await h.go();
    expect(r.a.view().kind).not.toBe('draft');
    expect(await r.ask('where am i')).toMatch(/draft/i);
  });

  it('a trash that finished under a tap is reported with the next answer', async () => {
    const r = rig(); await r.open();
    await r.hear('delete'); await r.finish();
    const h = hold(r.deps.mail.trash); r.deps.mail.trash = h.fn;
    await r.hear('yes');
    await r.tap(); await h.go();
    expect(await r.ask('did that work')).toMatch(/Sarah Jones's email was moved to the trash/);
  });

  // Told "still sending", left listening, they never hear that it went.
  it.failing('says the outcome when a send finishes after "still sending"', async () => {
    const r = rig(); await r.review();
    const accept = slowSend(r);
    await r.hear('send');
    r.convo.pause(); await settle();
    await r.tap(); await r.finish();
    expect(r.last()).toMatch(/still sending/i);
    const n = r.spoken.length;
    await accept();
    expect(r.spoken.slice(n).join(' ')).toMatch(/sent/i);
  });

  it('a send that finishes while paused is the first thing heard on return', async () => {
    const r = rig(); await r.review();
    const accept = slowSend(r);
    await r.hear('send');
    r.convo.pause(); await settle();
    await accept();
    const n = r.spoken.length;
    await r.tap();
    expect(r.spoken.slice(n).join(' ')).toMatch(/^Sent/);
  });

  // They tap to find out what's going on and feel and hear nothing.
  it.failing('a tap while sending is acknowledged', async () => {
    const r = rig(); await r.review();
    slowSend(r);
    await r.hear('send');
    const n = r.log.length;
    await r.tap();
    expect(r.log.slice(n)).not.toEqual([]);
  });

  it('an unconfirmed send whose warning a call cut off is warned about again', async () => {
    const r = rig(); await r.review();
    r.mail.failSendOnce(new GmailError('network', 0));
    await r.hear('send'); await r.finish('interrupted');
    await r.tap();
    expect(r.last()).toMatch(/may already have sent/);
  });

  it('a readback not confirmed as heard cannot be sent', async () => {
    const r = rig(); await r.review();
    await r.hear('read it back'); await r.finish('uncertain');
    await r.hear('send');
    expect(r.mail.sent).toHaveLength(0);
    expect(r.last()).toMatch(/I can do Thursday at three/);
  });

  it('a call while dictating is silent, and the words are read back on return', async () => {
    const r = rig(); await r.review();
    const n = r.log.length;
    await r.result({ kind: 'cancelled', interrupted: true });
    expect(r.log.slice(n)).toEqual([]);
    await r.tap();
    expect(r.last()).toMatch(/I can do Thursday at three/);
  });
});

describe('waiting', () => {
  it('a slow Gmail is owned up to once, after five seconds, then quiet', async () => {
    const r = rig(); await r.start();
    r.deps.mail.unread = () => new Promise(() => {});
    await r.hear('check my email');
    const n = r.spoken.length;
    await jest.advanceTimersByTimeAsync(4900);
    expect(r.spoken).toHaveLength(n);
    await jest.advanceTimersByTimeAsync(200);
    expect(r.last()).toBe('Still working on it.');
    await r.finish();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(r.spoken).toHaveLength(n + 1);
  });

  it('a microphone that will not open is retried once, then said aloud', async () => {
    const r = rig(); await r.start();
    const n = r.spoken.length;
    await r.result({ kind: 'error', reason: 'other' });
    expect(r.spoken).toHaveLength(n);
    await r.result({ kind: 'error', reason: 'other' });
    expect(r.last()).toBe('Something went wrong with the microphone. Tap to try again.');
  });

  it('two silences after an email end in a spoken pause', async () => {
    const r = rig(); await r.open();
    await r.result({ kind: 'silence' }); await r.finish();
    await r.result({ kind: 'silence' });
    expect(r.last()).toBe("I'll pause here for now.");
    await r.finish();
    expect(r.convo.state.get().paused).toBe(true);
    expect(r.log[r.log.length - 1]).toBe('<end tone>');
  });
});
