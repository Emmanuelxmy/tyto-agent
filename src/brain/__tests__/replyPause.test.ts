// Long thinking pauses while starting a reply: "Reply saying" [5+ s] "I can
// meet Thursday at four", through the real Assistant, Conversation, Listener
// and EchoTracker with a fake recognizer that behaves like iOS 18 (a final
// segment at each pause, 'end' shortly after stop()). Synthetic mail only.
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, selectionAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { PAYWALL_ENABLED } from '../../billing/subscription';
import { diagnostics } from '../../voice/diagnostics';
import { EchoTracker } from '../../voice/echoFilter';
import { Listener } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { Assistant } from '../assistant';
import { Conversation, ConversationDeps } from '../conversation';
import { FakeEmail, makeDeps } from './fakes';

const ALEX_CHEN_NEW: FakeEmail = {
  id: 'alex-chen-2',
  from: 'Alex Chen <alex.chen@work.example>',
  subject: 'Friday meeting',
  minutesAgo: 20,
  body: 'Quick update: let us move Friday’s meeting to four instead of three.',
};

const ALEX_RIVERA: FakeEmail = {
  id: 'alex-rivera-1',
  from: 'Alex Rivera <alex.rivera@receipts.example>',
  subject: 'Receipt #4821',
  minutesAgo: 45,
  body: 'Here is your receipt for yesterday’s order totaling twenty four dollars.',
};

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

const flush = async (ticks = 12) => {
  for (let i = 0; i < ticks; i++) await jest.advanceTimersByTimeAsync(0);
};

function harness(opts: { voiceOver?: boolean; emails?: FakeEmail[] } = {}) {
  const voiceOver = opts.voiceOver ?? false;
  const fake = makeDeps({
    emails: opts.emails ?? [ALEX_CHEN_NEW, ALEX_RIVERA],
    ai: {
      draftEmail: async ({ dictation }) => ({
        subject: 'Re: Friday meeting',
        body: dictation.replace(/^four works\s+actually make that four fifteen$/i, 'Four fifteen works for me.'),
      }),
      reviseEmail: async (draft, instruction) => {
        if (/less formal/i.test(instruction)) {
          return { subject: draft.subject, body: '4:15 works great!' };
        }
        if (/friday to monday/i.test(instruction)) {
          return { subject: draft.subject, body: draft.body.replace(/Friday/i, 'Monday') + ' See you Monday.' };
        }
        if (/fifteen.*fifty/i.test(instruction)) {
          return { subject: draft.subject, body: draft.body.replace(/fifty/i, 'fifteen') };
        }
        return { subject: draft.subject, body: `${draft.body} (${instruction})` };
      },
    },
  });

  const a = new Assistant(fake.deps);
  const { native, emit } = makeFakeNative();
  const echo = new EchoTracker();
  const listener = new Listener(native, echo);

  const spoken: string[] = [];
  const chimes: string[] = [];
  let resolveSpeech: ((o: SpeakOutcome) => void) | null = null;
  let lastStopLatencyMs: number | null = null;

  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => {
        spoken.push(text);
        echo.markSpeechStart(text);
        return new Promise((r) => {
          resolveSpeech = (o) => {
            resolveSpeech = null;
            echo.markSpeechEnd(text);
            r(o);
          };
        });
      },
      stop: (detectedAt?: number) => {
        const start = detectedAt ?? Date.now();
        resolveSpeech?.('stopped');
        lastStopLatencyMs = Math.max(0, Date.now() - start);
        diagnostics.record({ kind: 'interruption_stop', latencyMs: lastStopLatencyMs });
      },
      cancel: () => {
        resolveSpeech?.('cancelled');
      },
    },
    listener,
    cues: {
      listening: async () => { chimes.push('listen'); },
      interruptListen: () => { chimes.push('interrupt-haptic'); },
      thinking: () => {},
      ended: async () => { chimes.push('end'); },
      tap: () => {},
      beforeSpeak: async () => {},
      beforeListen: async () => {},
    },
    brain: {
      opener: (r) => a.opener(r),
      advance: (w) => a.advance(w),
      onPartial: (t) => a.onPartial(t),
      handle: (t, m) => a.handle(t, m),
      onSilence: (n) => a.onSilence(n),
      hints: () => a.hints(),
      onSessionEnd: () => a.onSessionEnd(),
      view: () => a.view(),
    },
    keepAwake: { on: () => {}, off: () => {} },
    releaseAudio: () => {},
    bargeInEnabled: () => !voiceOver,
    isVoiceOverRunning: () => voiceOver,
  };

  const convo = new Conversation(deps);

  const finishSpeaking = async (outcome: SpeakOutcome = 'done') => {
    resolveSpeech?.(outcome);
    await flush();
  };

  const say = async (text: string) => {
    // Realistic human response gap after TTS + listen chime so echo tail has cleared.
    await jest.advanceTimersByTimeAsync(950);
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: text }] });
    emit('end');
    await flush();
  };

  return {
    ...fake,
    a,
    convo,
    native,
    emit,
    spoken,
    chimes,
    finishSpeaking,
    say,
    isSpeaking: () => resolveSpeech !== null,
    lastSpoken: () => spoken[spoken.length - 1] ?? '',
    stopLatencyMs: () => lastStopLatencyMs,
  };
}


beforeEach(() => { jest.useFakeTimers(); diagnostics.clear(); });
afterEach(() => { jest.useRealTimers(); });

const interim = (h: ReturnType<typeof harness>, t: string) => h.emit('result', { isFinal: false, results: [{ transcript: t }] });
const final = (h: ReturnType<typeof harness>, t: string) => h.emit('result', { isFinal: true, results: [{ transcript: t }] });

async function openAlex(h: ReturnType<typeof harness>) {
  // Like iOS: stop() finalizes and 'end' follows shortly after.
  (h.native.stop as jest.Mock).mockImplementation(() => { setTimeout(() => h.emit('end'), 250); });
  h.convo.tap(); await flush(); await h.finishSpeaking();
  await h.say('Read the one from Alex Chen');
  await h.finishSpeaking();
}

// The opener, then a pause long enough that the turn ends on the opener alone.
async function openerThenLongPause(h: ReturnType<typeof harness>, opener: string) {
  await jest.advanceTimersByTimeAsync(950);
  h.emit('start');
  interim(h, opener.split(' ')[0]);
  await jest.advanceTimersByTimeAsync(300);
  final(h, opener);
  await jest.advanceTimersByTimeAsync(6500);
  await flush();
}

describe('a long pause right after starting a reply', () => {
  it.each(['Reply saying', 'Reply to him saying', 'Respond saying', 'Tell him', 'Let her know that'])(
    '"%s" alone opens dictation for that reply instead of "I missed that"',
    async (opener) => {
      const h = harness({ voiceOver: true });
      await openAlex(h);
      await openerThenLongPause(h, opener);
      expect(h.lastSpoken()).toMatch(/Replying to Alex Chen/);
      expect(h.lastSpoken()).not.toMatch(/missed that/i);
      await h.finishSpeaking();
      expect(h.convo.state.get().listenMode).toBe('dictation');
      await h.say('I can meet Thursday at four');
      await jest.advanceTimersByTimeAsync(7000);
      await flush();
      expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
      expect(h.mail.sent).toHaveLength(0);
    },
  );

  it('keeps the words when they start while the "go ahead" prompt is still playing (VoiceOver off)', async () => {
    const h = harness({ voiceOver: false });
    await openAlex(h);
    await openerThenLongPause(h, 'Reply saying');
    expect(h.lastSpoken()).toMatch(/Replying to Alex Chen/);
    h.emit('start'); // barge-in monitor
    interim(h, 'I can meet');
    await flush();
    expect(h.isSpeaking()).toBe(false);
    expect(h.convo.state.get().listenMode).toBe('dictation');
    final(h, 'I can meet Thursday at four');
    await jest.advanceTimersByTimeAsync(8000);
    await flush();
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
    expect(h.mail.sent).toHaveLength(0);
  });

  it('a pause just under the window after "Reply to him" still makes one reply, not "I missed that"', async () => {
    const h = harness({ voiceOver: true });
    await openAlex(h);
    await jest.advanceTimersByTimeAsync(950);
    h.emit('start');
    final(h, 'Reply to him');
    await jest.advanceTimersByTimeAsync(4000);
    final(h, ' I can meet Thursday at four');
    await jest.advanceTimersByTimeAsync(7000);
    await flush();
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
  });
});

describe('a five-second pause in the middle of dictation', () => {
  it('keeps both halves in one draft', async () => {
    const h = harness({ voiceOver: true });
    await openAlex(h);
    await h.say('Reply');
    expect(h.lastSpoken()).toMatch(/Replying to Alex Chen/);
    await h.finishSpeaking();
    await jest.advanceTimersByTimeAsync(950);
    h.emit('start');
    final(h, 'I can meet Thursday');
    await jest.advanceTimersByTimeAsync(5000);
    expect(h.convo.state.get().phase).toBe('listening');
    final(h, ' at four');
    await jest.advanceTimersByTimeAsync(8000);
    await flush();
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
  });

  it('a late "end" from the finished turn cannot close the next turn before it starts', async () => {
    const h = harness({ voiceOver: true });
    (h.native.stop as jest.Mock).mockImplementation(() => {}); // 'end' never comes: the fallback settles
    h.convo.tap(); await flush(); await h.finishSpeaking();
    await jest.advanceTimersByTimeAsync(950);
    h.emit('start');
    final(h, 'Read the one from Alex Chen');
    await jest.advanceTimersByTimeAsync(4000);
    await flush();
    expect(h.lastSpoken()).toMatch(/From Alex Chen/);
    await h.finishSpeaking();
    // The next turn is open but native 'start' has not fired; the old task's 'end' arrives now.
    h.emit('end');
    final(h, 'stale words');
    await flush();
    expect(h.convo.state.get().phase).toBe('listening');
    await h.say('Reply saying I can meet Thursday at four');
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
    expect(h.lastSpoken()).not.toMatch(/stale/);
  });
});

describe('the same draft through interruption, never mind, resume, correction and VoiceOver echo', () => {
  const MAIN_HINT = 'Tyto. Tap to talk. Double-tap to start talking, interrupt Tyto, or finish speaking. Double-tap with two fingers to pause or resume.';
  const DONE_HINT = 'Done. Button. Finishes speaking and reviews your input without sending.';

  async function draftThursday(h: ReturnType<typeof harness>) {
    await openAlex(h);
    await h.say('Reply saying I can meet Thursday at four');
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*I can meet Thursday at four/);
  }

  it('never sends without an explicit send after the current words were read out, and sends exactly once', async () => {
    const h = harness({ voiceOver: true });
    h.deps.ai.reviseEmail = async (draft: any, instruction: string) => (/friday/i.test(instruction)
      ? { subject: draft.subject, body: draft.body.replace(/Thursday/i, 'Friday') }
      : { subject: draft.subject, body: draft.body });
    await draftThursday(h);

    // VoiceOver double-tap cuts the readback off; nothing goes without a send.
    h.convo.tap();
    await flush();
    expect(h.mail.sent).toHaveLength(0);

    await h.say('Never mind');
    expect(h.mail.sent).toHaveLength(0);
    expect(h.a.situation()).toMatch(/draft email is set aside/i);
    await h.finishSpeaking();

    await h.say('Back to my draft');
    expect(h.lastSpoken()).toMatch(/I can meet Thursday at four/);
    await h.finishSpeaking('done');

    // Correction after a full readback invalidates that readback.
    await h.say('Change that to Friday');
    expect(h.lastSpoken()).toMatch(/I can meet Friday at four/);
    expect(h.mail.sent).toHaveLength(0);
    h.convo.tap(); // cut off the new readback
    await flush();

    // VoiceOver reading button hints into an open microphone.
    for (const echo of [DONE_HINT, MAIN_HINT]) {
      await h.say(echo);
      expect(h.mail.sent).toHaveLength(0);
      await h.finishSpeaking('stopped');
    }

    await h.say('Read it back');
    expect(h.lastSpoken()).toMatch(/I can meet Friday at four/);
    await h.finishSpeaking('done');
    await h.say('Send it');
    expect(h.mail.sent).toHaveLength(1);
    expect(h.mail.sent[0].msg.body).toMatch(/Friday at four/);
    await h.finishSpeaking();
    await h.say('Send it');
    expect(h.mail.sent).toHaveLength(1);
  });

  it('after Gmail accepts but the answer is lost, never claims Sent and never resends on a plain "send"', async () => {
    const h = harness({ voiceOver: true });
    await draftThursday(h);
    await h.finishSpeaking('done');
    let calls = 0;
    h.mail.onSend(async (msg, threadId) => {
      calls += 1;
      h.mail.recordServerAccepted(msg, threadId);
      throw new Error('The network connection was lost.');
    });
    await h.say('Send it');
    expect(calls).toBe(1);
    expect(h.lastSpoken()).toMatch(/can't tell if that sent/i);
    expect(h.lastSpoken()).not.toMatch(/^Sent\b/);
    await h.finishSpeaking('done');
    await h.say('Send it');
    expect(calls).toBe(1);
    expect(h.lastSpoken()).not.toMatch(/^Sent\b/);
    // Asked to send again, it looks first, finds it, and has nothing left to send.
    expect(h.lastSpoken()).toMatch(/found that exact email/i);
    await h.finishSpeaking('done');
    await h.say('Send it');
    expect(calls).toBe(1);
    await h.finishSpeaking('done');
    await h.say('Check sent');
    expect(h.lastSpoken()).toMatch(/last email you sent to Alex Chen/i);
    expect(calls).toBe(1);
  });
});
