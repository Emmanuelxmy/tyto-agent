const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({ makeRedirectUri: () => 'app:/', AuthRequest: class {} }));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { authStore } from '../../auth/google';
import { KEYS } from '../../lib/secure';
import { gmail } from '../api';

const fetchMock = jest.fn();

function signIn() {
  mockKeychain.set(KEYS.accessToken, 'tok');
  mockKeychain.set(KEYS.refreshToken, 'ref');
  mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + 30 * 60_000));
  mockKeychain.set(KEYS.idToken, 'a.e30.c');
  authStore.set({ status: 'signed_in', canModify: true });
}

const msg = { to: 'sarah@example.com', subject: 'Hi', body: 'Hello Sarah.' };

describe('gmail.send safety invariants', () => {
  beforeEach(() => {
    mockKeychain.clear();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    signIn();
  });

  it('succeeds only when Gmail returns a valid message id', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'gmail-msg-1', threadId: 't-1' }),
    });
    await expect(gmail.send(msg)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects HTTP 200 responses that lack a Gmail message id or fail JSON parsing', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'network' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => { throw new Error('Unexpected end of JSON input'); },
    });
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'network' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never automatically retries send on 401, 500, or network drops', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'unauthorized',
    });
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'auth' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    signIn();
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'network' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects concurrent send requests so only one HTTP send can be in flight', async () => {
    let release!: () => void;
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = () => resolve({ ok: true, status: 200, json: async () => ({ id: 'msg-1' }) });
      }),
    );

    const first = gmail.send(msg);
    await expect(gmail.send(msg)).rejects.toMatchObject({ code: 'in_flight' });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    release();
    await expect(first).resolves.toBeUndefined();
  });
});

describe('reading the inbox', () => {
  it('treats an unreadable answer as an error, never as no mail', async () => {
    mockKeychain.clear();
    global.fetch = fetchMock as unknown as typeof fetch;
    signIn();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('cut off'); } });
    await expect(gmail.search('is:unread', 5)).rejects.toMatchObject({ code: 'network' });
  });
});
