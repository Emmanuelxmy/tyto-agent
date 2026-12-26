/**
 * @jest-environment node
 */
// The server's own code and the installed Anthropic SDK, with a stand-in for
// the network: nothing here leaves the machine. Needs `npm install` in server/.
// `require` keeps the server's types out of the app's typecheck.

process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.GOOGLE_CLIENT_IDS = 'test-client';
delete process.env.AI_ROUTING;
delete process.env.DAILY_REQUEST_LIMIT;

type Reply = () => Response | Promise<Response>;
let anthropic: Reply = () => { throw new Error('unexpected model call'); };
const requests: { url: string; init: any }[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let subject = 'person-1';

// The SDK keeps the fetch it finds when its client is made, so this goes first.
global.fetch = (async (input: any, init: any) => {
  const url = String(input?.url ?? input);
  requests.push({ url, init });
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return json(200, { aud: 'test-client', iss: 'accounts.google.com', sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 });
  }
  return anthropic();
}) as typeof fetch;

const message = (text: string, stop = 'end_turn') => () => json(200, {
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', stop_reason: stop, stop_sequence: null,
  content: text ? [{ type: 'text', text }] : [], usage: { input_tokens: 100, output_tokens: 20 },
});

const { runTask, TaskRequest, RefusedError } = require('../../../server/lib/tasks');
const { POST } = require('../../../server/api/ai');
const { GET } = require('../../../server/api/health');

let logged: string[] = [];
beforeEach(() => {
  requests.length = 0;
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation((...a) => { logged.push(a.join(' ')); });
});
afterEach(() => jest.restoreAllMocks());

const draftRequest = { task: 'draft', v: 2, dictation: 'see you at noon', isReply: false };
let token = 0;
const post = (body: unknown) => POST(new Request('https://tyto.test/api/ai', {
  method: 'POST', headers: { authorization: `Bearer test-token-${token += 1}` }, body: typeof body === 'string' ? body : JSON.stringify(body),
}));

describe('bad model output', () => {
  it('a finished answer comes through', async () => {
    anthropic = message(JSON.stringify({ subject: 'Noon', body: 'See you at noon.' }));
    const res = await post(draftRequest);
    expect(await res.json()).toEqual({ ok: true, result: { subject: 'Noon', body: 'See you at noon.' } });
  });

  it('a refusal in plain words is reported as a refusal', async () => {
    anthropic = message('I cannot help with ZEBRASENTINEL.', 'refusal');
    await expect(runTask(TaskRequest.parse(draftRequest))).rejects.toBeInstanceOf(RefusedError);
    const res = await post(draftRequest);
    expect(await res.json()).toEqual({ ok: false, error: 'refused' });
  });

  it.each([
    ['cut off', '{"subject":"Noon","body":"ZEBRASENTINEL see', 'max_tokens'],
    ['not JSON', 'ZEBRASENTINEL is what they said', 'end_turn'],
    ['wrongly typed', '{"subject":7,"body":["ZEBRASENTINEL"]}', 'end_turn'],
    ['empty', '', 'end_turn'],
  ])('%s: fails cleanly, and no words reach the logs', async (_name, text, stop) => {
    anthropic = message(text, stop);
    const res = await post(draftRequest);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(logged.join('\n')).not.toMatch(/ZEBRA/);
    // The tokens were spent, so they are still counted.
    expect(logged.filter((l) => l.includes('"at":"ai"'))).toHaveLength(2);
  });

  it('rejects oversized and malformed requests without calling a model', async () => {
    for (const body of ['not json', { task: 'draft', dictation: 'a'.repeat(6001) }, { task: 'send' }, { task: 'interpret', text: 4 }]) {
      const res = await post(body);
      expect(res.status).toBe(400);
    }
    expect(requests.filter((r) => !r.url.includes('tokeninfo'))).toHaveLength(0);
  });
});

describe('every call has a deadline', () => {
  const plain = () => TaskRequest.parse({ task: 'interpret', v: 4, text: "what's new" });
  const answer = { kind: 'check_inbox', number: null, name: null, text: null, say: null, then: null };
  type Seen = { model: string; timeoutMs?: number };
  const via = (seen: Seen[], behave: (o: Seen) => unknown) => async (_s: string, _u: string, _z: unknown, o: Seen) => { seen.push(o); return behave(o); };

  it('a plain command that the fast model fails on goes to the smart one', async () => {
    const seen: Seen[] = [];
    const result = await runTask(plain(), via(seen, (o) => {
      if (o.model.includes('haiku')) throw new Error('overloaded');
      return answer;
    }));
    expect(result).toEqual(answer);
    expect(seen.map((o) => o.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6']);
    for (const o of seen) expect(o.timeoutMs).toBeGreaterThan(0);
    expect(seen[0].timeoutMs).toBeLessThanOrEqual(5000);
  });

  it.each(['sonnet-first', 'legacy'])('%s never waits past the time the request has left', async (policy) => {
    for (const req of [plain(), TaskRequest.parse(draftRequest), TaskRequest.parse({ task: 'confirm', text: 'yes', subject: 's', body: 'b' })]) {
      const seen: Seen[] = [];
      await runTask(req, via(seen, () => answer), policy, Date.now() + 3000);
      for (const o of seen) {
        expect(o.timeoutMs).toBeGreaterThan(0);
        expect(o.timeoutMs).toBeLessThanOrEqual(3000);
      }
    }
  });

  it('an app that asks for version 6 hears about the new kinds; older apps get what they always did', async () => {
    const prompts: string[] = [];
    const run = (v: number) => runTask(TaskRequest.parse({ task: 'interpret', v, text: 'reply to all of them and star it' }), async (system: string, _u: string, schema: any) => {
      prompts.push(system);
      return schema.safeParse({ kind: 'reply_all', number: null, name: null, text: null, also: null, say: null, then: null }).success;
    });
    expect(await run(6)).toBe(true);
    expect(await run(5)).toBe(false);
    expect(prompts[0]).toMatch(/reply_all: answer everyone[\s\S]*starred: hear/);
    expect(prompts[1]).not.toMatch(/reply_all|mark_unread/);
  });

  it('the sign-in check cannot hang', async () => {
    anthropic = message(JSON.stringify({ subject: 'Noon', body: 'See you at noon.' }));
    await post(draftRequest);
    expect(requests.find((r) => r.url.includes('tokeninfo'))?.init?.signal).toBeDefined();
  });
});

describe('the daily limit', () => {
  const limitWith = (value: string) => {
    let allow: (sub: string) => boolean = () => false;
    process.env.DAILY_REQUEST_LIMIT = value;
    jest.isolateModules(() => { allow = require('../../../server/lib/limits').allowRequest; });
    delete process.env.DAILY_REQUEST_LIMIT;
    return [1, 2, 3].map(() => allow('someone'));
  };

  it('falls back to the default when the setting is blank or not a number', () => {
    expect(limitWith('')).toEqual([true, true, true]);
    expect(limitWith('four hundred')).toEqual([true, true, true]);
  });

  it('honours a number, including none at all', () => {
    expect(limitWith('2')).toEqual([true, true, false]);
    expect(limitWith('0')).toEqual([false, false, false]);
  });

  it('is answered with 429', async () => {
    subject = 'heavy-user';
    anthropic = message(JSON.stringify({ subject: 'Noon', body: 'Noon.' }));
    let last = new Response();
    for (let i = 0; i <= 400; i += 1) last = await post('not json');
    subject = 'person-1';
    expect(last.status).toBe(429);
  });
});

describe('the health check', () => {
  it('does not pass on the provider’s error text', async () => {
    let calls = 0;
    anthropic = () => {
      calls += 1;
      // The two model lookups succeed; the deep request then fails.
      return calls <= 2 ? json(200, { type: 'model', id: 'm' }) : json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'organization ORGSENTINEL' } });
    };
    process.env.HEALTH_CHECK_TOKEN = 'health-token';
    const res = await GET(new Request('https://tyto.test/api/health?deep=1', { headers: { authorization: 'Bearer health-token' } }));
    delete process.env.HEALTH_CHECK_TOKEN;
    const body = await res.json();
    expect(body.deep.ok).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/ORGSENTINEL/);
  });
});

// Request shapes copied from earlier builds of src/ai/client.ts.
describe('older app builds against this server', () => {
  const accepted = [
    { task: 'interpret', text: 'next', asked: '', situation: '' },
    { task: 'interpret', v: 2, text: 'next', asked: '', situation: '', recent: ['a', 'b', 'c'] },
    { task: 'interpret', v: 3, text: 'next', asked: '', situation: '', recent: [] },
    { task: 'confirm', text: 'yes but shorter', subject: '', body: 'Hi.' },
    { task: 'draft', dictation: 'see you', isReply: true },
    { task: 'draft', v: 2, dictation: 'see you', isReply: true, greet: true },
    { task: 'revise', subject: '', body: 'Hi.', instruction: 'shorter', isReply: true },
    { task: 'revise', v: 2, subject: '', body: 'Hi.', instruction: 'shorter', isReply: true, said: ['hi'] },
    { task: 'review', text: 'warmer', subject: '', body: 'Hi.', isReply: true },
  ];
  it.each(accepted)('accepts $task $v', (request) => {
    expect(TaskRequest.safeParse(request).success).toBe(true);
  });
});
