// Tyto asks "could you spell it": the ways people spell must be understood.
import { Assistant } from '../assistant';
import { makeDeps } from './fakes';

const priya = { name: 'Priya Raman', email: 'priya@example.com', score: 10 };

it.each(['P R I Y A', 'papa romeo india yankee alpha', 'P for papa R I Y A', "it's spelled P R I Y A", 'spelled P R I Y A', 'P as in Peter, R, I, Y, A'])('"%s" finds Priya', async (spelled) => {
  const a = new Assistant(makeDeps({ people: { priya: [priya] } }).deps);
  await a.handle('email Pria');
  await a.handle(spelled);
  expect(a.view().draft?.address).toBe('priya@example.com');
});

it.each(['Charlie Echo', 'Victoria Alpha Smith'])('a name made of ordinary words ("%s") is still a name', async (name) => {
  const who = { name, email: 'who@example.com', score: 10 };
  const a = new Assistant(makeDeps({ people: { [name.toLowerCase()]: [who] } }).deps);
  await a.handle('email Pria');
  await a.handle(name);
  expect(a.view().draft?.address).toBe('who@example.com');
});
