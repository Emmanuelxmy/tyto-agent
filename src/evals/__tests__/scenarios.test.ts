import { play } from '../harness';
import { SCENARIOS } from '../scenarios';

describe('conversations', () => {
  it('cover every area, with no duplicate ids', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
  });

  it.each(SCENARIOS.map((s) => [s.area, s.id, s] as const))('%s: %s', async (_area, _id, s) => {
    const { transcript, problems } = await play(s);
    // On failure the whole conversation is in the message.
    expect({ problems, ...(problems.length ? { why: s.why, transcript } : {}) }).toEqual({ problems: [] });
  });
});
