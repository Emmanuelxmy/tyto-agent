/**
 * @jest-environment node
 */
// What the server writes to its logs when a model call fails: the task, the
// status and type, and a short code. Never the provider's message or an
// error's own, which can quote a request or account details. All values here
// are made up, and nothing leaves the machine.
import { inspect } from 'util';

process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.GOOGLE_CLIENT_IDS = 'test-client';
for (const k of ['AI_ROUTING', 'AI_BACKUP', 'DAILY_REQUEST_LIMIT', 'DAILY_TOTAL_LIMIT']) delete process.env[k];

const SECRETS = /SPOKENSENTINEL|ORGSENTINEL|MAILSENTINEL/;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let anthropic: () => Response = () => { throw new Error('unexpected model call'); };

// The SDK keeps the fetch it finds when its client is made, so this goes first.
global.fetch = (async (input: unknown) => {
  if (String(input).startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return json(200, { aud: 'test-client', iss: 'accounts.google.com', sub: 'log-person', exp: Math.floor(Date.now() / 1000) + 3600 });
  }
  return anthropic();
}) as typeof fetch;

const { POST } = require('../../../server/api/ai');

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation((...args) => { logged.push(args.map((a) => inspect(a)).join(' ')); });
  }
});
afterEach(() => jest.restoreAllMocks());

const post = () => POST(new Request('https://tyto.test/api/ai', {
  method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ task: 'draft', v: 2, dictation: 'SPOKENSENTINEL', isReply: false }),
}));
const providerError = (status: number, type: string) => () => json(status, { type: 'error', error: { type, message: 'organization ORGSENTINEL rejected "SPOKENSENTINEL MAILSENTINEL@example.com"' } });

it.each([
  [400, 'invalid_request_error', 502],
  [401, 'authentication_error', 502],
  [529, 'overloaded_error', 502],
])('a provider %i is logged by status and type only', async (status, type, answered) => {
  anthropic = providerError(status, type);
  const res = await post();
  expect(res.status).toBe(answered);
  const line = logged.find((l) => l.includes('anthropic')) ?? '';
  expect(line).toContain(String(status));
  expect(line).toContain(type);
  expect(line).toContain('draft');
  expect(logged.join('\n')).not.toMatch(SECRETS);
});

it('an unexpected error is logged by its class only', async () => {
  anthropic = () => ({ get headers(): never { throw new TypeError('bad value SPOKENSENTINEL'); } }) as unknown as Response;
  const res = await post();
  expect(res.status).toBeGreaterThanOrEqual(500);
  expect(logged.length).toBeGreaterThan(0);
  expect(logged.join('\n')).not.toMatch(SECRETS);
});

it.each([
  ['{"subject":"a","body":"b"}', 'max_tokens', 'unfinished_max_tokens'],
  ['not json SPOKENSENTINEL', 'end_turn', 'unreadable'],
])('an unusable answer is named by a short code', async (text, stop, code) => {
  anthropic = () => json(200, { id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: stop, stop_sequence: null, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
  expect((await post()).status).toBe(500);
  expect(logged.join('\n')).toContain(code);
  expect(logged.join('\n')).not.toMatch(SECRETS);
});

it('a failed deep health check is logged the same way', async () => {
  const { GET } = require('../../../server/api/health');
  process.env.HEALTH_CHECK_TOKEN = 'health-token';
  let calls = 0;
  const failing = providerError(400, 'invalid_request_error');
  // The two model lookups succeed; the deep request then fails.
  anthropic = () => ((calls += 1) <= 2 ? json(200, { type: 'model', id: 'm' }) : failing());
  await GET(new Request('https://tyto.test/api/health?deep=1', { headers: { authorization: 'Bearer health-token' } }));
  delete process.env.HEALTH_CHECK_TOKEN;
  expect(logged.join('\n')).toContain('invalid_request_error');
  expect(logged.join('\n')).not.toMatch(SECRETS);
});
