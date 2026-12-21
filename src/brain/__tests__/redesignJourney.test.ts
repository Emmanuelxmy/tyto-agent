// End-to-end synthetic journey and acceptance edge cases from
// Business-HQ/tyto/conversation-redesign.md through the real Assistant,
// Conversation, Listener, and EchoTracker — zero real mail, fake send service.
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

beforeEach(() => {
  jest.useFakeTimers();
  diagnostics.clear();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('Redesign One Journey — Alex Chen & Alex Rivera (synthetic inbox)', () => {
  it('keeps monetization disabled', () => {
    expect(PAYWALL_ENABLED).toBe(false);
  });

  it('completes all 6 steps with disambiguation, verbatim read, barge-in, 3s pause + correction, edit/undo, and strict send safeguards', async () => {
    const h = harness();
    h.convo.tap();
    await flush();
    await h.finishSpeaking(); // opener

    // Step 1: "Anything from Alex?" -> disambiguates Alex Chen vs Alex Rivera without guessing.
    await h.say('Anything from Alex?');
    expect(h.lastSpoken()).toBe('Alex Chen or Alex Rivera?');
    await h.finishSpeaking();

    await h.say('the one about Friday');
    expect(h.lastSpoken()).toMatch(/Alex Chen.*move Friday’s meeting to four instead of three/);
    // Step 2: No unsolicited menu or closing question at the end of reading!
    expect(h.lastSpoken()).not.toMatch(/whenever you're ready|Would you like to reply|Anything else/i);
    await h.finishSpeaking();

    // Step 2b: "Read the exact words" reads verbatim and stops cleanly.
    await h.say('Read the exact words');
    expect(h.lastSpoken()).toMatch(/Quick update: let us move Friday’s meeting to four instead of three\./);
    expect(h.lastSpoken()).not.toMatch(/whenever you're ready|Would you like to reply/i);

    // Step 3: Hands-free voice barge-in during reading ("Wait, was it three or four?")
    const chimesBeforeBargeIn = h.chimes.length;
    h.emit('start'); // barge-in monitor ready
    // Pure TTS echo must be ignored:
    h.emit('result', { isFinal: false, results: [{ transcript: "move Friday's meeting to four" }] });
    expect(h.isSpeaking()).toBe(true);
    // Real user speech stops playback in <300ms and keeps first words:
    h.emit('result', { isFinal: false, results: [{ transcript: 'meeting to four wait what time is it' }] });
    await flush();
    expect(h.isSpeaking()).toBe(false);
    expect(h.stopLatencyMs()).not.toBeNull();
    expect(h.stopLatencyMs()!).toBeLessThan(300);
    // Barge-in skipped the listen chime!
    expect(h.chimes.length).toBe(chimesBeforeBargeIn);
    h.emit('result', { isFinal: true, results: [{ transcript: 'when is it' }] });
    await jest.advanceTimersByTimeAsync(2000);
    h.emit('end');
    await flush();
    expect(h.lastSpoken()).toMatch(/four instead of three/i);
    await h.finishSpeaking();

    // Step 4: "Reply, four works ... [3 seconds] ... actually make that four fifteen."
    h.emit('start');
    h.emit('result', { isFinal: true, results: [{ transcript: 'Reply, four works' }] });
    await jest.advanceTimersByTimeAsync(3000);
    // Must STILL be listening through the 3-second thinking pause!
    expect(h.convo.state.get().phase).toBe('listening');
    h.emit('result', { isFinal: true, results: [{ transcript: 'actually make that four fifteen' }] });
    await jest.advanceTimersByTimeAsync(4000);
    h.emit('end');
    await flush();

    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*Four fifteen works for me\./);
    expect(h.mail.sent).toHaveLength(0);
    await h.finishSpeaking();

    // Step 5: "Read that back." -> "Less formal." -> "Undo."
    await h.say('Read that back.');
    expect(h.lastSpoken()).toMatch(/Four fifteen works for me\./);
    await h.finishSpeaking();

    await h.say('Less formal.');
    expect(h.lastSpoken()).toMatch(/4:15 works great!/);
    await h.finishSpeaking();

    await h.say('Undo.');
    expect(h.lastSpoken()).toMatch(/Four fifteen works for me\./);
    await h.finishSpeaking();

    // Step 6: "Yes, but change Friday to Monday" edits & invalidates approval -> "Never mind" keeps draft -> review -> "Send it."
    await h.say('Yes, but change Friday to Monday');
    expect(h.lastSpoken()).toMatch(/See you Monday\./);
    expect(h.mail.sent).toHaveLength(0);
    // The readback fails to play -> send MUST be blocked!
    await h.finishSpeaking('failed');
    await h.say('Send it.');
    expect(h.mail.sent).toHaveLength(0);
    expect(h.lastSpoken()).toMatch(/couldn't finish reading/i);
    await h.finishSpeaking();

    // "Never mind" during review cancels pending send and KEEPS the draft parked safely!
    await h.say('Never mind');
    expect(h.mail.sent).toHaveLength(0);
    expect(h.lastSpoken()).toMatch(/draft is still here|I've kept it/i);
    expect(h.a.situation()).toMatch(/draft email is set aside/i);
    await h.finishSpeaking();

    // Fresh review read to completion, then explicit "Send it." succeeds once.
    await h.say('Back to my draft.');
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*See you Monday\./);
    await h.finishSpeaking('done');
    await h.say('Send it.');
    expect(h.mail.sent).toHaveLength(1);
    expect(h.mail.sent[0].msg.to).toBe('alex.chen@work.example');
    expect(h.lastSpoken()).toMatch(/^Sent your reply to Alex Chen\./);
  });

  it('remains completely quiet when interrupted by bare "wait" or "stop listening"', async () => {
    const h = harness();
    h.convo.tap();
    await flush();
    await h.finishSpeaking();

    await h.say('Anything from Alex?');
    await h.finishSpeaking();
    await h.say('Alex Rivera');
    // Interrupt reading with bare "wait" via voice barge-in:
    h.emit('start');
    h.emit('result', { isFinal: true, results: [{ transcript: 'wait' }] });
    await flush();
    await jest.advanceTimersByTimeAsync(2000);
    h.emit('end');
    await flush();

    // Must remain quiet, mic off, paused, place kept.
    expect(h.convo.state.get()).toMatchObject({ phase: 'idle', status: 'paused', paused: true });
    expect(h.lastSpoken()).toMatch(/Alex Rivera/); // no extra spoken lecture after "wait"
  });

  it('discards delayed async responses when interrupted during processing', async () => {
    let deliverSearch!: () => void;
    const h = harness();
    const realSearch = h.deps.mail.search;
    h.deps.mail.search = (q, max) => new Promise((res) => {
      deliverSearch = () => res(realSearch(q, max));
    });

    h.convo.tap();
    await flush();
    await h.finishSpeaking();

    // User asks for Alex while network is slow:
    await h.say('Anything from Alex?');
    expect(h.convo.state.get().status).toBe('processing');

    // User taps to interrupt processing BEFORE search returns:
    const spokenBefore = h.spoken.length;
    h.convo.tap();
    await flush();
    expect(h.convo.state.get().status).toBe('listening');

    // Now the stale search finally resolves: MUST NOT speak or hijack listening!
    deliverSearch();
    await flush();
    expect(h.spoken).toHaveLength(spokenBefore);
    expect(h.convo.state.get().status).toBe('listening');
  });

  it('supports accessible Done button during dictation without ever sending', async () => {
    const h = harness();
    h.convo.tap();
    await flush();
    await h.finishSpeaking();

    await h.say('Anything from Alex?');
    await h.finishSpeaking();
    await h.say('Alex Chen');
    await h.finishSpeaking();
    await h.say('reply');
    await h.finishSpeaking();

    expect(h.convo.state.get().listenMode).toBe('dictation');
    h.emit('start');
    h.emit('result', { isFinal: false, results: [{ transcript: 'Four works for me' }] });

    // Press accessible Done control:
    expect(h.convo.done()).toBe(true);
    h.emit('end');
    await flush();

    expect(h.mail.sent).toHaveLength(0);
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*Four works for me/);
  });

  it('never repeats the same failed prompt verbatim on consecutive misrecognitions', async () => {
    const h = harness();
    h.convo.tap();
    await flush();
    await h.finishSpeaking();

    await h.say('blargle flooz');
    const first = h.lastSpoken();
    expect(first).not.toMatch(/check my email.*email.*someone/i); // no capability lecture!
    await h.finishSpeaking();

    await h.say('zorb quux');
    const second = h.lastSpoken();
    expect(second).not.toBe(first); // changes method on second failure!
    expect(second).toMatch(/connection/i); // says why, instead of making them repeat themselves
  });

  it('disables voice barge-in when VoiceOver is on and handles incoming call interruption cleanly', async () => {
    const h = harness({ voiceOver: true });
    h.convo.tap();
    await flush();
    expect(h.convo.state.get().voiceBargeInAvailable).toBe(false);
    await h.finishSpeaking();

    await h.say('Anything from Alex?');
    await h.finishSpeaking();
    await h.say('Alex Chen');
    await h.finishSpeaking();
    await h.say('reply');
    await h.finishSpeaking();

    // Incoming phone call interrupts mid-dictation:
    h.emit('start');
    h.emit('result', { isFinal: false, results: [{ transcript: 'Four fifteen is great' }] });
    h.emit('error', { error: 'interrupted' });
    await flush();

    // Must be paused, mic off, partial draft preserved, requires intentional resume!
    expect(h.convo.state.get()).toMatchObject({ phase: 'idle', status: 'paused', paused: true });
    expect(h.mail.sent).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.convo.state.get().paused).toBe(true);

    // Intentional resume reads back the preserved partial dictation:
    h.convo.tap();
    await flush();
    expect(h.lastSpoken()).toMatch(/So far.*Four fifteen is great/i);
  });

  it('handles "the other one", "go back", "I said fifteen, not fifty", and an unrelated question during review', async () => {
    const h = harness();
    h.convo.tap();
    await flush();
    await h.finishSpeaking();

    await h.say('Anything from Alex?');
    await h.finishSpeaking();
    await h.say('Alex Chen');
    expect(h.lastSpoken()).toMatch(/Alex Chen/);
    await h.finishSpeaking();

    // "the other one" switches to Alex Rivera; "go back" returns to Alex Chen.
    await h.say('the other one');
    expect(h.lastSpoken()).toMatch(/Alex Rivera/);
    await h.finishSpeaking();

    await h.say('go back');
    expect(h.lastSpoken()).toMatch(/Alex Chen/);
    await h.finishSpeaking();

    // Draft with a misheard number ("four fifty"), then correct with "I said fifteen, not fifty".
    await h.say('reply saying four fifty works');
    expect(h.lastSpoken()).toMatch(/four fifty works/i);
    await h.finishSpeaking();

    await h.say('I said fifteen, not fifty');
    expect(h.lastSpoken()).toMatch(/four fifteen works/i);
    expect(h.mail.sent).toHaveLength(0);
    await h.finishSpeaking();

    // Unrelated question during review ("check my email") parks the draft safely
    // and requires fresh readback before sending.
    await h.say('check my email');
    expect(h.lastSpoken()).toMatch(/keep your draft to Alex Chen/i);
    await h.finishSpeaking();

    await h.say('send it');
    expect(h.mail.sent).toHaveLength(0);
    expect(h.lastSpoken()).toMatch(/Your reply to Alex Chen.*four fifteen works/i);
  });
});
