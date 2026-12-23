import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

// The whole message said in one breath, and something gets in the way while
// Tyto is still writing it up: a pause, a call, Home, an impatient tap.
const rig = () => {
  const slow = new Promise<never>(() => {});
  const { deps } = makeDeps({ emails: INBOX, ai: { draftEmail: () => slow }, people: { priya: [{ name: 'Priya Shah', email: 'priya@example.com', score: 9 }] } });
  let kept: any = null;
  deps.account.id = async () => 'me';
  deps.drafts = { get: async () => kept, set: async (_id, d) => { kept = JSON.parse(JSON.stringify(d)); }, clear: async () => { kept = null; } };
  deps.pendingSend = { get: async () => null, set: async () => {}, clear: async () => {} };
  return { a: new Assistant(deps), deps, saved: () => JSON.stringify(kept ?? '') };
};
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); };
const REPLY = 'reply to Sarah saying I can do Thursday at three but not before';

describe('a message said in one breath, interrupted while it is written up', () => {
  it.each([REPLY, 'write to Priya saying the keys are under the blue pot'])('a pause keeps the words: %s', async (said) => {
    const { a } = rig();
    const stop = new AbortController();
    void a.handle(said, { signal: stop.signal });
    await settle();
    stop.abort();
    a.onSessionEnd();
    await settle();
    expect(a.opener(true).say).toMatch(/not before|blue pot/);
  });

  it('is on the phone before the write-up comes back, in case iOS closes Tyto', async () => {
    const { a, deps, saved } = rig();
    void a.handle(REPLY);
    await settle();
    expect(saved()).toMatch(/not before/);
    const next = new Assistant(deps);
    await next.loadPendingSend();
    expect(next.opener().say).toMatch(/not before/);
  });

  it('Home keeps them and says so', async () => {
    const { a } = rig();
    void a.handle(REPLY);
    await settle();
    expect((await a.goHome()).say).toBe('Home. Draft saved.');
  });
});
