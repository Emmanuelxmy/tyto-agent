import { Assistant } from '../assistant';
import { makeDeps, type FakeEmail } from './fakes';

const MAIL: FakeEmail[] = [
  { id: 'e', from: 'Elle Vance <elle@example.com>', subject: 'Wednesday', body: 'Can you do my shift on Wednesday? It starts at 2:15pm.', minutesAgo: 5 },
  { id: 'p', from: 'Streamly Plus <hey@streamly.example>', subject: 'Your plan', body: 'Your plan renews soon. The price is £9.99 a month.', minutesAgo: 9 },
  { id: 'l', from: 'Linda Kowalski <linda@example.com>', subject: 'Casserole', body: 'Heat the oven to 350 and leave it for forty minutes.', minutesAgo: 20 },
];
const setup = (emails: FakeEmail[]) => {
  const made = makeDeps({ emails, ai: { interpret: async (text) => (/girl/.test(text) ? { command: { kind: 'gist', sender: 'that girl' } } : /oven/.test(text) ? { command: { kind: 'look', text: 'oven' } } : /cost|price/.test(text) ? { command: { kind: 'look', text: 'monthly charge' } } : null) } });
  const a = new Assistant(made.deps);
  return { ...made, a, say: async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; } };
};

it('offers the one person, not a company, when they describe a person', async () => {
  const { say } = setup(MAIL.slice(0, 2));
  await say("what's new");
  const said = await say('oh and that girl wanted something the same day yeah');
  expect(said).toContain('Elle Vance');
  expect(said).not.toContain('Streamly');
});

it('answers from the other email they have heard when only that one mentions it, and says whose', async () => {
  const { say } = setup(MAIL);
  await say('read the one from linda');
  await say('read the one from elle');
  expect(await say('and how hot does the oven need to be then')).toBe('Linda Kowalski wrote: “Heat the oven to 350 and leave it for forty minutes.”');
});

it('never picks between two emails that both mention it', async () => {
  const { say } = setup([...MAIL, { id: 'o', from: 'Olga Reed <olga@example.com>', subject: 'Repair', body: 'The oven man comes at noon.', minutesAgo: 30 }]);
  for (const who of ['linda', 'olga', 'elle']) await say(`read the one from ${who}`);
  expect(await say('and how hot does the oven need to be then')).toMatch(/I don't see .* in Elle Vance's email/);
});

it('finds the figure when they ask how much in other words', async () => {
  const { say } = setup(MAIL);
  await say('read the one from streamly');
  expect(await say('so how much does that one cost me really')).toContain('£9.99');
});
