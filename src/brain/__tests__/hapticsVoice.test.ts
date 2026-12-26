// Haptics by voice: answered on the phone, and nothing else moves.
import { Assistant } from '../assistant';
import { matchCommand } from '../commands';
import { INBOX, makeContacts, makeDeps } from './fakes';

function setup({ on = true } = {}) {
  let haptics = on;
  const dictated: string[] = [];
  const asked: string[] = [];
  const d = makeDeps({
    emails: INBOX,
    ai: {
      draftEmail: async ({ dictation }) => { dictated.push(dictation); return { subject: 'Hello', body: dictation.trim() }; },
      interpret: async (text: string) => { asked.push(text); return null; },
    },
  });
  d.deps.contacts = makeContacts({ emmanuel: [{ name: 'Emmanuel Roy', email: 'emmanuel@example.com', score: 1 }] }).deps;
  d.deps.haptics = { enabled: () => haptics, setEnabled: async (v) => { haptics = v; } };
  const a = new Assistant(d.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    return turn;
  };
  return { say, mail: d.mail, dictated, asked, haptics: () => haptics };
}

it.each([
  ['turn haptics off', false], ['turn off haptics', false], ['turn the vibrations off', false], ['turn off vibrations', false], ['please turn off the vibration', false], ['haptics off', false], ['turn off haptic feedback', false],
  ['turn haptics on', true], ['turn on haptics', true], ['turn vibrations on', true], ['turn the haptics back on', true], ['vibrations on', true],
])('"%s" is understood on the phone', (words, on) => {
  expect(matchCommand(words)).toEqual({ kind: 'haptics', on });
});

it.each(['are haptics on', 'are the haptics on', 'are vibrations on', 'is vibration on', 'are haptics off'])('"%s" asks', (words) => {
  expect(matchCommand(words)).toEqual({ kind: 'haptics_status' });
});

it.each([
  'turn off the vibration on your phone',
  'tell her to turn off the vibrations',
  'can you turn off vibrations on the dryer',
  'turn haptics off before the meeting',
  'reply saying turn off the vibration',
  'the haptics are off',
  'archive the email about vibrations',
])('"%s" is not about Tyto', (words) => {
  expect(matchCommand(words)?.kind ?? '').not.toMatch(/^haptics/);
});

it('turns off and on, says so, and answers the question', async () => {
  const t = setup();
  expect((await t.say('are haptics on')).say).toMatch(/haptics are on/i);
  expect((await t.say('turn vibrations off')).say).toBe('Okay, haptics are off.');
  expect(t.haptics()).toBe(false);
  expect((await t.say('are haptics on')).say).toMatch(/haptics are off/i);
  expect((await t.say('turn haptics on')).say).toBe('Okay, haptics are on.');
  expect(t.haptics()).toBe(true);
  expect(t.asked).toEqual([]);
});

it('"what can I change?" mentions it', async () => {
  const t = setup();
  expect((await t.say('what can I change')).say).toMatch(/haptics/);
});

it('keeps the open email', async () => {
  const t = setup();
  await t.say('open the latest');
  await t.say('turn haptics off');
  const reply = await t.say('reply saying sounds good');
  expect(reply.say).toMatch(/sounds good/i);
});

it('keeps a draft under review without sending it', async () => {
  const t = setup();
  await t.say('Send an email to Emmanuel, subject Test. Hello there.');
  expect((await t.say('turn haptics off')).say).toMatch(/haptics are off/i);
  expect(t.haptics()).toBe(false);
  expect(t.mail.sent).toHaveLength(0);
  expect((await t.say('read it back')).say).toContain('To Emmanuel Roy. Subject: Test. Hello there.');
  await t.say('send');
  expect(t.mail.sent).toHaveLength(1);
});

it('does not answer a pending trash question by itself', async () => {
  const t = setup();
  await t.say('open the latest');
  expect((await t.say('delete it')).say).toMatch(/trash\?/);
  expect((await t.say('turn off vibrations')).say).toBe('Okay, haptics are off.');
  expect(t.mail.actions.filter((x) => x.startsWith('trash'))).toEqual([]);
});

it('dictated words stay dictated', async () => {
  const t = setup();
  await t.say('Send an email to Emmanuel subject Phones');
  const review = await t.say('turn off vibrations');
  expect(t.haptics()).toBe(true);
  expect(review.say).toContain('turn off vibrations');
  expect(t.dictated).toEqual(['turn off vibrations']);
});
