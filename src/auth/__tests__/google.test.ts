const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
let mockAuthResult: any;
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'app:/',
  AuthRequest: class { codeVerifier = 'v'; promptAsync = async () => mockAuthResult; },
}));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { KEYS } from '../../lib/secure';
import { authStore, getAccessToken, getIdentityToken, signIn } from '../google';
import { gmail } from '../../gmail/api';

const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;

function signedIn(expiresInMs: number) {
  mockKeychain.set(KEYS.accessToken, 'old');
  mockKeychain.set(KEYS.refreshToken, 'refresh');
  mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + expiresInMs));
  mockKeychain.set(KEYS.idToken, 'a.e30.c');
  authStore.set({ status: 'signed_in', canModify: true });
}

const fetchMock = jest.fn();
beforeEach(() => {
  mockKeychain.clear();
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { jest.useRealTimers(); });

describe('an expired sign-in', () => {
  it('with no internet, says so instead of claiming Gmail access is lost', async () => {
    signedIn(-1000);
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(gmail.unread()).rejects.toMatchObject({ code: 'network' });
    expect(authStore.get().status).toBe('signed_in');
  });

  it('with Google down, reports a server problem and stays signed in', async () => {
    signedIn(-1000);
    fetchMock.mockResolvedValue(reply(503, {}));
    await expect(gmail.unread()).rejects.toMatchObject({ code: 'server' });
    expect(authStore.get().status).toBe('signed_in');
  });

  it('signs out only when Google says the access was revoked', async () => {
    signedIn(-1000);
    fetchMock.mockResolvedValue(reply(400, { error: 'invalid_grant' }));
    await expect(gmail.unread()).rejects.toMatchObject({ code: 'signed_out' });
    expect(authStore.get().status).toBe('signed_out');
  });

  it('keeps a still-valid token when an early refresh fails', async () => {
    signedIn(60_000);
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    expect(await getAccessToken()).toBe('old');
  });

  it('is not thrown away when Gmail rejects the token but the refresh only failed for now', async () => {
    signedIn(30 * 60_000);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('oauth2')) throw new TypeError('Network request failed');
      return reply(401, {});
    });
    await expect(gmail.unread()).rejects.toMatchObject({ code: 'network' });
    expect(authStore.get().status).toBe('signed_in');
  });

  it('makes the AI unavailable, not a crash, when it cannot be renewed', async () => {
    signedIn(-1000);
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    expect(await getIdentityToken()).toBeNull();
  });
});

describe('Gmail requests', () => {
  it('give up on a connection that never answers', async () => {
    signedIn(30 * 60_000);
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')))));
    jest.useFakeTimers();
    const result = gmail.unread().catch((e) => e);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toMatchObject({ code: 'network' });
  });

  it('still list the rest when one email has just been deleted elsewhere', async () => {
    signedIn(30 * 60_000);
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/messages/gone') ? reply(404, {}) : reply(200, { id: 'here', threadId: 't', payload: { headers: [] } }));
    const found = await gmail.summaries([{ id: 'gone', threadId: 'g' }, { id: 'here', threadId: 't' }]);
    expect(found.map((s) => s.id)).toEqual(['here']);
  });

  it('look for unread mail in the main inbox and in each tab', async () => {
    signedIn(30 * 60_000);
    fetchMock.mockResolvedValue(reply(200, {}));
    await gmail.unread();
    await gmail.unreadInTab('updates');
    await gmail.unreadAnywhere();
    const queries = fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('q'));
    expect(queries).toEqual([
      'is:unread in:inbox -category:updates -category:forums -category:social -category:promotions',
      'is:unread in:inbox category:updates',
      'is:unread in:inbox',
    ]);
  });
});

describe('signing in', () => {
  const grant = (scope: string) => reply(200, { access_token: 'a', refresh_token: 'r', id_token: 'i', expires_in: 3600, scope });
  beforeEach(() => {
    authStore.set({ status: 'signed_out', canModify: false });
    mockAuthResult = { type: 'success', params: { code: 'c' } };
  });

  it('does not count as done when the Gmail permission was left unticked', async () => {
    fetchMock.mockResolvedValue(grant('openid'));
    expect(await signIn()).toBe('no_permission');
    expect(authStore.get().status).toBe('signed_out');
    expect(mockKeychain.size).toBe(0);
  });

  it('succeeds when Gmail access was granted', async () => {
    fetchMock.mockResolvedValue(grant(`openid ${MODIFY}`));
    expect(await signIn()).toBe('ok');
    expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });
  });

  it('gives up when Google never answers, so the screen is not stuck', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')))));
    jest.useFakeTimers();
    const result = signIn();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toBe('failed');
  });
});
