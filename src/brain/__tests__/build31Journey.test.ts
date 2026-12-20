// Build 31: the sample journey from the brief, end to end through the real
// Assistant, Conversation and SendSignal, with synthetic mail only. Every
// outcome counts three things separately: mock send requests, spoken
// receipts ("Sent …") and success haptics.
import { GmailError } from '../../gmail/api';
import type { OutgoingMessage } from '../../gmail/mime';
import type { ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { screenModel } from '../../ui/screenModel';
import { Assistant } from '../assistant';
import { Conversation, ConversationDeps } from '../conversation';
import { SendSignal } from '../sendSignal';
import { makeDeps } from './fakes';

const MAYA = {
  id: 'maya1',
  from: 'Maya Chen <maya.chen@studio.example>',
  subject: 'Studio visit',
  body: 'The side door is locked. Meet me at the front desk at four.',
  minutesAgo: 12,
};
// A second Maya with a different address, in contacts.
const OTHER_MAYA = { name: 'Maya Chen', email: 'maya@otherplace.example', score: 4 };

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = async (n = 40) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

type SendBehaviour = (msg: OutgoingMessage, threadId: string | undefined, record: (m: OutgoingMessage, t?: string) => void) => Promise<void>;

function journey(opts: { send?: SendBehaviour; speak?: (text: string) => SpeakOutcome } = {}) {
  const fake = makeDeps({
    emails: [MAYA],
    people: { maya: [OTHER_MAYA] },
    ai: {
      draftEmail: async ({ dictation }) => ({ subject: 'Re: Studio visit', body: dictation.charAt(0).toUpperCase() + dictation.slice(1) + '.' }),
      reviseEmail: async (draft) => ({ subject: draft.subject, body: draft.body.replace('four', 'five') }),
    },
  });
  let requests = 0;
  fake.mail.onSend(async (msg, threadId) => {
    requests++;
    const behaviour: SendBehaviour = opts.send ?? (async (m, t, record) => record(m, t));
    await behaviour(msg, threadId, fake.mail.recordServerAccepted);
  });

  const haptics = { begin: 0, pulse: 0, success: 0, attention: 0 };
  const pulses: (() => void)[] = [];
  const signal = new SendSignal(
    {
      begin: () => haptics.begin++,
      pulse: () => haptics.pulse++,
      success: () => haptics.success++,
      attention: () => haptics.attention++,
    },
    () => Date.now(),
    { set: (fn) => { pulses.push(fn); return fn; }, clear: (fn: any) => { const i = pulses.indexOf(fn); if (i >= 0) pulses.splice(i, 1); } },
  );
  let assistant = new Assistant({ ...fake.deps, onSendEvent: signal.newScope() });

  const spoken: string[] = [];
  const said: string[] = [];
  let waiting: ((r: ListenResult) => void) | null = null;
  const deps: ConversationDeps = {
    speaker: {
      speak: async (text) => { spoken.push(text); return opts.speak?.(text) ?? 'done'; },
      stop: () => {},
      cancel: () => {},
    },
    listener: {
      listen: (_mode, _hints, onReady) => new Promise((r) => { waiting = r; onReady?.(); }),
      finish: () => { waiting?.({ kind: 'silence' }); waiting = null; },
      cancel: () => { waiting?.({ kind: 'cancelled' }); waiting = null; },
    },
    cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
    brain: {
      opener: () => assistant.opener(),
      handle: (t, m) => assistant.handle(t, m),
      onSilence: (n) => assistant.onSilence(n),
      hints: () => assistant.hints(),
      onSessionEnd: () => assistant.onSessionEnd(),
      view: () => assistant.view(),
      onCommand: () => signal.acknowledge(),
    },
    keepAwake: { on: () => {}, off: () => {} },
  };
  const convo = new Conversation(deps);

  const say = async (text: string, extra: Partial<Extract<ListenResult, { kind: 'heard' }>> = {}) => {
    await flush();
    if (!waiting) throw new Error(`Not listening when the user said "${text}". Spoken so far:\n${spoken.join('\n')}`);
    said.push(text);
    const w = waiting;
    waiting = null;
    w({ kind: 'heard', text, ...extra });
    await flush();
  };

  const screen = (now = Date.now()) => {
    const s = convo.state.get();
    return screenModel({ phase: s.phase, micReady: s.micReady, task: s.task, send: signal.store.get(), now, voiceOver: false, line: '', heard: s.heard });
  };
  const receipts = () => spoken.filter((x) => /^Sent\b/.test(x)).length;

  // Up to a completed readback of "I'll be there at five".
  const toReview = async () => {
    convo.start();
    await say('check my email');
    // However the inbox is introduced, ask for the message itself.
    if (!/Studio visit/.test(spoken[spoken.length - 1]) || !/side door/.test(spoken.join(' '))) await say('read it');
    expect(spoken.join(' ')).toMatch(/The side door is locked/);
    await say('reply');
    await say('I’ll be there at four');
    await say('change it');
    await say('change four to five');
    expect(spoken[spoken.length - 1]).toMatch(/five/);
  };

  return {
    convo, signal, haptics, spoken, said, say, screen, receipts, toReview, fake, pulses,
    get requests() { return requests; },
    newAccount: () => { assistant = new Assistant({ ...fake.deps, onSendEvent: signal.newScope() }); },
    assistant: () => assistant,
  };
}

describe('Build 31 journey (synthetic inbox)', () => {
  it('draft shows the exact address while the second Maya exists', async () => {
    const j = journey();
    await j.toReview();
    const m = j.screen();
    expect(m.heading).toBe('Ready to send');
    expect(j.convo.state.get().task.draft?.address).toBe('maya.chen@studio.example');
    expect(j.convo.state.get().task.draft?.body).toMatch(/five/);
  });

  it('immediate acceptance: one request, one spoken receipt, one success haptic', async () => {
    const j = journey();
    await j.toReview();
    await j.say('send');
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(1);
    expect(j.haptics.success).toBe(1);
    expect(j.haptics.attention).toBe(0);
    const m = j.screen();
    expect([m.tone, m.heading, m.detail]).toEqual(['receipt', 'Sent', 'To Maya Chen']);
    if (process.env.SHOW_TRANSCRIPT) console.log(j.said.map((x, i) => `USER: ${x}`).join('\n') + '\n---\n' + j.spoken.map((x) => `TYTO: ${x}`).join('\n'));
    // The listening state shows separately, once ready.
    expect(m.state).toBe('Listening');
    // The receipt holds until the next deliberate command.
    await j.say('goodbye');
    expect(j.screen().tone).toBe('paper');
    expect(j.haptics.success).toBe(1);
  });

  it('5-second acceptance: "Still sending", taps ignored, then exactly one of each', async () => {
    const gate = deferred();
    const j = journey({ send: async (m, t, record) => { await gate.promise; record(m, t); } });
    await j.toReview();
    await j.say('send');
    const pendingAt = j.signal.store.get()!.pendingSince;
    expect(j.screen(pendingAt + 100).heading).toBe('Sending to Maya Chen');
    expect(j.screen(pendingAt + 100).live).toBe(false);
    expect(j.screen(pendingAt + 3000).detail).toBe('Still sending');
    // Duplicate activation while in flight: taps and a late duplicate "send".
    j.convo.tap(); j.convo.tap(); j.convo.tap();
    const dup = await j.assistant().handle('send');
    expect(dup.say).toMatch(/still sending/i);
    // One firmer pulse at most, never a loop.
    j.pulses.splice(0).forEach((f) => f());
    j.pulses.splice(0).forEach((f) => f());
    expect(j.haptics.pulse).toBeLessThanOrEqual(1);
    gate.resolve();
    await flush();
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(1);
    expect(j.haptics.success).toBe(1);
  });

  it('rejection: one request, no receipt, no success, draft kept', async () => {
    const j = journey({ send: async () => { throw new GmailError('bad_request', 400); } });
    await j.toReview();
    await j.say('send');
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(0);
    expect(j.haptics.success).toBe(0);
    expect(j.haptics.attention).toBe(1);
    const m = j.screen();
    expect([m.heading, m.detail]).toEqual(['Not sent', 'Your draft is still here']);
    // Never automatically resent.
    await flush(80);
    expect(j.requests).toBe(1);
  });

  it('lost response after acceptance: unknown, one request, zero success signals', async () => {
    const j = journey({ send: async (m, t, record) => { record(m, t); throw new GmailError('network', 0); } });
    await j.toReview();
    await j.say('send');
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(0);
    expect(j.haptics.success).toBe(0);
    expect(j.haptics.attention).toBe(1);
    expect(j.spoken[j.spoken.length - 1]).toMatch(/can't tell if that sent/i);
    const m = j.screen();
    expect(m.heading).toBe('Send unconfirmed');
    expect(m.options).toBe(true);
    // Stays unresolved through ordinary phase changes and a new session.
    j.convo.end();
    expect(j.screen().heading).toBe('Send unconfirmed');
    // Recovery from the screen goes through the normal command route and
    // never sends.
    expect(j.convo.perform('read it back')).toBe(true);
    await flush();
    expect(j.spoken[j.spoken.length - 1]).toMatch(/may already have sent/i);
    j.convo.end();
    expect(j.convo.perform('check sent')).toBe(true);
    await flush();
    expect(j.spoken[j.spoken.length - 1]).toMatch(/Sent/);
    expect(j.requests).toBe(1);
    expect(j.haptics.success).toBe(0);
  });

  it('the screen can never run a send command', () => {
    const j = journey();
    expect(j.convo.perform('send' as any)).toBe(false);
    expect(j.convo.perform('send anyway' as any)).toBe(false);
  });

  it('stale callback after an account change: no success, no receipt', async () => {
    const gate = deferred();
    const j = journey({ send: async (m, t, record) => { await gate.promise; record(m, t); } });
    await j.toReview();
    await j.say('send');
    j.convo.end();
    j.newAccount();
    gate.resolve();
    await flush();
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(0);
    expect(j.haptics.success).toBe(0);
    expect(j.signal.store.get()).toBeNull();
  });

  it('a stale recognition result cannot send', async () => {
    const j = journey();
    await j.toReview();
    await j.say('send', { stale: true });
    expect(j.requests).toBe(0);
    expect(j.haptics.success).toBe(0);
  });

  it('app backgrounded mid-send: one request; no spoken receipt; screen still shows the truth', async () => {
    const gate = deferred();
    const j = journey({ send: async (m, t, record) => { await gate.promise; record(m, t); } });
    await j.toReview();
    await j.say('send');
    j.convo.end();       // what MainScreen does on 'background'
    j.signal.quiet();
    j.signal.acknowledge(); // a send still waiting is never acknowledged
    j.pulses.splice(0).forEach((f) => f());
    expect(j.haptics.pulse).toBe(0);
    gate.resolve();
    await flush();
    expect(j.requests).toBe(1);
    expect(j.receipts()).toBe(0); // the conversation had ended: see report
    expect(j.haptics.success).toBe(1);
    expect(j.screen().heading).toBe('Sent');
  });

  it('readback that failed to play: zero requests', async () => {
    let interrupt = false;
    const j = journey({ speak: (text) => (interrupt && /Send it, or change it/.test(text) ? 'failed' : 'done') });
    convoToDraft: {
      j.convo.start();
      await j.say('check my email');
      if (!/side door/.test(j.spoken.join(' '))) await j.say('read it');
      await j.say('reply');
      interrupt = true;
      await j.say('I’ll be there at four');
    }
    expect(j.screen().heading).not.toBe('Ready to send');
    await j.say('send');
    expect(j.requests).toBe(0);
    expect(j.haptics.success).toBe(0);
    expect(j.receipts()).toBe(0);
  });

  it('"yes" and "looks good" after review do not send', async () => {
    const j = journey();
    await j.toReview();
    await j.say('yes');
    await j.say('looks good');
    expect(j.requests).toBe(0);
  });
});
