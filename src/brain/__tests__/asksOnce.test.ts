import { Assistant } from '../assistant';
import { makeDeps } from './fakes';

// "Send it, or change it?" after every small edit is what makes it feel like a
// form. It is asked once a draft; the words and who they're to are always read.
const ASK = 'Send it, or change it?';

function setup() {
  const made = makeDeps({
    people: { sarah: [{ name: 'Sarah Jones', email: 'sarah@example.com', score: 9 }], alex: [{ name: 'Alex Lee', email: 'alex@example.com', score: 9 }] },
  });
  const a = new Assistant(made.deps);
  const say = async (line: string, outcome: 'done' | 'failed' | 'interrupted' = 'done') => {
    const turn = await a.handle(line);
    turn.onSpoken?.(outcome, outcome === 'done' ? undefined : 3);
    return turn.say;
  };
  return { ...made, say };
}

it('asks once, then only reads the changed draft, and send still works', async () => {
  const { say, mail } = setup();
  await say('email sarah');
  expect(await say('running late')).toContain(ASK);
  const changed = await say('make it shorter');
  expect(changed).toMatch(/To Sarah Jones\./);
  expect(changed).toContain('make it shorter');
  expect(changed).not.toContain(ASK);
  expect(await say('send')).toMatch(/^Sent/);
  expect(mail.sent).toHaveLength(1);
});

it('asks again when they never heard it the first time', async () => {
  const { say } = setup();
  await say('email sarah');
  await say('running late', 'interrupted');
  expect(await say('make it shorter')).toContain(ASK);
});

it('asks again when it now goes to someone else', async () => {
  const { say } = setup();
  await say('email sarah');
  await say('running late');
  const moved = await say('send it to alex instead');
  expect(moved).toMatch(/To Alex Lee\./);
  expect(moved).toContain(ASK);
});

it('asks again for the next email', async () => {
  const { say } = setup();
  await say('email sarah');
  await say('running late');
  await say('send');
  await say('email alex');
  expect(await say('lunch at one')).toContain(ASK);
});
