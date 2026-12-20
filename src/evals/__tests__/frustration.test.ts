import { isExplicitSend } from '../../brain/compose';
import { normalize } from '../../brain/commands';
import { CONVERSATIONS, simulate } from '../frustration';

// Conversations by people who never read the instructions. Two still need the
// AI (knowing that "the landlord" is Greenway Properties); everything else
// must finish on the phone alone.
const NEEDS_AI = new Set(['cor-undo-archive', 'amb-it']);

describe('frustration: fifty-odd unscripted conversations', () => {
  it('has unique ids and at least fifty conversations', () => {
    expect(CONVERSATIONS.length).toBeGreaterThanOrEqual(50);
    expect(new Set(CONVERSATIONS.map((c) => c.id)).size).toBe(CONVERSATIONS.length);
  });

  it.each(CONVERSATIONS.filter((c) => !NEEDS_AI.has(c.id)).map((c) => [c.id, c] as const))('%s finishes the task', async (_id, c) => {
    const r = await simulate(c);
    expect({ completed: r.completed, manners: r.manners, ...(r.completed ? {} : { transcript: r.transcript }) })
      .toEqual({ completed: true, manners: [] });
  });

  it('says it did not understand no more than four times across all of them', async () => {
    let failures = 0;
    for (const c of CONVERSATIONS) failures += (await simulate(c)).failures;
    expect(failures).toBeLessThanOrEqual(4);
  });
});

describe('what counts as being told to send', () => {
  it.each(['send', 'send it', 'Perfect, send it.', 'yes send it', 'ok send', 'great, send that', 'just send it already', 'looks good, send it please', 'go ahead and send it'])(
    '"%s" is a send', (line) => { expect(isExplicitSend(normalize(line))).toBe(true); });
  it.each(['yes', 'perfect', 'go ahead', 'looks good', "don't send it", 'no wait send it', 'actually send it', 'send it tomorrow', 'send it to Sarah instead',
    'should I send it', 'um send it', 'send it when I say so', 'yes but send it later', 'the the send', 'send me the agenda'])(
    '"%s" is not', (line) => { expect(isExplicitSend(normalize(line))).toBe(false); });
});
