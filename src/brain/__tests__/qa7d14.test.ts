import { Assistant } from '../assistant';
import type { Turn } from '../types';
import { type FakeEmail, INBOX, makeDeps } from './fakes';

const OLDER: FakeEmail = { id: 'old', from: 'Me <me@example.com>', to: 'Sarah Jones <sarah@example.com>', subject: 'Photos', body: 'Here they are.', minutesAgo: 60 * 30, sent: true };

function rig() {
  const d = makeDeps({ emails: [...INBOX, OLDER], ai: { draftEmail: async ({ dictation }) => ({ subject: 'S', body: dictation }) } });
  const a = new Assistant(d.deps);
  const hear = async (t: Turn) => { t.onSpoken?.('done'); await t.after?.(); return t.say; };
  return { ...d, a, say: async (text: string) => hear(await a.handle(text)) };
}

// "The last email you sent to Sarah ... went yesterday" is heard as yes.
it.each(['did it go', 'did I send it', 'is it gone'])('"%s" after setting a reply aside says it has not gone', async (q) => {
  const r = rig();
  await r.say('open the latest');
  await r.say('reply saying Thursday is fine');
  await r.say('leave it');
  const answer = await r.say(q);
  expect(answer).toMatch(/^No\b.*draft to Sarah Jones.*not sent/);
  expect(r.mail.sent).toHaveLength(0);
});

it('with nothing set aside, Sent is still looked in', async () => {
  const r = rig();
  expect(await r.say('did it go')).toMatch(/Photos/);
});

it('after a real send with another draft set aside, Sent is still looked in', async () => {
  const r = rig();
  await r.say('open the latest');
  await r.say('reply saying Thursday is fine');
  await r.say('send it');
  expect(r.mail.sent).toHaveLength(1);
  await r.say('reply saying see you soon');
  await r.say('leave it');
  expect(await r.say('did it go')).toMatch(/last email you sent|was sent just now/);
});
