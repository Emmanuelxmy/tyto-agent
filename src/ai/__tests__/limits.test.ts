/**
 * @jest-environment node
 */
// The daily limits, with and without a shared store. The store is a stand-in
// for a Redis REST service: nothing leaves the machine.
const ENV = ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'DAILY_REQUEST_LIMIT', 'DAILY_TOTAL_LIMIT', 'RATE_LIMIT_SALT', 'AI_ROUTING', 'AI_BACKUP'];
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.GOOGLE_CLIENT_IDS = 'test-client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let counts = new Map<string, number>();
let commands: string[][][] = [];
let store: 'up' | 'down' | 'error' | 'hangs' | 'junk' | 'rejects' = 'up';
let storeSeen: { url: string; authorization: string }[] = [];
let modelCalls = 0;
let subject = 'SUBJECTID-1';

// The SDK keeps the fetch it finds when its client is made, so this goes first.
global.fetch = (async (input: unknown, init: any) => {
  const url = String(input);
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return json(200, { aud: 'test-client', iss: 'accounts.google.com', sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 });
  }
  if (url.startsWith('https://store.test')) {
    storeSeen.push({ url, authorization: new Headers(init.headers).get('authorization') ?? '' });
    if (store === 'down') throw new TypeError('fetch failed https://store.test STORESECRET');
    if (store === 'error') return json(500, { error: 'STORESECRET' });
    if (store === 'junk') return new Response('<html>', { status: 200 });
    if (store === 'rejects') return json(200, [{ error: 'WRONGTYPE' }, { result: 1 }]);
    if (store === 'hangs') return new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(init.signal.reason)));
    const sent = JSON.parse(init.body) as string[][];
    commands.push(sent);
    return json(200, sent.map(([command, key]) => {
      if (command !== 'INCR') return { result: 1 };
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { result: counts.get(key) };
    }));
  }
  modelCalls += 1;
  const text = JSON.stringify({ subject: 'Noon', body: 'Noon.' });
  return json(200, { id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
}) as typeof fetch;

let logged: string[] = [];
beforeEach(() => {
  for (const name of ENV) delete process.env[name];
  counts = new Map();
  commands = [];
  storeSeen = [];
  modelCalls = 0;
  store = 'up';
  subject = 'SUBJECTID-1';
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation((...a) => { logged.push(a.join(' ')); });
});
afterEach(() => jest.restoreAllMocks());

const configure = (more: Record<string, string> = {}) =>
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'https://store.test/', UPSTASH_REDIS_REST_TOKEN: 'STORETOKEN' }, more);

// A fresh instance of the server, as a cold start would be.
function instance() {
  let POST!: (r: Request) => Promise<Response>;
  let take!: (sub: string) => Promise<boolean>;
  jest.isolateModules(() => {
    ({ POST } = require('../../../server/api/ai'));
    ({ takeRequest: take } = require('../../../server/lib/limits'));
  });
  return { POST, take };
}
let n = 0;
const post = (server: ReturnType<typeof instance>, body: unknown = { task: 'draft', v: 2, dictation: 'noon', isReply: false }) =>
  server.POST(new Request('https://tyto.test/api/ai', { method: 'POST', headers: { authorization: `Bearer t${(n += 1)}` }, body: JSON.stringify(body) }));
const takes = async (server: ReturnType<typeof instance>, times: number, sub = subject) => {
  const got: boolean[] = [];
  for (let i = 0; i < times; i += 1) got.push(await server.take(sub));
  return got;
};

it('with no store configured nothing is sent anywhere, and counts are per instance', async () => {
  process.env.DAILY_REQUEST_LIMIT = '2';
  expect(await takes(instance(), 3)).toEqual([true, true, false]);
  expect(await takes(instance(), 1)).toEqual([true]);
  expect(storeSeen).toEqual([]);
});

it('half a configuration is no configuration', async () => {
  process.env.UPSTASH_REDIS_REST_URL = 'https://store.test';
  process.env.KV_REST_API_TOKEN = 'STORETOKEN';
  expect(await takes(instance(), 1)).toEqual([true]);
  expect(storeSeen).toEqual([]);
});

it.each([['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'], ['KV_REST_API_URL', 'KV_REST_API_TOKEN']])('%s: the count is shared between instances', async (url, token) => {
  Object.assign(process.env, { [url]: 'https://store.test/', [token]: 'STORETOKEN', DAILY_REQUEST_LIMIT: '2' });
  expect(await takes(instance(), 2)).toEqual([true, true]);
  expect(await takes(instance(), 1)).toEqual([false]);
  expect(storeSeen[0]).toEqual({ url: 'https://store.test/multi-exec', authorization: 'Bearer STORETOKEN' });
});

it('counts one atomic increment with an expiry, under a key that does not name the person', async () => {
  configure();
  await takes(instance(), 1);
  const [[incr, expire]] = commands;
  const day = new Date().toISOString().slice(0, 10);
  expect(incr[0]).toBe('INCR');
  expect(incr[1]).toMatch(new RegExp(`^tyto:${day}:person:[0-9a-f]{32}$`));
  expect(expire).toEqual(['EXPIRE', incr[1], '172800']);
  expect(JSON.stringify(commands)).not.toContain(subject);
  // Keyed: another salt, another name for the same person.
  process.env.RATE_LIMIT_SALT = 'another';
  await takes(instance(), 1);
  expect(commands[1][0][1]).not.toBe(incr[1]);
});

it('a new UTC day starts again', async () => {
  configure({ DAILY_REQUEST_LIMIT: '1' });
  const server = instance();
  jest.useFakeTimers({ now: new Date('2026-12-26T23:59:00Z') });
  expect(await takes(server, 2)).toEqual([true, false]);
  jest.setSystemTime(new Date('2026-12-27T00:01:00Z'));
  expect(await takes(server, 1)).toEqual([true]);
  jest.useRealTimers();
});

it('the whole service has a ceiling, which refused people do not eat into', async () => {
  configure({ DAILY_REQUEST_LIMIT: '2', DAILY_TOTAL_LIMIT: '3' });
  const server = instance();
  expect(await takes(server, 6, 'a')).toEqual([true, true, false, false, false, false]);
  expect(await takes(server, 2, 'b')).toEqual([true, false]);
});

it('over the limit is refused before any paid call, as the phone expects', async () => {
  configure({ DAILY_REQUEST_LIMIT: '1' });
  expect((await post(instance())).status).toBe(200);
  const res = await post(instance());
  expect(res.status).toBe(429);
  expect(await res.json()).toEqual({ ok: false, error: 'daily_limit' });
  expect(modelCalls).toBe(1);
});

it('a total ceiling of none stops every request before a paid call', async () => {
  configure({ DAILY_TOTAL_LIMIT: '0' });
  expect((await post(instance())).status).toBe(429);
  expect(modelCalls).toBe(0);
});

it('opening the app counts nothing', async () => {
  configure();
  expect((await post(instance(), { task: 'warm' })).status).toBe(200);
  expect(storeSeen).toEqual([]);
});

it.each(['down', 'error', 'junk', 'rejects'] as const)('a store that is %s does not stop the request, and is logged', async (state) => {
  configure();
  store = state;
  expect((await post(instance())).status).toBe(200);
  expect(logged.join('\n')).toMatch(/"at":"limits"/);
  expect(logged.join('\n')).not.toMatch(/STORESECRET|STORETOKEN|store\.test|SUBJECTID/);
});

it('a store that hangs is given up on quickly', async () => {
  configure({ DAILY_TOTAL_LIMIT: '100' });
  store = 'hangs';
  const started = Date.now();
  expect((await post(instance())).status).toBe(200);
  expect(Date.now() - started).toBeLessThan(2000);
  // One wait for the request, not one for each count.
  expect(storeSeen).toHaveLength(1);
});

it('while the store is down both limits still hold on each instance', async () => {
  configure({ DAILY_REQUEST_LIMIT: '2', DAILY_TOTAL_LIMIT: '3' });
  const server = instance();
  store = 'down';
  expect(await takes(server, 3, 'a')).toEqual([true, true, false]);
  expect(await takes(server, 2, 'b')).toEqual([true, false]);
});

it('an instance keeps its own count while the store answers, so losing the store does not reset it', async () => {
  configure({ DAILY_REQUEST_LIMIT: '2' });
  const server = instance();
  expect(await takes(server, 2)).toEqual([true, true]);
  store = 'down';
  expect(await takes(server, 1)).toEqual([false]);
});
