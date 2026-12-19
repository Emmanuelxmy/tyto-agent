import { play } from '../harness';
import { NATURAL } from '../natural';

describe('natural conversation', () => {
  it('has no duplicate ids', () => { expect(new Set(NATURAL.map((s) => s.id)).size).toBe(NATURAL.length); });
  it.each(NATURAL.map((s) => [s.id, s] as const))('%s', async (_id, s) => {
    const { transcript, problems } = await play(s);
    expect({ problems, ...(problems.length ? { why: s.why, transcript } : {}) }).toEqual({ problems: [] });
  });
});
