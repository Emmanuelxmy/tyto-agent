/**
 * @jest-environment node
 */
// What an app that sends `can` gets. The model is a stand-in: these show what it
// is asked and allowed to answer, never how well it answers.
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
for (const key of ['AI_ROUTING', 'AI_BACKUP']) delete process.env[key];

const tasks = require('../../../server/lib/tasks');
const { runTask, TaskRequest } = tasks;

type Asked = { system: string; schema: any; model: string };
async function asked(request: Record<string, unknown>): Promise<Asked> {
  let seen: Asked | undefined;
  await runTask(TaskRequest.parse(request), async (system: string, _user: string, schema: unknown, o: { model: string }) => {
    seen = { system, schema, model: o.model };
    return { kind: 'unclear', name: null, text: null, say: null, number: null };
  });
  return seen!;
}

const interpret = { task: 'interpret', v: 6, text: 'is this thing on' };
const review = { task: 'review', v: 2, text: 'sounds good', subject: '', body: 'Hi.', isReply: true };
const both = ['orient', 'repair'];
const none = { number: null, name: null, text: null, also: null };
const orient = { ...none, kind: 'orient', aspect: 'listening' };

describe('a request that says what the app can do', () => {
  it('may be answered with orient, and only with a real aspect', async () => {
    const { system, schema, model } = await asked({ ...interpret, can: both });
    expect(model).toBe('claude-sonnet-5-6');
    for (const text of ['- orient:', '- misheard:', '- not_for_me:', 'is this thing on', 'the plumber one', 'Go on.']) expect(system).toContain(text);
    expect(schema.safeParse({ ...orient, say: null, then: null }).success).toBe(true);
    expect(schema.safeParse({ ...orient, aspect: 'weather', say: null, then: null }).success).toBe(false);
    expect(schema.safeParse({ ...orient, kind: 'send', say: null, then: null }).success).toBe(false);
  });

  it('gives a draft the same choices as the main prompt', async () => {
    const { system, schema } = await asked({ ...review, can: both });
    for (const text of ['reply_all:', 'mark_unread', 'starred:', '- orient:', '"sounds good"', 'Tell her what?', 'none of their words should vanish', 'pick revise and answer']) expect(system).toContain(text);
    const answer = (command: unknown) => ({ kind: 'elsewhere', subject: null, body: null, missing: null, say: null, remember: null, command });
    for (const command of [orient, { ...none, kind: 'reply_all', aspect: null }, { ...none, kind: 'not_for_me', aspect: null }]) {
      expect(schema.safeParse(answer(command)).success).toBe(true);
    }
  });

  it('offers only what was claimed', async () => {
    const repairOnly = await asked({ ...interpret, can: ['repair'] });
    expect(repairOnly.system).not.toContain('- orient:');
    expect(repairOnly.schema.safeParse({ ...orient, say: null, then: null }).success).toBe(false);
    const unknownWord = await asked({ ...interpret, can: ['telepathy'] });
    expect(unknownWord.system).not.toMatch(/- orient:|- misheard:/);
    expect(unknownWord.schema.safeParse({ ...orient, say: null, then: null }).success).toBe(false);
  });

  it('changes nothing for an older protocol', async () => {
    expect((await asked({ ...interpret, v: 5, can: both })).system).toBe(tasks.INTERPRET5_SYSTEM);
    expect((await asked(interpret)).system).toBe(tasks.INTERPRET6_SYSTEM);
    expect((await asked(review)).system).toBe(tasks.REVIEW2_SYSTEM);
  });

  it('no longer says where buttons are on the screen', async () => {
    for (const request of [{ ...interpret, can: both }, { ...review, can: both }]) expect((await asked(request)).system).not.toContain('above Home');
  });

  it('grows by less than a sixth', () => {
    const can = { orient: true, repair: true };
    const tokens = (s: string) => Math.round(s.length / 3.1);
    const sizes = {
      interpret: [tokens(tasks.INTERPRET6_SYSTEM), tokens(tasks.interpretSystemFor(can))],
      review: [tokens(tasks.REVIEW2_SYSTEM), tokens(tasks.reviewSystemFor(can))],
    };
    process.stdout.write(`prompt tokens (old, new): ${JSON.stringify(sizes)}\n`);
    for (const [before, after] of Object.values(sizes)) expect(after).toBeLessThan(before * 1.16);
  });
});

it('every case waiting for a paid run is a request the server accepts', () => {
  const { CASES } = require('../../../server/evals/cases');
  expect(CASES.filter((c: { req: unknown }) => !TaskRequest.safeParse(c.req).success).map((c: { id: string }) => c.id)).toEqual([]);
});
