const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({ makeRedirectUri: () => 'app:/', AuthRequest: class {} }));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { authStore, expireSession, getAccessToken } from '../../auth/google';
import { KEYS } from '../../lib/secure';
import { gmail } from '../api';

const fetchMock = jest.fn();
const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
const msg = { to: 'sam@example.com', subject: 'Hi', body: 'Hello.' };
const posts = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/messages/send'));

function signIn(token = 'tok', expiresInMs = 30 * 60_000) {
  mockKeychain.set(KEYS.accessToken, token);
  mockKeychain.set(KEYS.refreshToken, `refresh-${token}`);
  mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + expiresInMs));
  mockKeychain.set(KEYS.idToken, 'a.e30.c');
  authStore.set({ status: 'signed_in', canModify: true });
}

beforeEach(() => {
  mockKeychain.clear();
  fetchMock.mockReset();
  gmail.forgetAccount();
  global.fetch = fetchMock as unknown as typeof fetch;
  signIn();
});

describe('what a failed send is known to mean', () => {
  it('nothing left the phone when the token could not be renewed first', async () => {
    signIn('tok', -1000);
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'network', notSent: true });
    expect(posts()).toHaveLength(0);
  });

  it('a dropped connection after the request left is not marked as unsent', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'network', notSent: false });
    expect(posts()).toHaveLength(1);
  });

  it('a 401 is not retried and does not sign out; the next request renews the token', async () => {
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'auth', notSent: true, renewable: true });
    expect(posts()).toHaveLength(1);
    expect(authStore.get().status).toBe('signed_in');
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 'fresh', expires_in: 3600 }));
    expect(await getAccessToken()).toBe('fresh');
  });
});

describe('single messages only', () => {
  it('trashes and restores one message, never a whole conversation, and never deletes', async () => {
    fetchMock.mockResolvedValue(reply(200, { id: 'm1' }));
    await gmail.trash('m1');
    await gmail.untrash('m1');
    expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      'POST /gmail/v1/users/me/messages/m1/trash',
      'POST /gmail/v1/users/me/messages/m1/untrash',
    ]);
  });
});

describe('an unreadable answer', () => {
  it('for one email is a connection problem, not a crash', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('cut off'); } });
    await expect(gmail.message('m1')).rejects.toMatchObject({ code: 'network' });
  });
});

describe('switching accounts', () => {
  it('a late profile answer never becomes the next account\'s address', async () => {
    let release!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const old = gmail.myAddress();
    await new Promise((r) => setTimeout(r, 0));
    gmail.forgetAccount();
    release(reply(200, { emailAddress: 'old@example.com' }));
    await old.catch(() => {});
    fetchMock.mockResolvedValue(reply(200, { emailAddress: 'new@example.com' }));
    expect(await gmail.myAddress()).toBe('new@example.com');
  });

  it('a token renewal that lands after sign-out is thrown away', async () => {
    signIn('a', -1000);
    let release!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const old = getAccessToken().catch(() => null);
    await new Promise((r) => setTimeout(r, 0));
    await expireSession();
    release(reply(200, { access_token: 'a2', expires_in: 3600 }));
    expect(await old).toBeNull();
    expect(mockKeychain.has(KEYS.accessToken)).toBe(false);
    expect(authStore.get().status).toBe('signed_out');
  });

  it.each([
    ['succeeds', reply(200, { access_token: 'a2', expires_in: 3600 })],
    ['is refused', reply(400, { error: 'invalid_grant' })],
  ])('the last account\'s renewal %s without touching the new one', async (_label, late) => {
    signIn('a', -1000);
    let release!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const old = getAccessToken().catch(() => null);
    await new Promise((r) => setTimeout(r, 0));
    await expireSession();
    signIn('b', -1000);
    fetchMock.mockResolvedValueOnce(reply(200, { access_token: 'b2', expires_in: 3600 }));
    expect(await getAccessToken()).toBe('b2');
    release(late);
    await old;
    expect(mockKeychain.get(KEYS.accessToken)).toBe('b2');
    expect(authStore.get().status).toBe('signed_in');
  });
});
