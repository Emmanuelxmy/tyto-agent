// WALK-004: "there's also no intro how to use it or anything". A new person
// learns by doing one real thing, and hears how to cut in when it first matters.
import { Assistant } from '../assistant';
import { INBOX, makeDeps, type FakeEmail } from './fakes';

const LONG: FakeEmail = { id: 'l', from: 'Nora Bell <nora@x.example>', subject: 'The hall', minutesAgo: 5, body: 'Hello. ' + 'The committee went through every room in the building and wrote down what needs doing before spring. '.repeat(5) };
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

function rig(stage: 0 | 1 | 2 = 0, emails: FakeEmail[] = INBOX) {
  const kept = { stage: stage as number };
  const made = makeDeps({ emails });
  const start = () => new Assistant({ ...made.deps, intro: { stage: () => kept.stage, reached: (n) => { kept.stage = Math.max(kept.stage, n); } } });
  return { kept, start, a: start() };
}

it('opens with one thing to do, short enough to take in', () => {
  const { say } = rig().a.opener();
  expect(say).toBe('After the tone, say: check my email.');
  expect(words(say)).toBeLessThanOrEqual(15); // about six seconds
});

it('doing it gives a real result, and the introduction is over for good', async () => {
  const r = rig();
  r.a.opener();
  expect((await r.a.handle('check my email')).say).toMatch(/3 unread emails/);
  expect(r.kept.stage).toBe(1);
  expect(r.start().opener().say).not.toMatch(/After the tone/);
});

it('any other request does just as well', async () => {
  const r = rig();
  r.a.opener();
  await r.a.handle('what did sarah say');
  expect(r.kept.stage).toBe(1);
});

it('says what to say again, not "take your time", while they have not managed it', async () => {
  const r = rig();
  r.a.opener();
  expect(r.a.onSilence(1).say).toBe("Whenever you're ready, say: check my email.");
  await r.a.handle('mumble frotz');
  expect(r.kept.stage).toBe(0);
  expect(r.start().opener().say).toMatch(/After the tone/);
});

it('teaches cutting in once, the first time there is something long to cut into', async () => {
  const r = rig(1, [LONG, ...INBOX]);
  const read = async () => (await r.a.handle('read the email from nora')).say;
  expect(await read()).toMatch(/^Tap any time to cut in\. From Nora Bell/);
  expect(await read()).not.toMatch(/cut in/);
  expect(r.kept.stage).toBe(2);
});

it('says double-tap when VoiceOver is on', async () => {
  const r = rig(1, [LONG]);
  expect((await r.a.handle('read the email from nora', { voiceOverRunning: true })).say).toMatch(/^Double-tap any time to cut in\./);
});

it.each(['how do i use this', 'how does this work', 'play the introduction', 'start the intro again'])('"%s" plays it again', async (line) => {
  const r = rig(2);
  const { say } = await r.a.handle(line);
  expect(say).toBe("I read your email out and write your replies. After the tone, say: check my email.");
  expect(words(say)).toBeLessThanOrEqual(16);
});

it('someone who already knows Tyto hears none of it', () => {
  expect(rig(2).a.opener().say).toBe('Good afternoon.');
});
