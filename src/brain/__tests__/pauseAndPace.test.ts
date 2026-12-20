// Mike's report: Tyto ran on through his email, gave no time to decide, and
// couldn't be paused. The real assistant in the real conversation loop, with a
// voice and a microphone driven by hand.
import type { ListenMode, ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { Conversation } from '../conversation';
import { FakeEmail, INBOX, makeDeps } from './fakes';

const settle = async () => { for (let i = 0; i < 8; i++) await jest.advanceTimersByTimeAsync(0); };

function rig(emails: FakeEmail[] = INBOX, opts: Parameters<typeof makeDeps>[0] = {}) {
  const made = makeDeps({ emails, ...opts });
  const a = new Assistant(made.deps);
  const spoken: string[] = [];
  const modes: ListenMode[] = [];
  const chimes: string[] = [];
  let voice: ((o: SpeakOutcome) => void) | null = null;
  let mic: ((r: ListenResult) => void) | null = null;
  let words = 0;
  let partial = '';
  let released = 0;
  const convo = new Conversation({
    speaker: {
      speak: (t) => { spoken.push(t); words = 0; return new Promise((r) => { voice = (o) => { voice = null; r(o); }; }); },
      stop: () => voice?.('stopped'),
      cancel: () => voice?.('cancelled'),
      wordsSpoken: () => words,
    },
    listener: {
      listen: (mode) => { modes.push(mode); partial = ''; return new Promise((r) => { mic = (x) => { mic = null; r(x); }; }); },
      finish: () => mic?.({ kind: 'silence' }),
      cancel: () => mic?.({ kind: 'cancelled' }),
      partial: () => partial,
    },
    cues: { listening: async () => {}, thinking: () => {}, ended: async () => { chimes.push('end'); }, tap: () => {} },
    brain: {
      opener: (r) => a.opener(r), advance: (wanted) => a.advance(wanted), onPartial: (t) => a.onPartial(t),
      handle: (t, m) => a.handle(t, m), onSilence: (n) => a.onSilence(n), hints: () => [],
      onSessionEnd: () => a.onSessionEnd(), view: () => a.view(),
    },
    keepAwake: { on: () => {}, off: () => {} },
    releaseAudio: () => { released += 1; },
  });
  return {
    ...made, a, convo, spoken, modes, chimes,
    last: () => spoken[spoken.length - 1],
    micOpen: () => mic !== null,
    speaking: () => voice !== null,
    released: () => released,
    finish: async (o: SpeakOutcome = 'done') => { voice?.(o); await settle(); },
    cutAfter: (n: number) => { words = n; },
    hear: async (text: string) => { mic?.({ kind: 'heard', text }); await settle(); },
    result: async (r: ListenResult) => { mic?.(r); await settle(); },
    dictate: (t: string) => { partial = t; },
    tap: async () => { convo.tap(); await settle(); },
    // Opens the first email and leaves it being read.
    async open() {
      convo.tap(); await settle(); await this.finish();
      await this.hear('list my email'); await this.finish();
      await this.hear('yes');
    },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('waiting after each email', () => {
  it('reads one email, then only listens, however long the user takes', async () => {
    const r = rig();
    await r.open();
    expect(r.last()).toMatch(/^From Sarah Jones/);
    await r.finish();
    expect(r.micOpen()).toBe(true);
    const count = r.spoken.length;
    await jest.advanceTimersByTimeAsync(120_000);
    expect(r.spoken).toHaveLength(count);
    expect(r.a.view().from).toBe('Sarah Jones');
  });

  it('allows extra thinking time once there is mail to decide about', async () => {
    const r = rig();
    await r.open();
    await r.finish();
    expect(r.modes).toEqual(['command', 'decision', 'decision']);
  });

  it('silence never moves on: it goes quiet without nagging and keeps the place', async () => {
    const r = rig();
    await r.open(); await r.finish();
    const spokenBefore = r.spoken.length;
    await r.result({ kind: 'silence' });
    // No nagging speech on silence; one quiet end cue and paused with place kept.
    expect(r.spoken).toHaveLength(spokenBefore);
    expect(r.chimes).toEqual(['end']);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: true });
    expect(r.spoken.some((s) => /Alex/.test(s) && /^From/.test(s))).toBe(false);
    await r.tap();
    expect(r.last()).toBe("You're on the email from Sarah Jones, Coffee Thursday?. What would you like to do?");
  });
});

describe('non-stop reading only when asked', () => {
  it('"read them all" goes through the list without the mic, then stops', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('read them all');
    expect(r.last()).toMatch(/^I'll read them one after another\. Tap the screen to stop\. From Sarah Jones/);
    await r.finish();
    expect(r.micOpen()).toBe(false);
    await jest.advanceTimersByTimeAsync(1600);
    expect(r.last()).toMatch(/^From Alex/);
    await r.finish(); await jest.advanceTimersByTimeAsync(1600);
    expect(r.last()).toMatch(/^From Mom/);
    await r.finish(); await jest.advanceTimersByTimeAsync(1600);
    expect(r.last()).toMatch(/last unread email/);
    await r.finish();
    expect(r.micOpen()).toBe(true);
    expect(r.mail.actions).toEqual(['read:a', 'read:b', 'read:c']);
  });

  it('a tap during an email ends it and listens, still on that email', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('read them all');
    await r.tap();
    expect(r.micOpen()).toBe(true);
    await r.hear('reply');
    expect(r.last()).toMatch(/^Replying to Sarah Jones/);
  });

  it('a tap in the gap between emails keeps the one just read, so "reply" answers the right person', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('read them all'); await r.finish();
    await jest.advanceTimersByTimeAsync(500);
    await r.tap();
    await jest.advanceTimersByTimeAsync(2000);
    expect(r.micOpen()).toBe(true);
    await r.hear('reply');
    expect(r.last()).toMatch(/^Replying to Sarah Jones/);
  });

  it('a pause ends it: coming back reads one email and waits', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('read them all');
    r.convo.pause(); await settle();
    await r.tap();
    expect(r.last()).toMatch(/^Back to the email from Sarah/);
    await r.finish(); await jest.advanceTimersByTimeAsync(5000);
    expect(r.micOpen()).toBe(true);
  });

  it('a failed fetch stops with the reason instead of skipping on', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('read them all');
    r.deps.mail.message = async () => { throw new GmailError('network', 0); };
    await r.finish(); await jest.advanceTimersByTimeAsync(1600);
    expect(r.last()).toMatch(/can't reach Gmail/);
    await r.finish();
    expect(r.micOpen()).toBe(true);
  });
});

describe('pausing', () => {
  const story: FakeEmail = {
    id: 's', from: 'Maya Chen <maya@studio.example>', subject: 'Visit', minutesAgo: 5,
    body: 'The first door is locked. The second door is open. The third door is blue.',
  };

  it('stops the voice, leaves the mic shut, hands back the audio, and stays that way', async () => {
    const r = rig([story]);
    await r.open();
    expect(r.convo.pause()).toBe(true);
    await settle();
    expect([r.speaking(), r.micOpen()]).toEqual([false, false]);
    expect(r.released()).toBe(1);
    expect(r.chimes).toEqual(['end']);
    const { length } = r.spoken;
    await jest.advanceTimersByTimeAsync(600_000);
    expect(r.spoken).toHaveLength(length);
    expect([r.speaking(), r.micOpen()]).toEqual([false, false]);
    expect(r.mail.actions).toEqual([]); // not finished, so still unread
  });

  it('picks up at the sentence that was cut off', async () => {
    const r = rig([story]);
    await r.open();
    // "From Maya Chen, 5 minutes ago. Subject: Visit." is 8 words; stop 2 words into sentence two.
    expect(r.last()).toMatch(/^From Maya Chen, 5 minutes ago\. Subject: Visit\. The first/);
    r.cutAfter(8 + 5 + 2);
    r.convo.pause(); await settle();
    await r.tap();
    expect(r.last()).toMatch(/^Back to the email from Maya Chen\. The second door is open\. The third door is blue\./);
    // Paused again: the place is counted from the new starting point.
    r.cutAfter(7 + 5 + 1);
    r.convo.pause(); await settle();
    await r.tap();
    expect(r.last()).toMatch(/^Back to the email from Maya Chen\. The third door is blue\./);
    await r.finish();
    expect(r.mail.actions).toEqual(['read:s']);
  });

  it('works while listening, and what was half heard does nothing', async () => {
    const r = rig();
    await r.open(); await r.finish();
    r.dictate('delete');
    r.convo.pause(); await settle();
    expect(r.micOpen()).toBe(false);
    expect(r.mail.actions).toEqual(['read:a']);
    expect(r.convo.state.get().paused).toBe(true);
  });

  it('works while waiting for Gmail: nothing is spoken when the answer arrives', async () => {
    const r = rig();
    await r.open(); await r.finish();
    let deliver = () => {};
    const real = r.deps.mail.message;
    r.deps.mail.message = (id) => new Promise((res) => { deliver = () => res(real(id)); });
    await r.hear('next');
    r.convo.pause(); await settle();
    const { length } = r.spoken;
    deliver(); await settle();
    expect(r.spoken).toHaveLength(length);
    // It was opened but never heard, so it is read from the top, with its sender.
    await r.tap();
    expect(r.last()).toMatch(/^From Alex/);
  });

  it.each(['pause', 'Pause.', 'hold on', 'stop', 'stop listening', 'just a minute'])('"%s" pauses quietly by voice', async (said) => {
    const r = rig();
    await r.open(); await r.finish();
    const spokenBefore = r.spoken.length;
    await r.hear(said);
    // Remains quiet when paused by voice (no repeated spoken instructions).
    expect(r.spoken).toHaveLength(spokenBefore);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: true });
    expect(r.micOpen()).toBe(false);
  });

  it('keeps a pending question across "pause", except "erase everything?"', async () => {
    const r = rig();
    r.convo.tap(); await settle(); await r.finish();
    await r.hear('check my email'); await r.finish();
    await r.hear('pause'); await r.finish();
    await r.tap(); await r.finish();
    await r.hear('yes');
    expect(r.last()).toMatch(/^From Sarah/);
    await r.finish();
    await r.hear('delete my data'); await r.finish();
    r.convo.pause(); await settle();
    await r.tap(); await r.finish();
    await r.hear('yes');
    await r.finish();
    expect(r.account.wiped).toBe(false);
  });

  it('"resume" stays on the open email where "next" would move on', async () => {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('resume');
    expect(r.last()).toMatch(/^You're on the email from Sarah Jones.*heard all of it/);
  });
});

describe('calls and other interruptions', () => {
  it('never opens the mic, chimes or talks after iOS freezes the voice', async () => {
    const r = rig();
    await r.open();
    await r.finish('interrupted');
    await jest.advanceTimersByTimeAsync(60_000);
    expect([r.speaking(), r.micOpen(), r.chimes.length]).toEqual([false, false, 0]);
    expect(r.convo.state.get().paused).toBe(true);
    await r.tap();
    expect(r.last()).toMatch(/^Back to the email from Sarah/);
  });

  it('keeps words dictated before a call, reads them back, and sends nothing', async () => {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('reply'); await r.finish();
    await r.result({ kind: 'cancelled', interrupted: true, text: 'the side door is' });
    expect(r.chimes).toEqual([]);
    await r.tap();
    expect(r.last()).toMatch(/So far you said: the side door is\. Say the rest/);
    await r.finish();
    await r.hear('locked after five');
    expect(r.last()).toMatch(/Polished: the side door is locked after five/);
    expect(r.mail.sent).toHaveLength(0);
  });

  it('keeps half a dictation when the user pauses, and "that\'s all" uses it as it is', async () => {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('reply'); await r.finish();
    r.dictate('see you at four');
    r.convo.pause(); await settle();
    await r.tap(); await r.finish();
    await r.hear("that's all");
    expect(r.last()).toMatch(/Polished: see you at four Send it/);
  });

  it('"cancel" after coming back throws the kept words away', async () => {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('reply'); await r.finish();
    r.dictate('see you at four');
    r.convo.pause(); await settle();
    await r.tap(); await r.finish();
    await r.hear('cancel');
    expect(r.a.view().draft).toBeUndefined();
    await r.finish();
    await r.hear('reply'); await r.finish();
    await r.hear('no thanks');
    expect(r.last()).toMatch(/Polished: no thanks Send it/);
    expect(r.mail.sent).toHaveLength(0);
  });

  it('"pause" while dictating pauses quietly instead of becoming the message', async () => {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('reply'); await r.finish();
    const spokenBefore = r.spoken.length;
    await r.hear('pause');
    expect(r.spoken).toHaveLength(spokenBefore);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: true });
    expect(r.a.view().draft).toMatchObject({ stage: 'dictating', body: '' });
  });
});

describe('sending and pausing', () => {
  async function ready() {
    const r = rig();
    await r.open(); await r.finish();
    await r.hear('reply'); await r.finish();
    await r.hear('see you there'); await r.finish();
    return r;
  }

  it('a pause after the readback means it must be read again before "send" works', async () => {
    const r = await ready();
    r.convo.pause(); await settle();
    await r.tap();
    expect(r.last()).toMatch(/^You have a draft to Sarah/);
    await r.tap(); // cut the readback short
    await r.hear('send');
    expect(r.mail.sent).toHaveLength(0);
  });

  it('paused while Gmail is accepting: the receipt is the first thing said on return', async () => {
    const r = await ready();
    let accept = () => {};
    r.mail.onSend((msg, thread) => new Promise((res) => { accept = () => { r.mail.recordServerAccepted(msg, thread); res(); }; }));
    await r.hear('send');
    r.convo.pause(); await settle();
    accept(); await settle();
    await r.tap();
    expect(r.last()).toMatch(/^Sent your reply to Sarah/);
    await r.finish();
    expect(r.mail.sent).toHaveLength(1);
    r.convo.pause(); await settle(); await r.tap();
    expect(r.last()).not.toMatch(/^Sent/);
  });
});

it('says it is still working when Gmail is slow, once', async () => {
  const r = rig();
  await r.open(); await r.finish();
  const real = r.deps.mail.message;
  r.deps.mail.message = async (id) => { await new Promise((res) => setTimeout(res, 11_000)); return real(id); };
  await r.hear('next');
  await jest.advanceTimersByTimeAsync(5100);
  expect(r.last()).toBe('Still working on it.');
  await jest.advanceTimersByTimeAsync(6000);
  expect(r.last()).toMatch(/^From Alex/);
  expect(r.spoken.filter((s) => s === 'Still working on it.')).toHaveLength(1);
});

it('a tap while the next email is loading stops there, still on the one just read', async () => {
  const r = rig();
  r.convo.tap(); await settle(); await r.finish();
  await r.hear('read them all');
  let deliver = () => {};
  const real = r.deps.mail.message;
  r.deps.mail.message = (id) => new Promise((res) => { deliver = () => res(real(id)); });
  await r.finish(); await jest.advanceTimersByTimeAsync(1600);
  await r.tap();
  deliver(); await settle();
  expect(r.micOpen()).toBe(true);
  await r.hear('reply');
  expect(r.last()).toMatch(/^Replying to Sarah Jones/);
});

it('a question in the middle of reading them all, then "keep going", carries on; a pause does not', async () => {
  const r = rig();
  r.convo.tap(); await settle(); await r.finish();
  await r.hear('read them all');
  await r.tap();
  await r.hear('who is it from');
  expect(r.last()).toMatch(/sarah@example\.com/);
  await r.finish();
  await r.hear('keep going');
  await r.finish(); await jest.advanceTimersByTimeAsync(1600);
  expect(r.last()).toMatch(/^From Alex/);
});
