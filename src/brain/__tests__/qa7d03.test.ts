import { Assistant } from '../assistant';
import type { Turn } from '../types';
import { type FakeEmail, INBOX, makeDeps } from './fakes';

const TWO: FakeEmail[] = [
  ...INBOX,
  { id: 's2', from: 'Sarah Webb <webb@example.com>', subject: 'Choir', body: 'Practice has moved.', minutesAgo: 30 },
];

function rig(emails: FakeEmail[] = INBOX) {
  const d = makeDeps({ emails });
  const a = new Assistant(d.deps);
  const hear = async (t: Turn) => { t.onSpoken?.('done'); await t.after?.(); return t.say; };
  return { ...d, a, say: async (text: string) => hear(await a.handle(text)) };
}
const trashed = (r: ReturnType<typeof rig>) => r.mail.actions.filter((x) => x.startsWith('trash:'));

describe.each(['help', 'what can I say'])('"%s" before answering "move it to the trash?"', (help) => {
  it('asks the question again, so the next "yes" answers it', async () => {
    const r = rig();
    await r.say('read the email from sarah');
    await r.say('delete it');
    const answer = await r.say(help);
    expect(answer).toMatch(/to the trash\?/);
    expect(trashed(r)).toEqual([]);
    await r.say('yes');
    expect(trashed(r)).toEqual(['trash:t-a']);
  });
});

it('"no" after that help keeps the email', async () => {
  const r = rig();
  await r.say('read the email from sarah');
  await r.say('delete it');
  await r.say('help');
  await r.say('no');
  expect(trashed(r)).toEqual([]);
});

describe('"which Sarah?"', () => {
  it.each(['help', 'yes'])('"%s" gets the question back, and it can still be answered', async (words) => {
    const r = rig(TWO);
    await r.say('reply to sarah');
    expect(await r.say(words)).toMatch(/Sarah Jones.*Sarah Webb|Sarah Webb.*Sarah Jones/);
    expect(await r.say('Webb')).toMatch(/Sarah Webb/);
  });

  it.each(['neither', 'neither of them', 'none of those'])('"%s" leaves it', async (words) => {
    const r = rig(TWO);
    await r.say('reply to sarah');
    expect(await r.say(words)).not.toMatch(/\?|missed/i);
    expect(r.a.view().draft).toBeFalsy();
  });
});
