// Sign-in failures must leave no secret in the device log: only what kind of
// failure it was, and a status number. Every value here is made up.
import { inspect } from 'util';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
let mockPrompt: () => Promise<unknown>;
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => {} }));
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'app:/',
  AuthRequest: class {
    codeVerifier = 'VERIFIERSENTINEL';
    promptAsync = () => mockPrompt();
  },
}));
jest.mock('../../config', () => ({ GOOGLE_IOS_CLIENT_ID: 'client', OAUTH_SCHEME: 'app' }));

import { signIn } from '../google';

const SECRETS = /CODESENTINEL|VERIFIERSENTINEL|TOKENSENTINEL|MAILSENTINEL/;
const SUCCESS = async () => ({ type: 'success', params: { code: 'CODESENTINEL' } });

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    jest.spyOn(console, level).mockImplementation((...args) => { logged.push(args.map((a) => inspect(a, { depth: 5 })).join(' ')); });
  }
  mockPrompt = SUCCESS;
});
afterEach(() => jest.restoreAllMocks());

const expectClean = () => {
  expect(logged.length).toBeGreaterThan(0);
  expect(logged.join('\n')).not.toMatch(SECRETS);
};

it('a refused token exchange logs the status, never the reply', async () => {
  global.fetch = jest.fn(async () => ({
    ok: false, status: 400,
    text: async () => '{"error":"invalid_grant","code":"CODESENTINEL","code_verifier":"VERIFIERSENTINEL","email":"MAILSENTINEL@example.com"}',
  })) as unknown as typeof fetch;
  await expect(signIn()).resolves.toBe('failed');
  expectClean();
  expect(logged.join('\n')).toContain('400');
});

it('an unreadable token reply does not quote it', async () => {
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200,
    json: async () => { throw new SyntaxError('Unexpected token in JSON: {"access_token":"TOKENSENTINEL"'); },
  })) as unknown as typeof fetch;
  await expect(signIn()).resolves.toBe('failed');
  expectClean();
  expect(logged.join('\n')).toContain('SyntaxError');
});

it('a browser failure does not repeat the redirect address', async () => {
  mockPrompt = async () => { throw new Error('could not open app:/?code=CODESENTINEL&state=x'); };
  await expect(signIn()).resolves.toBe('failed');
  expectClean();
});

it('extra fields on an error are not printed either', async () => {
  mockPrompt = async () => { throw Object.assign(new Error('nope'), { url: 'app:/?code=CODESENTINEL', code: 'ERR/CODESENTINEL' }); };
  await expect(signIn()).resolves.toBe('failed');
  expectClean();
});
