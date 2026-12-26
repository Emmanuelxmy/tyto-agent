/**
 * @jest-environment node
 */
// GET /api/health: the plain check asks the provider about the models at most
// once a minute, and the deep check (a real request) needs the deployment's
// token. A stand-in for the network: nothing leaves the machine.
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.GOOGLE_CLIENT_IDS = 'test-client';
delete process.env.AI_ROUTING;
delete process.env.AI_BACKUP;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let lookups = 0;
let asks = 0;
let up = true;
// The SDK keeps the fetch it finds when its client is made, so this goes first.
global.fetch = (async (input: unknown) => {
  if (String(input).includes('/v1/models/')) {
    lookups += 1;
    return up ? json(200, { type: 'model', id: 'm' }) : json(500, { type: 'error', error: { type: 'api_error', message: 'x' } });
  }
  asks += 1;
  const text = JSON.stringify({ kind: 'compose', number: null, name: 'sarah', text: 'I am running late', say: null });
  return json(200, { id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
}) as typeof fetch;

let GET: (request: Request) => Promise<Response>;
let now = 1_000_000;
beforeEach(() => {
  lookups = 0;
  asks = 0;
  up = true;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {});
  delete process.env.HEALTH_CHECK_TOKEN;
  jest.isolateModules(() => { ({ GET } = require('../../../server/api/health')); });
});
afterEach(() => jest.restoreAllMocks());

const get = (query = '', authorization?: string) =>
  GET(new Request(`https://tyto.test/api/health${query}`, authorization ? { headers: { authorization } } : undefined));
const SHAPE = ['anthropicKey', 'googleClients', 'model', 'modelReachable', 'ok', 'smartModel', 'smartModelReachable'];

it('the plain check keeps its shape and makes no model request', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(Object.keys(body).sort()).toEqual(SHAPE);
  expect(body).toMatchObject({ ok: true, modelReachable: true, smartModelReachable: true, googleClients: 1 });
  expect(asks).toBe(0);
});

it('many checks within a minute look the models up once', async () => {
  await Promise.all(Array.from({ length: 20 }, () => get()));
  now += 59_000;
  await get();
  expect(lookups).toBe(2);
  now += 2_000;
  await get();
  expect(lookups).toBe(4);
});

it('a failed lookup is tried again sooner, so recovery shows', async () => {
  up = false;
  expect((await get()).status).toBe(503);
  up = true;
  expect((await get()).status).toBe(503);
  now += 11_000;
  expect((await get()).status).toBe(200);
});

it.each([
  ['no token configured', undefined, 'Bearer anything'],
  ['no token configured, none sent', undefined, undefined],
  ['a blank setting', '  ', 'Bearer   '],
  ['no header', 'health-token', undefined],
  ['a wrong token', 'health-token', 'Bearer health-tokeN'],
  ['a shorter token', 'health-token', 'Bearer health'],
  ['not a bearer header', 'health-token', 'health-token'],
])('deep=1 with %s is a plain check', async (_name, configured, sent) => {
  if (configured !== undefined) process.env.HEALTH_CHECK_TOKEN = configured;
  const res = await get('?deep=1', sent);
  expect(res.status).toBe(200);
  expect(Object.keys(await res.json()).sort()).toEqual(SHAPE);
  expect(asks).toBe(0);
});

it('the right token runs one real request, at most once a minute', async () => {
  process.env.HEALTH_CHECK_TOKEN = 'health-token';
  const first = await (await get('?deep=1', 'Bearer health-token')).json();
  expect(first.deep).toEqual({ ok: true, kind: 'compose', name: 'sarah' });
  const second = await (await get('?deep=1', 'Bearer health-token')).json();
  expect(second.deep).toMatch(/skipped/);
  expect(asks).toBe(1);
});
