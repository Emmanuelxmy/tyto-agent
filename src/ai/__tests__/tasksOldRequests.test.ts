/**
 * @jest-environment node
 */
// The server is shared with apps testers already have. For a request without
// `can`, every byte sent to the model (prompt, user message, schema, model,
// effort) must be what commit 784ebdb sent. The fixture holds hashes of those
// bytes, recorded from 784ebdb's server/ with the real SDK and no network:
//   RECORD_OLD_REQUESTS=1 npx jest tasksOldRequests   (on 784ebdb only)
import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
for (const key of ['AI_ROUTING', 'AI_SMART_EFFORT', 'AI_WRITE_EFFORT', 'AI_CACHE_TTL', 'AI_FAST_MODEL', 'AI_SMART_MODEL', 'AI_BACKUP']) delete process.env[key];

let bodies: string[] = [];
let answer = '{}';
// The SDK keeps the fetch it finds when its client is made, so this goes first.
global.fetch = (async (_input: unknown, init: { body: string }) => {
  bodies.push(init.body);
  return new Response(JSON.stringify({
    id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: answer }], usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const { runTask, TaskRequest } = require('../../../server/lib/tasks');

const none = { number: null, name: null, text: null };
const ANSWERS: Record<string, object> = {
  interpret: { kind: 'next', ...none, say: null, then: null, also: null },
  confirm: { kind: 'unclear', instruction: null },
  draft: { subject: 'Noon', body: 'See you at noon.' },
  review: { kind: 'unclear', subject: null, body: null, missing: null, say: null, remember: null, command: null },
  revise: { subject: 'Noon', body: 'See you at noon.', missing: null },
};

const extras = { asked: 'Tyto asked whether to check their email.', situation: 'An email is open.' };
const writing = { greet: true, style: ['No exclamation marks.'] };
const said = ['see you then', 'make it warmer'];
const log = ['Tyto read a list.'];
const hints = 'It mentions a time.';
const draft = { subject: 'Noon', body: 'See you at noon.' };

const OLD_REQUESTS: Record<string, Record<string, unknown>> = {
  interpret1: { task: 'interpret', text: 'what did they want' },
  'interpret1 full': { task: 'interpret', text: 'what did they want', ...extras },
  ...Object.fromEntries([2, 3, 4, 5, 6].flatMap((v) => [
    [`interpret${v}`, { task: 'interpret', v, text: 'what did they want' }],
    [`interpret${v} full`, { task: 'interpret', v, text: 'what did they want', ...extras, recent: ['a', 'b', 'c', 'd'], log }],
  ])),
  'interpret6 plain': { task: 'interpret', v: 6, text: "what's new" },
  confirm: { task: 'confirm', text: 'yes but shorter', ...draft },
  draft1: { task: 'draft', dictation: 'see you', isReply: true },
  draft2: { task: 'draft', v: 2, dictation: 'see you', isReply: false },
  'draft2 full': { task: 'draft', v: 2, dictation: 'see you', isReply: true, hints, ...writing },
  review1: { task: 'review', text: 'warmer', ...draft },
  'review1 full': { task: 'review', text: 'warmer', ...draft, isReply: true, said, ...writing },
  review2: { task: 'review', v: 2, text: 'warmer', ...draft },
  'review2 full': { task: 'review', v: 2, text: 'warmer', ...draft, isReply: true, said, log, hints, situation: 'A reply is being written.', ...writing },
  revise1: { task: 'revise', subject: '', body: 'Hi.', instruction: 'shorter', isReply: true },
  revise2: { task: 'revise', v: 2, subject: 'Noon', body: 'Hi.', instruction: 'shorter' },
  'revise2 full': { task: 'revise', v: 2, subject: '', body: 'Hi.', instruction: 'shorter', isReply: true, said, hints, ...writing },
};

const FIXTURE = join(__dirname, 'oldRequests.784ebdb.json');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

async function record(request: Record<string, unknown>, policy: string): Promise<string[]> {
  bodies = [];
  answer = JSON.stringify(ANSWERS[request.task as string]);
  const parsed = TaskRequest.parse(request);
  await runTask(parsed, undefined, policy);
  return [hash(JSON.stringify(parsed)), ...bodies.map(hash)];
}

beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });

async function recordAll() {
  const out: Record<string, string[]> = {};
  for (const [name, request] of Object.entries(OLD_REQUESTS)) {
    for (const policy of ['sonnet-first', 'legacy']) out[`${name} / ${policy}`] = await record(request, policy);
  }
  return out;
}

it('builds, for every request older apps send, exactly what 784ebdb built', async () => {
  const now = await recordAll();
  if (process.env.RECORD_OLD_REQUESTS) writeFileSync(FIXTURE, `${JSON.stringify(now, null, 1)}\n`);
  for (const recorded of Object.values(now)) expect(recorded.length).toBeGreaterThanOrEqual(2);
  expect(now).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
});
