const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
let mockAuthResult: any;
const capturedAuthRequests: any[] = [];
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'app:/',
  AuthRequest: class {
    codeVerifier = 'v';
    constructor(config: any) {
      capturedAuthRequests.push(config);
    }
    promptAsync = async () => mockAuthResult;
  },
}));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { KEYS } from '../../lib/secure';
import { authStore, expireSession, getAccessToken, getIdentityToken, initAuth, signIn, signOut } from '../google';
import { gmail } from '../../gmail/api';
import { findContacts } from '../../gmail/contacts';
import { Assistant } from '../../brain/assistant';
import type { AiClient } from '../../ai/client';
import { securePendingSendStore } from '../../brain/pendingSend';

const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const SEND = 'https://www.googleapis.com/auth/gmail.send';
const READONLY = 'https://www.googleapis.com/auth/gmail.readonly';
const DUAL = `openid ${MODIFY} ${SEND}`;
const MODIFY_ONLY = `openid ${MODIFY}`;

const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;

function makeIdToken(sub = 'sub-synthetic-001', expSec = Math.floor(Date.now() / 1000) + 3600): string {
  const payload = Buffer.from(JSON.stringify({ sub, exp: expSec })).toString('base64url');
  return `hdr.${payload}.sig`;
}

function signedIn(expiresInMs: number, scope = MODIFY_ONLY, idToken = makeIdToken()) {
  mockKeychain.set(KEYS.accessToken, 'old');
  mockKeychain.set(KEYS.refreshToken, 'refresh');
  mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + expiresInMs));
  mockKeychain.set(KEYS.grantedScopes, scope);
  mockKeychain.set(KEYS.idToken, idToken);
  authStore.set({ status: 'signed_in', canModify: scope.split(' ').includes(MODIFY) });
}

const fetchMock = jest.fn();
beforeEach(() => {
  mockKeychain.clear();
  capturedAuthRequests.length = 0;
  fetchMock.mockReset();
  gmail.forgetAccount();
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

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
    expect(mockKeychain.has(KEYS.accessToken)).toBe(false);
    expect(mockKeychain.has(KEYS.refreshToken)).toBe(false);
  });

  it('signs out when a grant is expired and has no refresh token', async () => {
    signedIn(-1000);
    mockKeychain.delete(KEYS.refreshToken);
    expect(await getAccessToken()).toBeNull();
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });
  });

  it('renews an expired token via refresh and preserves modify-only or dual scopes', async () => {
    for (const storedScope of [MODIFY_ONLY, DUAL]) {
      mockKeychain.clear();
      fetchMock.mockReset();
      signedIn(-1000, storedScope);
      const freshId = makeIdToken('sub-synthetic-001');
      fetchMock.mockResolvedValue(
        reply(200, { access_token: 'fresh-access', id_token: freshId, expires_in: 3600, scope: storedScope }),
      );
      expect(await getAccessToken()).toBe('fresh-access');
      expect(mockKeychain.get(KEYS.grantedScopes)).toBe(storedScope);
      expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });
    }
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
    signedIn(-1000, MODIFY_ONLY, 'a.e30.c');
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

describe('signing in, scopes, existing grants and reconnect', () => {
  const grant = (scope: string) =>
    reply(200, { access_token: 'a', refresh_token: 'r', id_token: makeIdToken(), expires_in: 3600, scope });

  beforeEach(() => {
    authStore.set({ status: 'signed_out', canModify: false });
    mockAuthResult = { type: 'success', params: { code: 'c' } };
  });

  it('requests strictly openid and gmail.modify (without gmail.send or broader scopes)', async () => {
    fetchMock.mockResolvedValue(grant(MODIFY_ONLY));
    expect(await signIn()).toBe('ok');
    expect(capturedAuthRequests).toHaveLength(1);
    expect(capturedAuthRequests[0].scopes).toEqual(['openid', MODIFY]);
    expect(capturedAuthRequests[0].scopes).not.toContain(SEND);
    expect(capturedAuthRequests[0].usePKCE).toBe(true);
    expect(capturedAuthRequests[0].extraParams).toEqual({ access_type: 'offline', prompt: 'consent' });
    expect(mockKeychain.get(KEYS.grantedScopes)).toBe(MODIFY_ONLY);
    expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });
  });

  it.each([
    ['openid only', 'openid'],
    ['send without modify', `openid ${SEND}`],
    ['readonly without modify', `openid ${READONLY}`],
  ])('returns no_permission and stores nothing when gmail.modify is missing (%s)', async (_label, scope) => {
    fetchMock.mockResolvedValue(grant(scope));
    expect(await signIn()).toBe('no_permission');
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });
    expect(mockKeychain.size).toBe(0);
  });

  it.each(['cancel', 'dismiss', 'locked'] as const)('returns cancelled when the OAuth sheet returns %s', async (type) => {
    mockAuthResult = { type };
    expect(await signIn()).toBe('cancelled');
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });
    expect(mockKeychain.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts existing modify-only grants and existing old dual grants on initAuth', async () => {
    for (const storedScope of [MODIFY_ONLY, DUAL]) {
      mockKeychain.clear();
      authStore.set({ status: 'loading', canModify: false });
      mockKeychain.set(KEYS.accessToken, 'tok');
      mockKeychain.set(KEYS.refreshToken, 'ref');
      mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + 3600_000));
      mockKeychain.set(KEYS.grantedScopes, storedScope);
      mockKeychain.set(KEYS.idToken, makeIdToken());

      await initAuth();
      expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });
    }
  });

  it('clears legacy grants missing an ID token on initAuth', async () => {
    mockKeychain.set(KEYS.accessToken, 'legacy');
    mockKeychain.set(KEYS.tokenExpiry, String(Date.now() + 3600_000));
    mockKeychain.set(KEYS.grantedScopes, MODIFY_ONLY);

    await initAuth();
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });
    expect(mockKeychain.has(KEYS.accessToken)).toBe(false);
  });

  it('reconnects cleanly from an old dual grant or expired grant using only openid + gmail.modify', async () => {
    signedIn(3600_000, DUAL);
    fetchMock.mockResolvedValue(reply(200, {}));
    await signOut();
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(grant(MODIFY_ONLY));
    expect(await signIn()).toBe('ok');
    expect(capturedAuthRequests[0].scopes).toEqual(['openid', MODIFY]);
    expect(mockKeychain.get(KEYS.grantedScopes)).toBe(MODIFY_ONLY);
    expect(authStore.get()).toEqual({ status: 'signed_in', canModify: true });

    // Also verify reconnect after expireSession (e.g., revoked grant).
    await expireSession();
    expect(authStore.get()).toEqual({ status: 'signed_out', canModify: false });
    fetchMock.mockResolvedValue(grant(MODIFY_ONLY));
    expect(await signIn()).toBe('ok');
    expect(capturedAuthRequests[1].scopes).toEqual(['openid', MODIFY]);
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

describe('full Gmail workflow under both modify-only and old dual grants', () => {
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
  const stubAi: AiClient = {
    interpret: async () => null,
    decideOnDraft: async () => ({ kind: 'unclear' }),
    draftEmail: async ({ dictation, isReply }) => ({
      subject: isReply ? '' : 'Synthetic follow up',
      body: dictation,
    }),
    reviseEmail: async (draft) => draft,
  };

  it.each([
    ['modify-only grant', MODIFY_ONLY],
    ['old dual grant (modify + send)', DUAL],
  ])('supports search, open, mark read, archive/undo, trash/undo, compose, reply, explicit send, and Sent verification (%s)', async (_label, scope) => {
    signedIn(30 * 60_000, scope);

    const calls: { method: string; path: string; body?: any }[] = [];
    const sentRecords: { id: string; threadId: string; raw: string; messageId: string; sendId: string }[] = [];
    let sendSeq = 0;

    const syntheticEmail = {
      id: 'msg-fri-1',
      threadId: 'thr-fri-1',
      labelIds: ['INBOX', 'UNREAD'],
      internalDate: String(Date.now() - 300_000),
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: 'Nora Vale <nora@synthetic.invalid>' },
          { name: 'To', value: 'self@synthetic.invalid' },
          { name: 'Subject', value: 'Friday meeting' },
          { name: 'Message-ID', value: '<fri-1@synthetic.invalid>' },
        ],
        body: { data: b64('Can we meet Friday at three in room two?') },
      },
    };

    const syntheticSecondContactMsg = {
      id: 'msg-sam-1',
      threadId: 'thr-sam-1',
      labelIds: ['SENT'],
      internalDate: String(Date.now() - 600_000),
      payload: {
        headers: [
          { name: 'To', value: 'Sam Reed <sam@synthetic.invalid>' },
          { name: 'Cc', value: '' },
          { name: 'Subject', value: 'Earlier note' },
        ],
      },
    };

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      const path = parsed.pathname.replace(/^\/gmail\/v1\/users\/me/, '');
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: `${path}${parsed.search}`, body });

      if (path === '/profile') return reply(200, { emailAddress: 'self@synthetic.invalid' });
      if (path === '/messages' && method === 'GET') {
        const q = parsed.searchParams.get('q') ?? '';
        if (q.includes('in:sent') && q.includes('rfc822msgid:')) {
          const wanted = q.split('rfc822msgid:')[1]?.trim().toLowerCase() ?? '';
          const hit = sentRecords.find((r) => r.messageId.replace(/^<|>$/g, '').toLowerCase() === wanted);
          return reply(200, { messages: hit ? [{ id: hit.id, threadId: hit.threadId }] : [] });
        }
        if (q.includes('in:sent') && q.toLowerCase().includes('sam')) {
          return reply(200, { messages: [{ id: syntheticSecondContactMsg.id, threadId: syntheticSecondContactMsg.threadId }] });
        }
        if (q.toLowerCase().includes('friday')) {
          return reply(200, { messages: [{ id: syntheticEmail.id, threadId: syntheticEmail.threadId }] });
        }
        return reply(200, { messages: [] });
      }
      if (path === `/messages/${syntheticEmail.id}` && method === 'GET') {
        return reply(200, syntheticEmail);
      }
      if (path === `/messages/${syntheticSecondContactMsg.id}` && method === 'GET') {
        return reply(200, syntheticSecondContactMsg);
      }
      if (path === `/messages/${syntheticEmail.id}/modify` && method === 'POST') {
        return reply(200, { id: syntheticEmail.id, labelIds: ['INBOX'] });
      }
      if (path === `/threads/${syntheticEmail.threadId}/modify` && method === 'POST') {
        return reply(200, { id: syntheticEmail.threadId });
      }
      if (path === `/threads/${syntheticEmail.threadId}/trash` && method === 'POST') {
        return reply(200, { id: syntheticEmail.threadId });
      }
      if (path === `/threads/${syntheticEmail.threadId}/untrash` && method === 'POST') {
        return reply(200, { id: syntheticEmail.threadId });
      }
      if (path === '/messages/send' && method === 'POST') {
        sendSeq += 1;
        const decoded = Buffer.from(body.raw, 'base64url').toString('utf8');
        const msgId = decoded.match(/^Message-ID:\s*(.+)$/mi)?.[1]?.trim() ?? '';
        const sendId = decoded.match(/^X-Tyto-Send-Id:\s*(.+)$/mi)?.[1]?.trim() ?? '';
        const rec = {
          id: `sent-${sendSeq}`,
          threadId: body.threadId ?? `thr-sent-${sendSeq}`,
          raw: decoded,
          messageId: msgId,
          sendId,
        };
        sentRecords.push(rec);
        return reply(200, { id: rec.id, threadId: rec.threadId });
      }
      const sentMatch = sentRecords.find((r) => path === `/messages/${r.id}`);
      if (sentMatch && method === 'GET') {
        return reply(200, {
          id: sentMatch.id,
          threadId: sentMatch.threadId,
          payload: {
            headers: [
              { name: 'Message-ID', value: sentMatch.messageId },
              { name: 'X-Tyto-Send-Id', value: sentMatch.sendId },
            ],
          },
        });
      }
      throw new Error(`Unexpected Gmail mock call: ${method} ${url}`);
    });

    const pendingSend = securePendingSendStore;
    const assistant = new Assistant({
      mail: gmail,
      ai: stubAi,
      contacts: {
        find: (name, hint) => findContacts(gmail, name, hint),
        cached: async () => null,
        remember: async () => {},
      },
      voice: { faster: async () => 1.25, slower: async () => 1, nextVoice: async () => 'Alex' },
      account: {
        canModify: () => authStore.get().canModify,
        id: async () => 'sub-synthetic-001',
        signOut: async () => {},
        deleteEverything: async () => {},
        manageSubscription: async () => {},
      },
      pendingSend,
    });

    // 1. Search + open + mark read on completion
    const foundTurn = await assistant.handle('find the email about Friday meeting');
    expect(foundTurn.say).toContain('Nora Vale');
    expect(foundTurn.say).toContain('Can we meet Friday at three in room two?');
    foundTurn.onSpoken?.('done');
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/messages/msg-fri-1/modify') && c.body?.removeLabelIds?.includes('UNREAD'))).toBe(true);

    // 2. Archive + undo
    const archTurn = await assistant.handle('archive');
    expect(archTurn.say).toBe('Archived.');
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/threads/thr-fri-1/modify') && c.body?.removeLabelIds?.includes('INBOX'))).toBe(true);
    const unarchTurn = await assistant.handle('undo');
    expect(unarchTurn.say).toBe("It's back in your inbox.");
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/threads/thr-fri-1/modify') && c.body?.addLabelIds?.includes('INBOX'))).toBe(true);

    // 3. Trash + undo (never permanent DELETE)
    const askTurn = await assistant.handle('delete');
    expect(askTurn.say).toBe("Move Nora Vale's email, Friday meeting, to the trash?");
    expect(calls.some((c) => c.path.includes('/trash'))).toBe(false);
    const trashTurn = await assistant.handle('yes');
    expect(trashTurn.say).toBe('Moved to the trash. Say undo to bring it back.');
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/threads/thr-fri-1/trash'))).toBe(true);
    const untrashTurn = await assistant.handle('undo');
    expect(untrashTurn.say).toBe("Nora Vale's email is out of the trash and back in your inbox.");
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/threads/thr-fri-1/untrash'))).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    // 4. Reply: explicit send authorization required ("yes" must NOT send; fresh readback + "send" sends)
    const replyTurn = await assistant.handle('reply saying Friday at three works for me');
    replyTurn.onSpoken?.('done');
    const nonAuth = await assistant.handle('yes');
    expect(sentRecords).toHaveLength(0);
    expect(nonAuth.say.toLowerCase()).toContain('send');
    const freshReadback = await assistant.handle('read it back');
    freshReadback.onSpoken?.('done');
    const sentReply = await assistant.handle('send');
    expect(sentReply.say).toContain('Sent your reply to Nora Vale.');
    expect(sentRecords).toHaveLength(1);
    expect(sentRecords[0].threadId).toBe('thr-fri-1');
    expect(sentRecords[0].raw).toContain('In-Reply-To: <fri-1@synthetic.invalid>');

    // 5. Compose new email with contact lookup + explicit send
    await assistant.handle('email Sam');
    const draftTurn = await assistant.handle('See you Monday morning');
    draftTurn.onSpoken?.('done');
    const sentCompose = await assistant.handle('send');
    expect(sentCompose.say).toContain('Sent to Sam Reed.');
    expect(sentRecords).toHaveLength(2);
    expect(sentRecords[1].raw).toContain('To: sam@synthetic.invalid');

    // 6. Sent verification resolves an uncertain pending send using rfc822msgid + X-Tyto-Send-Id
    await pendingSend.set({
      accountId: 'sub-synthetic-001',
      startedAt: Date.now(),
      state: 'uncertain',
      isReply: false,
      clientMessageId: sentRecords[1].messageId,
      sendAttemptId: sentRecords[1].sendId,
    });
    await assistant.loadPendingSend();
    const checkTurn = await assistant.handle('check sent');
    expect(checkTurn.say).toContain('Confirmed: I found that exact email in your Sent folder.');
    expect(await pendingSend.get('sub-synthetic-001')).toBeNull();
  });
});
