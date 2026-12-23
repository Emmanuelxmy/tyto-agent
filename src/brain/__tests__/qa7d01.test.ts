import { Assistant } from '../assistant';
import type { Turn } from '../types';
import { INBOX, makeDeps } from './fakes';

function rig() {
  const d = makeDeps({ emails: INBOX, ai: { draftEmail: async ({ dictation }) => ({ subject: 'S', body: dictation }) } });
  const a = new Assistant(d.deps);
  const hear = async (t: Turn) => { t.onSpoken?.('done'); await t.after?.(); return t.say; };
  const say = async (text: string) => hear(await a.handle(text));
  const replying = async () => { await say('open the latest'); await say('reply'); };
  return { ...d, a, say, replying, body: () => a.view().draft?.body ?? '' };
}

// Someone who missed "Go ahead", or has forgotten the question, asks. That used
// to become the email.
describe.each([
  'what did you say', 'pardon', 'say that again', 'can you repeat that', 'huh', 'start again',
  'what did she say', 'what was she asking', 'what did they ask me', "what's the email say", 'what am i replying to',
])('"%s" when it is their turn to say the message', (words) => {
  it('is not written as the email', async () => {
    const r = rig();
    await r.replying();
    const answer = await r.say(words);
    expect(r.body()).toBe('');
    expect(answer).toMatch(/Sarah|coffee/);
    await r.say('Thursday is fine');
    expect(r.body()).toBe('Thursday is fine');
  });

  it('can still be sent to them as words with "write that"', async () => {
    const r = rig();
    await r.replying();
    await r.say(words);
    await r.say('write that');
    expect(r.body().toLowerCase()).toContain(words.split(' ')[0]);
  });
});

it.each(['sorry', 'what do you mean', "I don't know", 'when is it'])('"%s" is still a message', async (words) => {
  const r = rig();
  await r.replying();
  await r.say(words);
  expect(r.body()).toBe(words);
});
