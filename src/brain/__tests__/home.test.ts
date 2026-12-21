// Persistent Home button behaviour: every conversational state, rapid taps,
// pending AI requests, delayed STT callbacks, draft persistence across restarts,
// in-flight send honesty, and pause gesture preservation.
const mockKeys = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeys.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeys.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeys.delete(k); },
}));

import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { Conversation } from '../conversation';
import { secureDraftStore, type DraftStore } from '../draftStore';
import { securePendingSendStore } from '../pendingSend';
import type { ListenMode, ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { INBOX, makeDeps } from './fakes';

const settle = () => new Promise((r) => setTimeout(r, 15));

function rig(opts: {
  drafts?: DraftStore;
  ai?: Partial<ReturnType<typeof makeDeps>['deps']['ai']>;
  accountId?: string | null;
} = {}) {
  const made = makeDeps({ emails: INBOX });
  const accountId = opts.accountId === undefined ? 'acct-home' : opts.accountId;
  made.deps.account.id = async () => accountId;
  made.deps.drafts = opts.drafts ?? secureDraftStore;
  made.deps.pendingSend = securePendingSendStore;
  if (opts.ai) Object.assign(made.deps.ai, opts.ai);

  const a = new Assistant(made.deps);
  const spoken: string[] = [];
  const cuesLog: string[] = [];
  const modes: ListenMode[] = [];
  let speakResolver: ((o: SpeakOutcome) => void) | null = null;
  let listenResolver: ((r: ListenResult) => void) | null = null;
  let partialText = '';
  let released = 0;
  let autoFinishSpeak = true;

  const convo = new Conversation({
    speaker: {
      speak: (t) => {
        spoken.push(t);
        if (autoFinishSpeak) return Promise.resolve('done');
        return new Promise((r) => {
          speakResolver = (o) => {
            speakResolver = null;
            r(o);
          };
        });
      },
      stop: () => {
        cuesLog.push('speaker-stop');
        speakResolver?.('stopped');
      },
      cancel: () => {
        cuesLog.push('speaker-cancel');
        speakResolver?.('cancelled');
      },
    },
    listener: {
      listen: (mode, _hints, onReady) => {
        modes.push(mode);
        onReady?.();
        return new Promise((r) => {
          listenResolver = (res) => {
            listenResolver = null;
            r(res);
          };
        });
      },
      finish: () => listenResolver?.({ kind: 'silence' }),
      cancel: () => {
        cuesLog.push('listener-cancel');
        listenResolver?.({ kind: 'cancelled' });
      },
      partial: () => partialText,
    },
    cues: {
      listening: async () => { cuesLog.push('listen-chime'); },
      thinking: () => { cuesLog.push('thinking'); },
      ended: async () => { cuesLog.push('end-chime'); },
      tap: () => { cuesLog.push('tap'); },
      home: () => { cuesLog.push('home-haptic'); },
    },
    brain: {
      opener: (r) => a.opener(r),
      advance: (w) => a.advance(w),
      onPartial: (t) => a.onPartial(t),
      handle: (t, m) => a.handle(t, m),
      onSilence: (n) => a.onSilence(n),
      hints: () => a.hints(),
      onSessionEnd: () => a.onSessionEnd(),
      goHome: (p) => a.goHome(p),
      view: () => a.view(),
    },
    keepAwake: { on: () => {}, off: () => {} },
    releaseAudio: () => { released += 1; },
  });

  const say = async (text: string) => {
    await settle();
    if (!listenResolver) throw new Error(`Not listening for "${text}"`);
    partialText = '';
    const r = listenResolver;
    listenResolver = null;
    r({ kind: 'heard', text });
    await settle();
  };

  return {
    ...made,
    a,
    convo,
    spoken,
    cuesLog,
    modes,
    setPartial: (t: string) => { partialText = t; },
    setAutoFinishSpeak: (v: boolean) => { autoFinishSpeak = v; },
    finishSpeak: async (o: SpeakOutcome = 'done') => { speakResolver?.(o); await settle(); },
    stealListenResolver: () => {
      const r = listenResolver;
      listenResolver = null;
      return r;
    },
    isListening: () => listenResolver !== null,
    released: () => released,
    say,
    lastSpoken: () => spoken[spoken.length - 1],
  };
}

beforeEach(() => mockKeys.clear());

describe('Home button across every conversational state', () => {
  it('returns cleanly to neutral home from idle, inbox list, reading, and paused states without falsely claiming a saved draft', async () => {
    const r = rig();

    // 1. From idle
    const hIdle = await r.convo.goHome();
    expect(hIdle).toEqual({ draftSaved: false, sendingInFlight: false, say: 'Home.' });
    expect(r.lastSpoken()).toBe('Home.');
    expect(r.isListening()).toBe(false);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, status: 'ready', task: { kind: 'none' } });
    expect(r.cuesLog).toContain('home-haptic');

    // 2. From inbox list
    r.convo.tap();
    await r.say('check my email');
    const hList = await r.convo.goHome();
    expect(hList.draftSaved).toBe(false);
    expect(hList.say).toBe('Home.');
    expect(r.isListening()).toBe(false);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, task: { kind: 'none' } });

    // 3. From reading an email
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    expect(r.a.view().kind).toBe('message');
    const hRead = await r.convo.goHome();
    expect(hRead.say).toBe('Home.');
    expect(r.a.view().kind).toBe('none');
    expect(r.isListening()).toBe(false);

    // 4. From paused state
    r.convo.tap();
    await r.say('check my email');
    r.convo.pause();
    await settle();
    expect(r.convo.state.get().paused).toBe(true);
    const hPaused = await r.convo.goHome();
    expect(hPaused.say).toBe('Home.');
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, status: 'ready' });
  });

  it('escapes a draft confirmation/editing state, saves locally, invalidates send authorization, and stays silent', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    await r.say('see you at four');
    // Draft is now in review/ready after readback.
    expect(r.a.view().kind).toBe('draft');
    expect(r.a.view().draft?.stage).toBe('ready');

    const res = await r.convo.goHome();
    expect(res).toEqual({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    expect(r.lastSpoken()).toBe('Home. Draft saved.');
    expect(r.isListening()).toBe(false);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, task: { kind: 'none' } });
    expect(r.mail.sent).toHaveLength(0);

    // Pressing Home again at neutral Home does not falsely re-announce "Draft saved."
    const resAgain = await r.convo.goHome();
    expect(resAgain).toEqual({ draftSaved: false, sendingInFlight: false, say: 'Home.' });

    // User is NOT trapped in the draft on next interaction — can check email freely.
    r.convo.tap();
    await r.say('check my email');
    expect(r.lastSpoken()).toMatch(/unread emails|Mom/);

    // Resuming the saved draft requires a fresh readback before "send" works.
    await r.say('resume my draft');
    expect(r.a.view().kind).toBe('draft');
    expect(r.mail.sent).toHaveLength(0);
    await r.say('send');
    expect(r.mail.sent).toHaveLength(1);
  });

  it('preserves partially dictated content on Home and across app restarts', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    expect(r.a.view().draft?.stage).toBe('dictating');

    // User spoke partway through dictation, then tapped Home before endpointing.
    r.setPartial('running ten minutes late');
    const res = await r.convo.goHome();
    expect(res).toEqual({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    expect(r.isListening()).toBe(false);
    expect(r.mail.sent).toHaveLength(0);

    // Simulate full app restart with a fresh Assistant reading from secureDraftStore.
    const restarted = rig();
    await restarted.a.loadPendingSend();
    expect(restarted.a.view().kind).toBe('draft');
    const opener = restarted.a.opener();
    expect(opener.say).toMatch(/Sarah Jones.*running ten minutes late/);
    // Cannot send without reading back first.
    const blocked = await restarted.a.handle('send');
    expect(blocked.say).not.toMatch(/^Sent/);
    expect(restarted.mail.sent).toHaveLength(0);
  });

  it('persists a confirmed draft across app restarts after Home and blocks blind send', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    await r.say('Thursday works great');
    const res = await r.convo.goHome();
    expect(res.draftSaved).toBe(true);

    const restarted = rig();
    await restarted.a.loadPendingSend();
    expect((await restarted.a.handle('send')).say).toMatch(/read it back first/i);
    expect(restarted.mail.sent).toHaveLength(0);
    const back = restarted.a.opener();
    expect(back.say).toMatch(/Here's your draft.*Sarah Jones.*Thursday works great/);
  });

  it('never falsely announces "Draft saved." when no recipient/content exists or when draft persistence fails', async () => {
    // 1. Recipient-only step (no recipient address yet)
    const r1 = rig();
    r1.convo.tap();
    await r1.say('write an email');
    expect(r1.a.view().draft?.stage).toBe('recipient');
    const h1 = await r1.convo.goHome();
    expect(h1).toEqual({ draftSaved: false, sendingInFlight: false, say: 'Home.' });

    // 2. Reply opened with zero dictated words
    const r2 = rig();
    r2.convo.tap();
    await r2.say('check my email');
    await r2.say('yes');
    await r2.say('reply');
    const h2 = await r2.convo.goHome();
    expect(h2).toEqual({ draftSaved: false, sendingInFlight: false, say: 'Home.' });

    // 3. Storage failure during persistence
    const failingStore: DraftStore = {
      get: async () => null,
      set: async () => { throw new Error('keychain locked'); },
      clear: async () => {},
    };
    const r3 = rig({ drafts: failingStore });
    r3.convo.tap();
    await r3.say('check my email');
    await r3.say('yes');
    await r3.say('reply');
    await r3.say('save me if you can');
    const h3 = await r3.convo.goHome();
    expect(h3).toEqual({ draftSaved: false, sendingInFlight: false, say: expect.stringMatching(/^Home\. I couldn't save your draft/) });
  });

  it('recovers cleanly from an error state without getting stuck', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    await r.say('see you at four');
    r.mail.failSendOnce(new GmailError('network', 0));
    await r.say('send');
    // Unconfirmed send + draft still open
    expect(r.a.view().unresolvedSend).toBe(true);

    const h = await r.convo.goHome();
    expect(h).toEqual({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    // Unconfirmed send warning stays truthful (never silently erased), draft is safely parked.
    expect(r.a.view().unresolvedSend).toBe(true);
    expect(r.a.view().kind).toBe('none');
    expect(r.isListening()).toBe(false);
  });

  it('does not imply an already submitted in-flight send was cancelled', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    await r.say('see you at four');

    let finishSend!: () => void;
    let delivered = 0;
    r.mail.onSend(() => new Promise<void>((res) => {
      finishSend = () => { delivered += 1; res(); };
    }));
    const sendPromise = r.say('send');
    await settle();

    const h = await r.convo.goHome();
    expect(h.sendingInFlight).toBe(true);
    expect(h.draftSaved).toBe(false);
    expect(h.say).toBe('Home. Your email is still sending.');
    expect(h.say).not.toMatch(/cancel|stopped|draft saved/i);

    finishSend();
    await sendPromise;
    await settle();
    expect(delivered).toBe(1);
  });
});

describe('Home resilience: rapid taps, pending AI, delayed STT, and pause preservation', () => {
  it('coalesces rapid repeated Home activations without double-speaking or losing "Draft saved."', async () => {
    const r = rig();
    r.setAutoFinishSpeak(false);
    r.convo.tap();
    await settle();
    await r.finishSpeak();
    await r.say('check my email');
    await r.finishSpeak();
    await r.say('yes');
    await r.finishSpeak();
    await r.say('reply');
    await r.finishSpeak();
    await r.say('see you at four');
    await r.finishSpeak();

    const p1 = r.convo.goHome();
    const p2 = r.convo.goHome();
    const p3 = r.convo.goHome();
    await settle();
    await r.finishSpeak();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
    expect(r.spoken.filter((s) => s.startsWith('Home.'))).toEqual(['Home. Draft saved.']);
  });

  it('cancels pending AI draft/revise requests safely, preserves raw dictation, and ignores stale AI responses', async () => {
    let resolveAi!: (v: { subject: string; body: string }) => void;
    const r = rig({
      ai: {
        draftEmail: () => new Promise((res) => { resolveAi = res; }),
      },
    });
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');

    // Start dictation -> triggers pending AI draftEmail request.
    const pendingTurn = r.say('meet me by the library at five');
    await settle();
    expect(r.convo.state.get().phase).toBe('thinking');

    // User taps Home while AI request is still pending!
    const home = await r.convo.goHome();
    expect(home).toEqual({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, task: { kind: 'none' } });

    // Stale AI response arrives later — must NOT reopen draft or speak!
    const spokenBefore = r.spoken.length;
    resolveAi({ subject: 'Re: Coffee Thursday?', body: 'Late AI body' });
    await pendingTurn;
    await settle();
    expect(r.spoken.length).toBe(spokenBefore);
    expect(r.a.view().kind).toBe('none');
    expect(r.isListening()).toBe(false);

    // Raw dictated words were preserved across restart!
    const restarted = rig();
    await restarted.a.loadPendingSend();
    expect(restarted.a.opener().say).toMatch(/meet me by the library at five/);
  });

  it('ignores delayed speech recognition callbacks arriving after Home (never sends)', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    await r.say('reply');
    await r.say('see you at four');
    expect(r.isListening()).toBe(true);

    // Hold onto the active recognizer callback as if iOS delivered a late final result.
    const lateCallback = r.stealListenResolver();
    const home = await r.convo.goHome();
    expect(home.say).toBe('Home. Draft saved.');
    const spokenAfterHome = r.spoken.length;

    // Late "send" callback fires after Home!
    lateCallback?.({ kind: 'heard', text: 'send' });
    await settle();

    expect(r.mail.sent).toHaveLength(0);
    expect(r.spoken.length).toBe(spokenAfterHome);
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: false, task: { kind: 'none' } });
  });

  it('preserves the existing pause gesture alongside Home', async () => {
    const r = rig();
    r.convo.tap();
    await r.say('check my email');
    await r.say('yes');
    expect(r.a.view().kind).toBe('message');

    // Existing pause keeps exact email open and sets paused: true.
    r.convo.togglePause();
    await settle();
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: true, task: { kind: 'message' } });

    // Resuming picks up right on the same email.
    r.convo.togglePause();
    await settle();
    expect(r.lastSpoken()).toMatch(/Sarah Jones/);
  });
});
