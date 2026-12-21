const mockKeys = new Map<string, string>();
let mockLocked = false;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeys.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { if (mockLocked) throw new Error('locked'); mockKeys.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeys.delete(k); },
}));

import { GmailError } from '../../gmail/api';
import { KEYS, wipeAll } from '../../lib/secure';
import { Assistant } from '../assistant';
import { parseSavedDraft, secureDraftStore } from '../draftStore';
import { securePendingSendStore } from '../pendingSend';
import { INBOX, makeDeps } from './fakes';

const tick = () => new Promise((r) => setTimeout(r, 5));

// Each call is a fresh start of the app on the same phone.
async function launch(account = 'acct-1') {
  const made = makeDeps({ emails: INBOX });
  made.deps.account.id = async () => account;
  made.deps.drafts = secureDraftStore;
  made.deps.pendingSend = securePendingSendStore;
  const a = new Assistant(made.deps);
  await a.loadPendingSend();
  return { ...made, a };
}
async function draftReply(a: Assistant) {
  for (const t of ['check my email', 'yes', 'reply']) (await a.handle(t)).onSpoken?.('done');
  return a.handle('see you at four');
}

beforeEach(() => mockKeys.clear());

describe('drafts survive Tyto being closed', () => {
  it('comes back after a restart, and cannot be sent until it is read out again', async () => {
    const one = await launch();
    (await draftReply(one.a)).onSpoken?.('done');
    await tick();
    const two = await launch();
    expect((await two.a.handle('send')).say).toMatch(/read it back first/);
    expect(two.mail.sent).toHaveLength(0);
    const back = two.a.opener();
    expect(back.say).toMatch(/^Here's your draft. .*Sarah Jones\. .*Polished: see you at four/);
    back.onSpoken?.('done');
    expect((await two.a.handle('send')).say).toMatch(/^Sent/);
    expect(two.mail.sent[0]).toMatchObject({ threadId: 't-a', msg: { to: 'sarah@example.com' } });
  });

  it('is gone once sent or cancelled', async () => {
    const one = await launch();
    (await draftReply(one.a)).onSpoken?.('done');
    await one.a.handle('send');
    await tick();
    expect(mockKeys.has(KEYS.draft)).toBe(false);
    await draftReply(one.a); await tick();
    expect(mockKeys.has(KEYS.draft)).toBe(true);
    await one.a.handle('cancel'); await tick();
    expect(mockKeys.has(KEYS.draft)).toBe(false);
  });

  it('warns of a duplicate if Tyto died mid-send', async () => {
    const one = await launch();
    (await draftReply(one.a)).onSpoken?.('done');
    await tick();
    one.mail.onSend(() => new Promise(() => {})); // never answers; then the app is killed
    one.a.handle('send');
    await tick();
    const two = await launch();
    const back = two.a.opener();
    expect(back.say).toMatch(/may already have sent/);
    back.onSpoken?.('done');
    expect((await two.a.handle('send')).say).toMatch(/could send a duplicate/);
    expect(two.mail.sent).toHaveLength(0);
  });

  it('keeps the duplicate warning after an unconfirmed send and a restart', async () => {
    const one = await launch();
    (await draftReply(one.a)).onSpoken?.('done');
    one.mail.failSendOnce(new GmailError('network', 0));
    await one.a.handle('send');
    await tick();
    expect((await launch()).a.opener().say).toMatch(/may already have sent/);
  });

  it('never offers one account\'s draft to another, and is erased with the rest', async () => {
    await draftReply((await launch()).a); await tick();
    expect((await launch('acct-2')).a.view().draft).toBeUndefined();
    await wipeAll();
    expect(mockKeys.size).toBe(0);
  });

  it('ignores damaged data', () => {
    for (const raw of [null, '', '{', '{}', '{"accountId":"x","saved":{"draft":{"to":1}}}']) {
      expect(parseSavedDraft(raw, 'x')).toBeNull();
    }
  });
});

it('says so instead of claiming a draft was saved when the keychain refuses it', async () => {
  const { a } = await launch();
  await draftReply(a);
  await tick();
  mockLocked = true;
  try {
    const home = await a.goHome();
    expect(home.draftSaved).toBe(false);
    expect(home.say).not.toMatch(/draft saved/i);
  } finally {
    mockLocked = false;
  }
});
