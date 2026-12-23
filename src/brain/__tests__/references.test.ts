import { Assistant } from '../assistant';
import { pickExactly, refersBack } from '../references';
import { type FakeEmail, makeDeps } from './fakes';

const EMAILS: FakeEmail[] = [
  { id: 'j', from: 'Sarah Jones <sj@example.com>', subject: 'Coffee Thursday', body: 'Want to grab coffee Thursday at 3 at the Mill Cafe?', minutesAgo: 120 },
  { id: 'w', from: 'Sarah Whitlock <sw@example.com>', subject: 'Supper', body: 'Come to supper Friday at half six?', minutesAgo: 200 },
  { id: 'd', from: 'Dan Okafor <dan@example.com>', subject: 'Van', body: 'Can you bring the van Saturday at 9?', minutesAgo: 300 },
];
const summary = (from: string, subject = 'Hello') => ({ id: from, threadId: from, from: { name: from, email: `${from.split(' ')[0].toLowerCase()}@example.com` }, subject, date: 0, unread: true });

describe('choosing between two of a name', () => {
  const two = [summary('Sarah Jones'), summary('Sarah Whitlock')];
  it.each([
    ['the second sarah', 1], ['um the last sarah', 1], ['first sarah please', 0],
    ['the one from sarah whitlock', 1], ['the whitlock one', 1], ['sarah', -1], ['sarahs one', -1], ['the third sarah', -1],
  ])('"%s"', (said, i) => expect(pickExactly(two, said as string)).toBe(i));
  it('hears a possessive the recogniser dropped, without renaming James', () => {
    expect(pickExactly([summary('Dan Okafor'), summary('Sue Bell')], 'dans one')).toBe(0);
    expect(pickExactly([summary('James Hill'), summary('Jame Roe')], 'james one')).toBe(0);
    expect(pickExactly([summary('Bill Hart')], 'bills')).toBe(-1);
  });
  it('"the second sarah" is not a guess when one of them isn\'t a Sarah', () => {
    expect(pickExactly([summary('Dan Okafor'), ...two], 'the second sarah')).toBe(-1);
  });
});

describe('words that point back', () => {
  it.each(['the same as before', 'the same', 'same again', 'the same thing', 'what i said last time', 'what i told tom', 'the same as tom', 'that again'])(
    '"%s"', (words) => expect(refersBack(words)).toBe(true));
  it.each(['the same time works', 'same here', 'the same day as last week is fine', 'what i said was wrong sorry', 'that again would be lovely'])(
    'but "%s" is a message', (words) => expect(refersBack(words)).toBe(false));
});

// Who "her", "that" and "the other one" mean survives a question in between.
describe('context across a side question', () => {
  const run = async (...words: string[]) => {
    const { deps } = makeDeps({ emails: EMAILS.map((e) => ({ ...e })) });
    const a = new Assistant(deps);
    let said = '';
    for (const w of words) {
      const turn = await a.handle(w);
      turn.onSpoken?.('done');
      await turn.after?.();
      said = turn.say;
    }
    return said;
  };
  it('the choice is still open after "what time is it"', async () => {
    expect(await run('check my email', 'what did sarah say', 'um hang on what time is it', 'the second one')).toMatch(/^Sarah Whitlock/);
  });
  it('and "the second sarah" answers it', async () => {
    expect(await run('check my email', 'what did sarah say', 'can you slow down', 'the second sarah')).toMatch(/^Sarah Whitlock/);
  });
  it('"her" is still her after changing speed', async () => {
    expect(await run('check my email', 'read sarah jones', 'faster', 'what time did she say', 'reply to her saying see you there')).toMatch(/^Your reply to Sarah Jones\./);
  });
  it('"the other one" after hearing one again', async () => {
    expect(await run('check my email', 'what did sarah say', 'the first one', 'say that again', 'no the other one')).toMatch(/From Sarah Whitlock/);
  });
  it('a reply survives asking what he said, and is read back before it can go', async () => {
    const words = ['check my email', 'read dan', 'reply saying i can do nine', 'what did he say again', 'send it'];
    expect(await run(...words)).toMatch(/^Let me read it back first\. Your reply to Dan Okafor\./);
    expect(await run(...words, 'send it')).toBe('Sent your reply to Dan Okafor.');
  });
});
