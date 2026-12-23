// A name the recognizer spells differently: Gmail matches whole words only, so
// the lookup has to look through recent mail, and always confirm what it finds.
import { clearWinner, findContacts } from '../contacts';
import type { Gmail } from '../api';

const PEOPLE = ['Sarah Jones <sarah.jones@example.com>', 'Priya Raman <priya@example.com>', 'Joanne Price <jp@example.com>'];
const gmail = (): Gmail => ({
  myAddress: async () => 'me@example.com',
  search: async (q: string) => {
    const term = q.match(/(?:from|to):(?:"([^"]+)"|\(([^)]+)\)|(\S+))/);
    const want = (term?.[1] ?? term?.[2] ?? term?.[3])?.toLowerCase().split(' ');
    return PEOPLE.map((p, i) => ({ p, id: String(i), threadId: `t${i}` }))
      .filter(({ p }) => !want || want.every((w) => p.toLowerCase().split(/[^a-z]+/).includes(w)));
  },
  headers: async (id: string, fields: string[]) => fields.map((name) => ({ name, value: PEOPLE[Number(id)] })),
} as unknown as Gmail);

it.each([['Sara', 'sarah.jones@example.com'], ['Pria', 'priya@example.com'], ['Ann', 'jp@example.com']])('"%s" offers a person but never picks them unasked', async (heard, email) => {
  const found = await findContacts(gmail(), heard);
  expect(found.map((c) => c.email)).toContain(email);
  expect(clearWinner(found)).toBeNull();
});

it('a name heard right is still taken without a question', async () => {
  expect(clearWinner(await findContacts(gmail(), 'Sarah'))?.email).toBe('sarah.jones@example.com');
});

it('a word like nobody is offered nobody', async () => {
  expect(await findContacts(gmail(), 'sandwich')).toEqual([]);
});
