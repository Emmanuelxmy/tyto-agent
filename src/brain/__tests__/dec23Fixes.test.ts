jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock('expo-auth-session', () => ({}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));

import * as SecureStore from 'expo-secure-store';
import { authStore, initAuth } from '../../auth/google';
import { loadOnboarded, onboardedStore } from '../../lib/onboarding';
import { KEYS } from '../../lib/secure';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

describe('Dec 23 OTA fixes', () => {
  const mockedGet = SecureStore.getItemAsync as jest.Mock;
  const mockedDelete = SecureStore.deleteItemAsync as jest.Mock;

  beforeEach(() => {
    mockedGet.mockReset();
    mockedDelete.mockClear();
    authStore.set({ status: 'loading', canModify: false });
    onboardedStore.set(undefined);
  });

  it('keeps auth loading and onboarded undefined when keychain is locked at startup, then restores on unlock', async () => {
    mockedGet.mockRejectedValue(new Error('Interaction not allowed'));

    await Promise.all([initAuth(), loadOnboarded()]);
    expect(authStore.get().status).toBe('loading');
    expect(onboardedStore.get()).toBeUndefined();
    expect(mockedDelete).not.toHaveBeenCalled();

    const stored: Record<string, string> = {
      [KEYS.onboarded]: 'true',
      [KEYS.accessToken]: 'tok',
      [KEYS.tokenExpiry]: String(Date.now() + 60_000),
      [KEYS.idToken]: 'id.tok.sig',
      [KEYS.grantedScopes]: 'openid https://www.googleapis.com/auth/gmail.modify',
    };
    mockedGet.mockImplementation(async (k: string) => stored[k] ?? null);

    await Promise.all([initAuth(), loadOnboarded()]);
    expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });
    expect(onboardedStore.get()).toBe(true);
  });

  it('keeps the user’s dictated words when AI returns a tiny nonsense draft', async () => {
    const { deps } = makeDeps({
      emails: INBOX,
      ai: { draftEmail: async () => ({ subject: 'x', body: 'Ok.' }) },
    });
    const a = new Assistant(deps);
    await a.handle('reply to sarah');
    const review = await a.handle('um so the goblet well I am not sure');
    expect(review.say).toMatch(/goblet/i);
  });

  it('keeps the draft when AI misreads an unrelated remark as start_over', async () => {
    const { deps } = makeDeps({
      emails: INBOX,
      ai: {
        draftEmail: async ({ dictation }) => ({ subject: 'S', body: dictation.trim() }),
        decideOnDraft: async () => ({ kind: 'start_over' }),
      },
    });
    const a = new Assistant(deps);
    await a.handle('reply to sarah');
    const first = await a.handle('I will bring the goblet on Thursday');
    first.onSpoken?.('done');

    const res = await a.handle('hmm maybe wait a second');
    expect(res.say).toMatch(/kept your draft/i);

    const rb = await a.handle('read it back');
    expect(rb.say).toMatch(/goblet/i);
  });

  it('rotates the uncertain check-sent message instead of repeating identically', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    deps.pendingSend = {
      get: async () => ({
        accountId: 'me',
        startedAt: Date.now() - 5000,
        state: 'uncertain',
        isReply: false,
        clientMessageId: '<missing-id@tyto.app>',
        sendAttemptId: 'att-1',
      }),
      set: async () => {},
      clear: async () => {},
    };
    deps.mail.search = async () => [];
    const a = new Assistant(deps);
    await a.loadPendingSend();

    const r1 = (await a.handle('check sent')).say;
    const r2 = (await a.handle('check sent')).say;
    const r3 = (await a.handle('check sent')).say;
    expect(r1).toMatch(/still can't be sure it went out/i);
    expect(r2).not.toBe(r1);
    expect(r3).not.toBe(r2);
    expect(r3).not.toBe(r1);
    for (const r of [r1, r2, r3]) {
      expect(r).toMatch(/sent|check sent/i);
      expect(r).not.toMatch(/hasn't gone|didn't send|not sent/i);
    }
  });
});
