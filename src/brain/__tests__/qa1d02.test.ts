// "I said fifteen" about a draft is a correction, not "open email number 15".
import { Assistant } from '../assistant';
import { makeDeps, INBOX } from './fakes';

const person = { name: 'Sam Okafor', email: 'sam@example.com', score: 10 };
async function drafted() {
  const fakes = makeDeps({ emails: INBOX, people: { sam: [person] } });
  const a = new Assistant(fakes.deps);
  await a.handle('check my email');
  await a.handle('email Sam');
  await a.handle('see you at 50');
  return { a, fakes };
}

it.each(['I said fifteen', 'no, fifteen', '15', 'I said 2', 'no 2', 'I meant two'])('"%s" leaves them in the draft', async (words) => {
  const { a, fakes } = await drafted();
  const before = fakes.mail.actions.length;
  await a.handle(words);
  expect(a.view().draft?.address).toBe('sam@example.com');
  expect(fakes.mail.actions).toHaveLength(before);
});

it.each(['read number two', 'number two', 'open the second one'])('"%s" still opens that email and keeps the draft', async (words) => {
  const { a } = await drafted();
  const turn = await a.handle(words);
  expect(turn.say).toMatch(/keep your draft[^]*From /);
});
