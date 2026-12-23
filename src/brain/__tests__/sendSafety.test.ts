import type { AiClient } from '../../ai/client';
import { GmailError } from '../../gmail/api';
import type { ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import { Assistant } from '../assistant';
import { Conversation, ConversationDeps } from '../conversation';
import type { PendingSendRecord, PendingSendStore } from '../pendingSend';
import { INBOX, NOW, makeDeps } from './fakes';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const SARAH = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };
const ALEX = { name: 'Alex Lee', email: 'alex@work.com', score: 8 };
const EMMANUEL_HOME = { name: 'Emmanuel Roy', email: 'emmanuel.roy@gmail.com', score: 30 };
const EMMANUEL_WORK = { name: 'Emmanuel Tremblay', email: 'et@mail.mcgill.ca', score: 5 };

// Deliberately unreliable AI classifier that ALWAYS votes to send on draft
// confirmation and tries to push toward compose/yes on interpret.
function alwaysSendAi(overrides: Partial<AiClient> = {}): Partial<AiClient> {
  return {
    interpret: async () => ({ command: { kind: 'yes' } }),
    decideOnDraft: async () => ({ kind: 'send' }),
    draftEmail: async ({ dictation }) => ({ subject: 'Quick note', body: `Draft: ${dictation}` }),
    reviseEmail: async (draft, instruction) => ({ subject: draft.subject, body: `${draft.body} [${instruction}]` }),
    ...overrides,
  };
}

function makeMemoryPendingSendStore() {
  let raw: string | null = null;
  const store: PendingSendStore = {
    async get(accountId: string) {
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PendingSendRecord;
      return parsed.accountId === accountId ? parsed : null;
    },
    async set(record: PendingSendRecord) {
      raw = JSON.stringify(record);
    },
    async clear(accountId?: string) {
      if (!raw) return;
      if (accountId) {
        const parsed = JSON.parse(raw) as PendingSendRecord;
        if (parsed.accountId !== accountId) return;
      }
      raw = null;
    },
  };
  return { store, getRaw: () => raw };
}

async function draftAndCompleteReadback(a: Assistant, recipient = 'email sarah', body = 'I will be there at six') {
  const step1 = await a.handle(recipient);
  step1.onSpoken?.('done');
  const readback = await a.handle(body);
  readback.onSpoken?.('done');
  return readback;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('send safety: explicit local authorization & unreliable AI', () => {
  it.each(['send', 'send it', 'send now', 'Send.', 'Send it!', 'SEND NOW.'])(
    'authorizes sending on explicit "%s" after a complete draft readback',
    async (phrase) => {
      const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
      const accepted = jest.fn();
      const a = new Assistant({ ...deps, onSendAccepted: accepted });
      await draftAndCompleteReadback(a);

      const res = await a.handle(phrase);
      expect(res.say).toBe('Sent to Sarah Jones.');
      expect(mail.sent).toHaveLength(1);
      expect(accepted).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    'yes',
    'yeah',
    'yep',
    'sure',
    'ok',
    'okay',
    'looks good',
    'that looks good',
    'sounds good',
    'perfect',
    'go ahead',
    'yep go ahead',
    'do it',
    'ship it',
    "don't send",
    'do not send',
    "don't send it",
    "no don't send",
    "please don't send it",
    'never send',
    "I said don't send it",
    'send it tomorrow',
    'send later',
    'send it at 5',
    'send it to Alex instead',
    'actually send it to Alex instead',
    'send to Alex',
    'what about lunch instead',
    'hmm maybe',
  ])(
    'never sends on "%s" even when the AI classifier always recommends sending',
    async (phrase) => {
      const { deps, mail } = makeDeps({ people: { sarah: [SARAH], alex: [ALEX] }, ai: alwaysSendAi() });
      const accepted = jest.fn();
      const a = new Assistant({ ...deps, onSendAccepted: accepted });
      await draftAndCompleteReadback(a);

      const res = await a.handle(phrase);
      expect(res.say).not.toMatch(/^Sent\b/);
      expect(mail.sent).toHaveLength(0);
      expect(accepted).not.toHaveBeenCalled();

      // Prior approval was consumed/invalidated by the non-send turn, so even
      // an immediate "send" cannot send until a fresh complete readback runs.
      const blocked = await a.handle('send');
      expect(blocked.say).not.toMatch(/^Sent\b/);
      expect(mail.sent).toHaveLength(0);
    },
  );
});

describe('send safety: readback completion & invalidation', () => {
  it.each(['stopped', 'cancelled', 'interrupted', 'timeout', 'uncertain'] as const)('a readback cut short (%s) still lets "send" through', async (outcome) => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant(deps);
    await a.handle('email sarah');
    (await a.handle('hello there')).onSpoken?.(outcome);
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it.each(['yes', 'ok', 'send it later', "don't send it"])('a cut-short readback still needs a plain "send", not "%s"', async (said) => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant(deps);
    await a.handle('email sarah');
    (await a.handle('hello there')).onSpoken?.('stopped');
    await a.handle(said);
    expect(mail.sent).toHaveLength(0);
  });

  it('blocks sending before the readback is spoken, and after TTS failed to play it', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant(deps);

    await a.handle('email sarah');
    const readback = await a.handle('hello there');

    // Before onSpoken fires (still pending): must block.
    expect((await a.handle('send')).say).toMatch(/didn't send|haven't finished reading/i);
    expect(mail.sent).toHaveLength(0);

    // Late onSpoken('done') from the superseded readback must NOT re-arm approval.
    readback.onSpoken?.('done');
    expect((await a.handle('send')).say).toMatch(/hasn't gone|read it back first/i);
    expect(mail.sent).toHaveLength(0);

    // Failed TTS ('failed'): must block.
    const rb3 = await a.handle('read it back');
    rb3.onSpoken?.('failed');
    expect((await a.handle('send it')).say).toMatch(/couldn't finish reading/i);
    expect(mail.sent).toHaveLength(0);

    // Complete readback: now explicit send succeeds.
    const rb4 = await a.handle('read it back');
    rb4.onSpoken?.('done');
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it('sends when they cut a readback short with a tap and then say send', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const assistant = new Assistant(deps);
    const script: ListenResult[] = [
      { kind: 'heard', text: 'email sarah' },
      { kind: 'heard', text: 'meeting at four' },
      { kind: 'heard', text: 'read it back' }, // second readback will be cut off by tap()
      { kind: 'heard', text: 'send' },         // must NOT send!
      { kind: 'heard', text: 'goodbye' },
    ];
    let speakCount = 0;
    let resolveSpeech: ((o: SpeakOutcome) => void) | null = null;
    const spoken: string[] = [];

    const convoDeps: ConversationDeps = {
      speaker: {
        speak: (text) => {
          spoken.push(text);
          speakCount += 1;
          // 1: opener, 2: "An email to Sarah...", 3: first readback ('done'), 4: second readback (hold for tap interrupt)
          if (speakCount === 4) {
            return new Promise<SpeakOutcome>((r) => { resolveSpeech = r; });
          }
          return Promise.resolve('done');
        },
        stop: () => { resolveSpeech?.('stopped'); },
      },
      listener: {
        listen: async () => script.shift() ?? { kind: 'cancelled' },
        finish: () => {},
        cancel: () => {},
      },
      cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
      brain: {
        opener: () => assistant.opener(),
        handle: (text, meta) => assistant.handle(text, meta),
        onSilence: (n) => assistant.onSilence(n),
        hints: () => assistant.hints(),
        onSessionEnd: () => assistant.onSessionEnd(),
      },
      keepAwake: { on: () => {}, off: () => {} },
    };

    const convo = new Conversation(convoDeps);
    convo.tap();
    for (let i = 0; i < 12; i++) await flush();
    expect(convo.state.get().phase).toBe('speaking');
    // Cut off the second readback mid-sentence:
    convo.tap();
    for (let i = 0; i < 12; i++) await flush();

    // Cutting the readback short is their choice: "send" after it still works.
    expect(mail.sent).toHaveLength(1);
    expect(spoken.some((s) => /^Sent\b/.test(s))).toBe(true);
  });

  it('invalidates approval when the recipient changes, subject/body is edited, or draft is revised', async () => {
    const { deps, mail } = makeDeps({
      people: { emmanuel: [EMMANUEL_HOME, EMMANUEL_WORK], alex: [ALEX] },
      ai: alwaysSendAi({
        decideOnDraft: async (text) => (/shorter/.test(text) ? { kind: 'revise', instruction: 'make it shorter' } : { kind: 'send' }),
      }),
    });
    const a = new Assistant(deps);

    // 1. Draft to Emmanuel Roy, complete readback.
    await a.handle('email emmanuel');
    const rb1 = await a.handle('lunch is at noon');
    rb1.onSpoken?.('done');

    // 2. Switch recipient -> "send" before the new readback must fail!
    const switched = await a.handle('no the other emmanuel');
    expect(switched.say).toContain('Emmanuel Tremblay');
    // Not read out yet: the earlier approval doesn't carry over.
    expect((await a.handle('send')).say).toMatch(/haven't finished reading/i);
    expect(mail.sent).toHaveLength(0);

    // 3. Edit via AI revision -> "send" before the new readback must fail!
    const revised = await a.handle('make it shorter');
    expect(revised.say).toContain('[make it shorter]');
    // Not read out yet: the earlier approval doesn't carry over.
    expect((await a.handle('send')).say).toMatch(/haven't finished reading/i);
    expect(mail.sent).toHaveLength(0);

    // 4. Replace subject -> "send" before the new readback must fail!
    await a.handle('change it');
    await a.handle('subject');
    const subjRb = await a.handle('Noon lunch');
    expect(subjRb.say).toContain('Subject: Noon lunch.');
    // Not read out yet: the earlier approval doesn't carry over.
    expect((await a.handle('send')).say).toMatch(/haven't finished reading/i);
    expect(mail.sent).toHaveLength(0);

    // 5. Replace body -> "send" before the new readback must fail!
    await a.handle('change it');
    await a.handle('message');
    const bodyRb = await a.handle('See you at noon sharp');
    // Not read out yet: the earlier approval doesn't carry over.
    expect((await a.handle('send')).say).toMatch(/haven't finished reading/i);
    expect(mail.sent).toHaveLength(0);

    // 6. Change recipient explicitly via voice -> complete readback -> now send goes to Alex!
    await a.handle('change recipient');
    const alexRb = await a.handle('alex');
    expect(alexRb.say).toContain('To Alex Lee.');
    alexRb.onSpoken?.('done');
    expect((await a.handle('send now')).say).toBe('Sent to Alex Lee.');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].msg.to).toBe('alex@work.com');
  });

  it('invalidates previous approval when a stale voice recognition result arrives', async () => {
    let clock = NOW;
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant({ ...deps, now: () => clock });

    await a.handle('email sarah');
    const rb = await a.handle('running five minutes late');
    clock += 2000;
    rb.onSpoken?.('done'); // completedAt = NOW + 2000

    // Stale recognition result captured BEFORE readback finished (startedAt < completedAt):
    const staleRes = await a.handle('send', { listenId: 2, startedAt: NOW + 500, heardAt: NOW + 1500 });
    expect(staleRes.say).toMatch(/caught something from before/i);
    expect(mail.sent).toHaveLength(0);

    // Previous approval MUST now be invalidated — even a fresh "send" is blocked until fresh readback!
    clock += 1000;
    const afterStale = await a.handle('send', { listenId: 3, startedAt: clock, heardAt: clock + 200 });
    expect(afterStale.say).toMatch(/read it back first/i);
    expect(mail.sent).toHaveLength(0);

    // Replayed listenId (<= 3) after a fresh complete readback must also be rejected and invalidate approval!
    const rb2 = await a.handle('read it back', { listenId: 4, startedAt: clock + 500, heardAt: clock + 700 });
    clock += 2000;
    rb2.onSpoken?.('done');
    const replayed = await a.handle('send', { listenId: 4, startedAt: clock + 100, heardAt: clock + 200 });
    expect(replayed.say).toMatch(/caught something from before/i);
    expect(mail.sent).toHaveLength(0);

    // Explicit stale flag also rejected.
    const rb3 = await a.handle('read it back', { listenId: 5, startedAt: clock + 300, heardAt: clock + 400 });
    clock += 2000;
    rb3.onSpoken?.('done');
    const flagged = await a.handle('send it', { listenId: 6, startedAt: clock + 100, heardAt: clock + 200, stale: true });
    expect(flagged.say).toMatch(/caught something from before/i);
    expect(mail.sent).toHaveLength(0);
  });

  it('ignores late listener callbacks from an earlier conversation epoch', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const assistant = new Assistant(deps);
    const staleListen = deferred<ListenResult>();
    let listenCalls = 0;

    const convo = new Conversation({
      speaker: { speak: async () => 'done', stop: () => {} },
      listener: {
        listen: () => {
          listenCalls += 1;
          if (listenCalls === 1) return Promise.resolve({ kind: 'heard', text: 'email sarah' });
          if (listenCalls === 2) return Promise.resolve({ kind: 'heard', text: 'hello' });
          if (listenCalls === 3) {
            // Hold the post-readback listen so we can end() the conversation first.
            return staleListen.promise;
          }
          return Promise.resolve({ kind: 'cancelled' });
        },
        finish: () => {},
        cancel: () => {},
      },
      cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
      brain: {
        opener: () => assistant.opener(),
        handle: (text, meta) => assistant.handle(text, meta),
        onSilence: (n) => assistant.onSilence(n),
        hints: () => assistant.hints(),
        onSessionEnd: () => assistant.onSessionEnd(),
      },
      keepAwake: { on: () => {}, off: () => {} },
    });

    convo.tap();
    for (let i = 0; i < 12; i++) await flush();
    expect(convo.state.get().phase).toBe('listening');

    // End conversation (e.g., app backgrounded / phone call), THEN late 'send' arrives:
    convo.end();
    staleListen.resolve({ kind: 'heard', text: 'send' });
    for (let i = 0; i < 6; i++) await flush();

    expect(mail.sent).toHaveLength(0);
    // And direct send after session end is also blocked because onSessionEnd invalidated review:
    expect((await assistant.handle('send')).say).toMatch(/read it back first/i);
    expect(mail.sent).toHaveLength(0);
  });

  it('ignores pending AI edits from earlier turns after a newer turn or cancel', async () => {
    const slowRevise = deferred<{ subject: string; body: string } | null>();
    const { deps, mail } = makeDeps({
      people: { sarah: [SARAH] },
      ai: alwaysSendAi({
        decideOnDraft: async (text) => (/warmer/.test(text) ? { kind: 'revise', instruction: 'make it warmer' } : { kind: 'send' }),
        reviseEmail: () => slowRevise.promise,
      }),
    });
    const a = new Assistant(deps);
    await draftAndCompleteReadback(a, 'email sarah', 'original text');

    // Turn 1 starts a slow AI revision:
    const pendingEdit = a.handle('make it warmer');
    await flush();

    // Turn 2 cancels the draft while Turn 1's AI edit is still in flight:
    const cancelled = await a.handle('cancel');
    expect(cancelled.say).toMatch(/it's gone/i);

    // Turn 1's slow AI edit finally resolves — MUST NOT resurrect the draft!
    slowRevise.resolve({ subject: 'Quick note', body: 'Stale warmer version' });
    const staleResult = await pendingEdit;
    expect(staleResult.say).toMatch(/no longer active/i);
    expect(a.composer.active).toBe(false);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('send safety: concurrency, confirmation, connection drop & Sent check', () => {
  it('prevents concurrent delivery requests and announces Sent only after Gmail confirms', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const accepted = jest.fn();
    const a = new Assistant({ ...deps, onSendAccepted: accepted });
    await draftAndCompleteReadback(a);

    const gmailSend = deferred<void>();
    let sendCalls = 0;
    mail.onSend(async (msg, threadId) => {
      sendCalls += 1;
      await gmailSend.promise;
      mail.recordServerAccepted(msg, threadId);
    });

    // Fire two concurrent send commands:
    const firstPromise = a.handle('send');
    const secondResult = await a.handle('send');
    await flush();

    // While Gmail has not yet confirmed:
    expect(sendCalls).toBe(1);
    expect(accepted).not.toHaveBeenCalled();
    expect(secondResult.say).toMatch(/still sending/i);
    expect(secondResult.say).not.toMatch(/^Sent\b/);

    // Now Gmail confirms acceptance:
    gmailSend.resolve();
    const firstResult = await firstPromise;
    expect(firstResult.say).toBe('Sent to Sarah Jones.');
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(sendCalls).toBe(1);

    // Repeating "send" afterwards must not send a second time:
    const thirdResult = await a.handle('send');
    expect(thirdResult.say).not.toMatch(/^Sent\b/);
    expect(sendCalls).toBe(1);
  });

  it('retains draft, explains uncertainty, never auto-resends on connection drop after server acceptance, and supports Sent check + duplicate-risk resend', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const pending = makeMemoryPendingSendStore();
    const accepted = jest.fn();
    const a = new Assistant({
      ...deps,
      account: { ...deps.account, id: async () => 'acct-1' },
      pendingSend: pending.store,
      onSendAccepted: accepted,
    });
    await draftAndCompleteReadback(a, 'email sarah', 'Contract signed');

    // Simulate network drop AFTER Gmail server accepted the email:
    let sendCalls = 0;
    mail.onSend(async (msg, threadId) => {
      sendCalls += 1;
      if (sendCalls === 1) {
        mail.recordServerAccepted(msg, threadId);
        throw new GmailError('network', 0, 'connection reset after response headers');
      }
      mail.recordServerAccepted(msg, threadId);
    });

    const dropped = await a.handle('send');
    expect(sendCalls).toBe(1); // NEVER automatically retries!
    expect(accepted).not.toHaveBeenCalled();
    expect(dropped.say).toContain("I can't tell if that sent. Let's check Sent before trying again.");
    expect(dropped.say).not.toMatch(/^Sent\b/);
    expect(a.composer.active).toBe(true);

    // Verify minimal local pending-send record has NO message content!
    const persisted = pending.getRaw();
    expect(persisted).not.toBeNull();
    expect(persisted).not.toContain('sarah@example.com');
    expect(persisted).not.toContain('Sarah');
    expect(persisted).not.toContain('Contract signed');
    expect(persisted).not.toContain('Quick note');
    expect(JSON.parse(persisted!)).toMatchObject({ accountId: 'acct-1', state: 'uncertain', isReply: false });

    // Accessible Sent check finds the exact server-accepted message by Message-ID:
    const sentCheck = await a.handle('check sent');
    expect(sentCheck.say).toMatch(/Yes, it did go\. I found that exact email to Sarah Jones/i);
    // Found word for word, so the draft is done with: nothing is left that
    // could be sent a second time, and nobody has to say "cancel" to be sure.
    expect(a.composer.active).toBe(false);
    // Genuine confirmation clears the uncertain pending-send record:
    expect(pending.getRaw()).toBeNull();
    for (const words of ['send', 'send it again', 'send anyway']) {
      await a.handle(words);
      expect(sendCalls).toBe(1);
    }
  });

  it('never mistakes an unrelated recent sent email with the same recipient and subject for the attempted send', async () => {
    const { deps, mail } = makeDeps({
      emails: [
        {
          id: 'unrelated-sent',
          from: 'Me <me@example.com>',
          to: 'sarah@example.com',
          subject: 'Quick note',
          body: 'Earlier unrelated email sent a minute ago.',
          minutesAgo: 1,
          unread: false,
          sent: true,
          messageId: '<unrelated-earlier@mail.example.com>',
        },
      ],
      people: { sarah: [SARAH] },
      ai: alwaysSendAi(),
    });
    const pending = makeMemoryPendingSendStore();
    const a = new Assistant({
      ...deps,
      account: { ...deps.account, id: async () => 'acct-1' },
      pendingSend: pending.store,
    });
    await draftAndCompleteReadback(a, 'email sarah', 'New important message');

    // Network fails BEFORE server accepts (so Sent only has the unrelated email):
    mail.failSendOnce(new GmailError('network', 0, 'connection dropped'));
    await a.handle('send');
    expect(pending.getRaw()).not.toBeNull();

    // Sent check MUST NOT mistake the unrelated same-recipient, same-subject email!
    const checked = await a.handle('check sent');
    expect(checked.say).toMatch(/didn't find that exact message in Sent/i);
    expect(checked.say).not.toMatch(/Confirmed/i);
    // Uncertain pending-send record MUST be preserved until genuinely resolved!
    expect(pending.getRaw()).not.toBeNull();
  });

  it('treats a missing Sent search result as inconclusive and requires readback + explicit "send anyway" to resend', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant(deps);
    await draftAndCompleteReadback(a, 'email sarah', 'Please confirm receipt');

    mail.failSendOnce(new GmailError('network', 0, 'offline mid-send'));
    const dropped = await a.handle('send');
    expect(dropped.say).toContain("I can't tell if that sent. Let's check Sent before trying again.");
    expect(mail.sent).toHaveLength(0);

    // Sent folder is empty -> explicitly inconclusive!
    const checked = await a.handle('check sent');
    expect(checked.say).toMatch(/didn't find that exact message in Sent, so I still can't be sure it didn't send/i);
    expect(mail.sent).toHaveLength(0);

    // Plain "send" even after complete readback is blocked under duplicate risk!
    const rb = await a.handle('read it back');
    expect(rb.say).toMatch(/duplicate/i);
    rb.onSpoken?.('done');
    expect((await a.handle('send')).say).toMatch(/duplicate/i);
    expect(mail.sent).toHaveLength(0);

    // Explicit "send anyway" WITHOUT fresh readback is blocked!
    expect((await a.handle('send anyway')).say).toMatch(/duplicate/i);
    expect(mail.sent).toHaveLength(0);

    // Fresh complete readback + explicit "send anyway" succeeds once:
    const rb2 = await a.handle('read it back');
    rb2.onSpoken?.('done');
    expect((await a.handle('send anyway')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it('preserves account-scoped pending-send record across restart until exact Sent match or explicit dismiss', async () => {
    const pending = makeMemoryPendingSendStore();
    await pending.store.set({
      accountId: 'acct-1',
      startedAt: NOW - 60_000,
      state: 'in_flight',
      isReply: false,
      clientMessageId: '<tyto-attempt-99@tyto.app>',
      sendAttemptId: 'tyto-attempt-99',
    });

    // Different account must NOT see acct-1's pending send record:
    const otherDeps = makeDeps({ emails: INBOX });
    const otherAssistant = new Assistant({
      ...otherDeps.deps,
      account: { ...otherDeps.deps.account, id: async () => 'acct-2' },
      pendingSend: pending.store,
    });
    expect(await otherAssistant.loadPendingSend()).toBeNull();
    expect(otherAssistant.opener().say).toMatch(/^Good /);

    // Same account with ONLY an unrelated sent email: check sent MUST NOT clear uncertainty!
    const unrelatedDeps = makeDeps({
      emails: [
        ...INBOX,
        { id: 's1', from: 'Me <me@example.com>', to: 'sarah@example.com', subject: 'Hello', body: 'Hi', minutesAgo: 1, sent: true, messageId: '<other@mail.example.com>' },
      ],
    });
    const restarted = new Assistant({
      ...unrelatedDeps.deps,
      account: { ...unrelatedDeps.deps.account, id: async () => 'acct-1' },
      pendingSend: pending.store,
    });
    expect(await restarted.loadPendingSend()).toMatchObject({ accountId: 'acct-1', state: 'in_flight' });
    expect(restarted.opener().say).toMatch(/not confirmed by Gmail.*check sent/i);

    const checkMiss = await restarted.handle('check sent');
    expect(checkMiss.say).toMatch(/didn't find that exact message in Sent/i);
    // Uncertainty MUST still be preserved!
    expect(pending.getRaw()).not.toBeNull();

    // Explicit dismissal clears the warning:
    const dismissed = await restarted.handle('dismiss');
    expect(dismissed.say).toMatch(/cleared/i);
    expect(pending.getRaw()).toBeNull();
  });

  it('clears post-restart pending-send record when the exact Message-ID is found in Sent', async () => {
    const pending = makeMemoryPendingSendStore();
    await pending.store.set({
      accountId: 'acct-1',
      startedAt: NOW - 60_000,
      state: 'uncertain',
      isReply: false,
      clientMessageId: '<tyto-match-42@tyto.app>',
      sendAttemptId: 'tyto-match-42',
    });

    const matchDeps = makeDeps({
      emails: [
        {
          id: 's-exact',
          from: 'Me <me@example.com>',
          to: 'sarah@example.com',
          subject: 'Confirmed note',
          body: 'Delivered',
          minutesAgo: 1,
          sent: true,
          messageId: '<tyto-match-42@tyto.app>',
          sendAttemptId: 'tyto-match-42',
        },
      ],
    });
    const restarted = new Assistant({
      ...matchDeps.deps,
      account: { ...matchDeps.deps.account, id: async () => 'acct-1' },
      pendingSend: pending.store,
    });
    await restarted.loadPendingSend();
    const checkHit = await restarted.handle('check sent');
    expect(checkHit.say).toMatch(/Confirmed: I found that exact email in your Sent folder/i);
    expect(pending.getRaw()).toBeNull();
  });

  it('retains draft and invalidates review on auth expiration mid-send', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const pending = makeMemoryPendingSendStore();
    const a = new Assistant({
      ...deps,
      account: { ...deps.account, id: async () => 'acct-1' },
      pendingSend: pending.store,
    });
    await draftAndCompleteReadback(a, 'email sarah', 'Auth test');

    mail.failSendOnce(new GmailError('auth', 401));
    const failed = await a.handle('send');
    expect(failed.then).toBe('end');
    expect(failed.say).toMatch(/kept your draft/i);
    // Definite 401 rejection did not send, so pending-send uncertainty is cleared.
    expect(pending.getRaw()).toBeNull();
    expect(a.composer.active).toBe(true);
    // Immediate send without fresh readback is blocked.
    expect((await a.handle('send')).say).toMatch(/read it back first/i);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('send safety: long dictation & edit non-truncation', () => {
  it('never silently truncates dictation longer than AI limits and preserves all words', async () => {
    const draftEmailSpy = jest.fn(async () => ({ subject: 'Should not run', body: 'Truncated' }));
    const { deps, mail } = makeDeps({
      people: { sarah: [SARAH] },
      ai: alwaysSendAi({ draftEmail: draftEmailSpy }),
    });
    const a = new Assistant(deps);
    await a.handle('email sarah');

    const tailMarker = 'FINAL_TAIL_SENTENCE_MUST_SURVIVE';
    const longDictation = `${'This is a long dictated paragraph with important details. '.repeat(120)}${tailMarker}`;
    expect(longDictation.length).toBeGreaterThan(6000);

    const readback = await a.handle(longDictation);
    expect(draftEmailSpy).not.toHaveBeenCalled();
    expect(readback.say).toMatch(/too long for AI polishing.*kept all of your exact words/i);
    expect(readback.say).toContain(tailMarker);
    readback.onSpoken?.('done');

    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].msg.body).toContain(tailMarker);
    expect(mail.sent[0].msg.body.length).toBeGreaterThan(6000);
  });

  it('rejects suspiciously truncated AI draft or revision outputs and preserves full original words', async () => {
    const longText = `${'Important sentence with specific dates and numbers. '.repeat(25)}END_MARKER_42`;
    const { deps, mail } = makeDeps({
      people: { sarah: [SARAH] },
      ai: alwaysSendAi({
        draftEmail: async () => ({ subject: 'Note', body: 'Too short.' }),
        decideOnDraft: async (text) => (/polish/.test(text) ? { kind: 'revise', instruction: 'fix grammar' } : { kind: 'send' }),
        reviseEmail: async () => ({ subject: 'Note', body: 'Cut off.' }),
      }),
    });
    const a = new Assistant(deps);
    await a.handle('email sarah');

    const rb = await a.handle(longText);
    expect(rb.say).toMatch(/kept all of your exact words/i);
    expect(rb.say).toContain('END_MARKER_42');
    rb.onSpoken?.('done');

    // Attempt an AI edit that drops most of the draft without asking to shorten:
    const editRes = await a.handle('polish this');
    expect(editRes.say).toMatch(/lost too much of your email.*kept it as it was/i);
    const rb2 = await a.handle('read it back');
    expect(rb2.say).toContain('END_MARKER_42');
    rb2.onSpoken?.('done');
    await a.handle('send');
    expect(mail.sent[0].msg.body).toContain('END_MARKER_42');
  });

  it('lets the user restore exact original words after AI polishing', async () => {
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai: alwaysSendAi() });
    const a = new Assistant(deps);
    await draftAndCompleteReadback(a, 'email sarah', 'exact raw dictation words');

    const restored = await a.handle('use my original words');
    expect(restored.say).toContain('Restored your original words.');
    expect(restored.say).toContain('Exact raw dictation words.');
  });
});

describe('send safety: accessible voice recovery, address verification & privacy', () => {
  it('supports explicit address verification across compose steps, subject spelling, editing, and cancelling without leaking Gmail data to AI', async () => {
    const aiLog: string[] = [];
    const { deps, mail } = makeDeps({
      emails: INBOX,
      people: { sarah: [SARAH] },
      ai: {
        ...alwaysSendAi(),
        interpret: async (...args) => { aiLog.push(JSON.stringify(args)); return null; },
        decideOnDraft: async (...args) => { aiLog.push(JSON.stringify(args)); return { kind: 'send' }; },
        draftEmail: async (...args) => { aiLog.push(JSON.stringify(args)); return { subject: 'Quick note', body: 'On my way.' }; },
        reviseEmail: async (...args) => { aiLog.push(JSON.stringify(args)); return { subject: 'Quick note', body: 'On my way now.' }; },
      },
    });
    const a = new Assistant(deps);
    await a.handle('email sarah');

    // Verify address BEFORE dictating:
    const verifiedEarly = await a.handle('verify address');
    expect(verifiedEarly.say).toContain('sarah at example dot com');
    expect(verifiedEarly.say).toContain('s a r a h at e x a m p l e dot c o m');
    expect(verifiedEarly.listen).toBe('dictation');

    const rb = await a.handle('on my way');
    rb.onSpoken?.('done');

    // Verify address and subject during confirm:
    const spelled = await a.handle('spell the address');
    expect(spelled.say).toContain('s a r a h at e x a m p l e dot c o m');
    const spelledSubj = await a.handle('spell the subject');
    expect(spelledSubj.say).toMatch(/Subject spelled: Q u i c k/i);
    expect(mail.sent).toHaveLength(0);

    await a.handle('edit');
    const edited = await a.handle('add now at the end');
    expect(edited.say).toContain('On my way now.');
    edited.onSpoken?.('done');

    const cancelled = await a.handle('cancel');
    expect(cancelled.say).toMatch(/it's gone/i);
    expect(mail.sent).toHaveLength(0);

    for (const entry of aiLog) {
      expect(entry.toLowerCase()).not.toContain('sarah@example.com');
      expect(entry.toLowerCase()).not.toContain('sarah jones');
    }
  });

  it('distinguishes similar contacts at the same email provider by address', async () => {
    const s1 = { name: 'Sarah Jones', email: 'sarah.jones@gmail.com', score: 6 };
    const s2 = { name: 'Sarah Lee', email: 'sarah.lee@gmail.com', score: 6 };
    const { deps } = makeDeps({ people: { sarah: [s1, s2] } });
    const a = new Assistant(deps);

    const pick = await a.handle('email sarah');
    expect(pick.say).toContain('sarah dot jones at gmail');
    expect(pick.say).toContain('sarah dot lee at gmail');
  });
});

describe('what must have been heard, and warned about, before a send', () => {
  const start = async () => {
    const made = makeDeps({ people: { sarah: [SARAH] }, ai: { reviseEmail: async (d) => ({ subject: d.subject, body: `${d.body} Thanks.` }) } });
    const a = new Assistant(made.deps);
    await a.handle('email sarah');
    return { ...made, a, readback: await a.handle('hello there') };
  };

  it('a readback cut off before the recipient was spoken does not count', async () => {
    const { a, mail, readback } = await start();
    readback.onSpoken?.('stopped', 1); // "To…"
    const again = await a.handle('send');
    expect(mail.sent).toHaveLength(0);
    expect(again.say).toMatch(/hasn't gone.*Sarah Jones/);
    again.onSpoken?.('stopped', 40);
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it('cut off after the recipient, "send" still works', async () => {
    const { a, mail, readback } = await start();
    readback.onSpoken?.('stopped', 4);
    await a.handle('send');
    expect(mail.sent).toHaveLength(1);
  });

  it.each([
    [['make it shorter']], [['make it shorter', 'undo']], [['use my original words']],
    [['change hello to hi']], [['write exactly: hello there']], [['start over', 'hello there']],
  ])('after a send that may have gone, %j does not remove the duplicate warning', async (edits) => {
    const { a, mail, readback } = await start();
    readback.onSpoken?.('done');
    mail.failSendOnce(new GmailError('network', 0));
    expect((await a.handle('send')).say).toMatch(/can't tell if that sent/);
    (await a.handle('read it back')).onSpoken?.('done');
    let last = '';
    for (const e of edits) {
      const t = await a.handle(e);
      last = t.say;
      t.onSpoken?.('done');
    }
    expect(last).toMatch(/may already have sent/);
    expect((await a.handle('send')).say).toMatch(/duplicate/);
    expect(mail.sent).toHaveLength(0);
    (await a.handle('read it back')).onSpoken?.('done');
    await a.handle('send anyway');
    expect(mail.sent).toHaveLength(1);
  });
});
