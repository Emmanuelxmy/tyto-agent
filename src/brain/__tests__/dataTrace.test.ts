// Synthetic data-flow trace across Gmail, Apple SFSpeechRecognizer hints,
// AI client payloads, local diagnostics, console/error logs, and Keychain wipe.
// Uses strictly synthetic sentinel tokens (never real mailbox data).

const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: jest.fn(async () => {}) }));
jest.mock('expo-speech', () => ({ getAvailableVoicesAsync: jest.fn(async () => []) }));

import type { AiClient } from '../../ai/client';
import { GmailError } from '../../gmail/api';
import { knownNames, rememberContact, selfNameHints } from '../../gmail/contacts';
import { KEYS, wipeAll } from '../../lib/secure';
import { diagnostics } from '../../voice/diagnostics';
import { Listener } from '../../voice/listener';
import { speechDiagnostics } from '../../voice/speechDiagnostics';
import { Assistant } from '../assistant';
import { type FakeEmail, makeDeps } from './fakes';

const SENTINELS = {
  senderName: 'ZyqSender419',
  senderEmail: 'zyq.sender419@synthetic.invalid',
  subject: 'ZYQ_SUBJ_419',
  body: 'ZYQ_BODY_419 meet at platform nine',
  attachment: 'ZYQ_ATTACH_419.pdf',
  selfEmail: 'zyqself.member@synthetic.invalid',
  selfToken: 'Zyqself',
  cachedContactName: 'ZyqCached419',
  cachedContactEmail: 'zyq.cached419@synthetic.invalid',
  spokenPrompt: 'ZYQ_SPOKEN_419',
  draftBody: 'ZYQ_DRAFT_419 running five minutes late',
  gmailErrorToken: 'ZYQ_GMAIL_ERR_419',
};

const SYNTHETIC_MAIL: FakeEmail[] = [
  {
    id: 'syn-1',
    threadId: 'syn-thr-1',
    from: `${SENTINELS.senderName} <${SENTINELS.senderEmail}>`,
    to: SENTINELS.selfEmail,
    subject: SENTINELS.subject,
    minutesAgo: 1,
    unread: true,
    body: SENTINELS.body,
    attachments: [SENTINELS.attachment],
  },
];

beforeEach(() => {
  mockKeychain.clear();
  diagnostics.clear();
  speechDiagnostics.disable();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('synthetic data-flow trace (audit against policy.md)', () => {
  it('keeps Gmail body, subject, sender address, and attachments out of AI, diagnostics, and speechDiagnostics', async () => {
    const aiPayloads: string[] = [];
    const ai: Partial<AiClient> = {
      interpret: async (...args) => { aiPayloads.push(JSON.stringify(args)); return null; },
      decideOnDraft: async (...args) => { aiPayloads.push(JSON.stringify(args)); return { kind: 'revise', instruction: 'shorten it' }; },
      draftEmail: async (...args) => { aiPayloads.push(JSON.stringify(args)); return { subject: 'Quick note', body: SENTINELS.draftBody }; },
      reviseEmail: async (...args) => { aiPayloads.push(JSON.stringify(args)); return { subject: 'Quick note', body: SENTINELS.draftBody }; },
    };

    const { deps } = makeDeps({ emails: SYNTHETIC_MAIL, ai });
    const assistant = new Assistant(deps);

    await assistant.handle('check my email');
    await assistant.handle('yes');
    // Unmatched user speech goes to AI interpret with email open
    await assistant.handle(`hmm interesting thought ${SENTINELS.spokenPrompt}`);
    // Reply flow sends dictation, confirm decision, and revise (never originalSubject)
    await assistant.handle('reply');
    await assistant.handle(SENTINELS.draftBody);
    await assistant.handle('could you tighten that up');
    await assistant.handle('cancel');

    expect(aiPayloads.length).toBeGreaterThanOrEqual(3);
    const allAi = aiPayloads.join('\n');

    // Disclosed: user-spoken prompt and outgoing draft body DO reach AI
    expect(allAi).toContain(SENTINELS.spokenPrompt);
    expect(allAi).toContain(SENTINELS.draftBody);

    // Strictly excluded from AI: Gmail body, incoming subject, sender name/email, attachment name
    for (const forbidden of [
      SENTINELS.senderName,
      SENTINELS.senderEmail,
      SENTINELS.subject,
      SENTINELS.body,
      SENTINELS.attachment,
    ]) {
      expect(allAi).not.toContain(forbidden);
    }

    // Diagnostics & disabled speechDiagnostics contain zero Gmail or spoken strings
    const diagDump = JSON.stringify(diagnostics.recent(250));
    const speechDiagDump = JSON.stringify(speechDiagnostics.recent(50));
    expect(speechDiagnostics.isEnabled()).toBe(false);
    for (const token of Object.values(SENTINELS)) {
      expect(diagDump).not.toContain(token);
      expect(speechDiagDump).not.toContain(token);
    }
  });

  it('proves Gmail-derived sender, cached contact, and self-address names DO reach Apple SFSpeechRecognizer contextualStrings without requiresOnDeviceRecognition', async () => {
    const startCalls: any[] = [];
    const handlers: Record<string, (e?: any) => void> = {};
    const fakeNative = {
      isRecognitionAvailable: () => true,
      addListener: (event: string, fn: (e?: any) => void) => { handlers[event] = fn; },
      start: (opts: any) => { startCalls.push(opts); },
      stop: () => {},
      abort: () => {},
    };

    await rememberContact(SENTINELS.cachedContactName, {
      name: SENTINELS.cachedContactName,
      email: SENTINELS.cachedContactEmail,
      score: 4,
    });
    const { deps } = makeDeps({ emails: SYNTHETIC_MAIL });
    const assistant = new Assistant(deps);
    await assistant.handle('check my email');
    await assistant.handle('yes');

    const combinedHints = [
      ...assistant.hints(),
      ...selfNameHints(SENTINELS.selfEmail),
      ...(await knownNames()),
    ];

    const listener = new Listener(fakeNative);
    const listenPromise = listener.listen('command', combinedHints, undefined, { context: 'general' });
    listener.cancel();
    await listenPromise;

    expect(startCalls).toHaveLength(1);
    const opts = startCalls[0];
    // Candidate currently does NOT enforce on-device recognition
    expect(opts.requiresOnDeviceRecognition).toBeUndefined();
    // Gmail-derived display names and self-address local tokens flow into Apple contextualStrings
    // (vocabulary.ts dedupes case-insensitively, so cached contact keys appear lowercased)
    const lowerCtx = opts.contextualStrings.map((s: string) => s.toLowerCase());
    expect(lowerCtx).toContain(SENTINELS.senderName.toLowerCase());
    expect(lowerCtx).toContain(SENTINELS.cachedContactName.toLowerCase());
    expect(lowerCtx).toContain(SENTINELS.selfToken.toLowerCase());
    // Email bodies, subjects, raw addresses, and attachments never enter contextualStrings
    const ctxDump = JSON.stringify(opts.contextualStrings);
    expect(ctxDump).not.toContain(SENTINELS.body);
    expect(ctxDump).not.toContain(SENTINELS.subject);
    expect(ctxDump).not.toContain(SENTINELS.senderEmail);
    expect(ctxDump).not.toContain(SENTINELS.attachment);
  });

  it('traces error logging paths: GmailError stays in spoken-safe path while unexpected errors log to local console.warn', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps } = makeDeps({ emails: SYNTHETIC_MAIL });
    // GmailError with an upstream detail is caught cleanly without logging console.warn
    deps.mail.unread = async () => {
      throw new GmailError('server', 500, SENTINELS.gmailErrorToken);
    };
    const a1 = new Assistant(deps);
    const turn1 = await a1.handle('check my email');
    expect(turn1.say).not.toContain(SENTINELS.gmailErrorToken);
    expect(warnSpy).not.toHaveBeenCalled();

    // Non-GmailError thrown from a dependency IS passed to local console.warn('[assistant]', e)
    deps.mail.unread = async () => {
      throw new Error(`unexpected ${SENTINELS.gmailErrorToken}`);
    };
    const a2 = new Assistant(deps);
    const turn2 = await a2.handle('check my email');
    expect(turn2.say).not.toContain(SENTINELS.gmailErrorToken);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][1])).toContain(SENTINELS.gmailErrorToken);
  });

  it('confirms wipeAll removes every key in KEYS and legacy keys, and flags knownNames ignoring 60-day contact TTL', async () => {
    // Seed expired contact (90 days old) directly in Keychain
    const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
    mockKeychain.set(
      KEYS.contacts,
      JSON.stringify({ zyqold: { contact: { name: 'ZyqExpired90d', email: 'old@synthetic.invalid' }, at: ninetyDaysAgo } }),
    );
    // Audit finding: knownNames() currently does not enforce TTL_MS (unlike cachedContact)
    expect(await knownNames()).toContain('ZyqExpired90d');

    // Seed all KEYS + legacy keys and confirm wipeAll() removes every single one
    for (const key of Object.values(KEYS)) mockKeychain.set(key, 'synthetic');
    for (const legacy of ['tyto_last_send_debug', 'tyto_last_error_v1', 'tyto_first_use']) {
      mockKeychain.set(legacy, 'synthetic');
    }
    await wipeAll();
    expect(mockKeychain.size).toBe(0);
  });
});
