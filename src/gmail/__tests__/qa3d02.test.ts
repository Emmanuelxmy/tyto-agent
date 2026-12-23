// A Google account with no Gmail (a work account, or one made with another
// address) can sign in. Every Gmail request then answers "Mail service not
// enabled", and the person has to hear that it is the account.
const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({}));

import { KEYS } from '../../lib/secure';
import { gmail } from '../api';

it('says the account has no Gmail and how to change it', async () => {
  mockKeychain.set(KEYS.accessToken, 'at');
  mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + 3600_000));
  const body = { error: { code: 400, message: 'Mail service not enabled', status: 'FAILED_PRECONDITION' } };
  global.fetch = (async () => ({ ok: false, status: 400, json: async () => body, text: async () => JSON.stringify(body) })) as any;
  const error = await gmail.unread().then(() => null, (e) => e);
  expect(error.spoken).toMatch(/doesn't have Gmail/);
  expect(error.spoken).toMatch(/sign out/i);
});
