jest.mock('expo-secure-store', () => ({}));
import type { Gmail } from '../api';
import { GmailError } from '../api';
import { clearWinner, findContacts, matchNameScore, selfNameHints } from '../contacts';

const offline = () => Promise.reject(new GmailError('network', 0));
const mail = (over: Partial<Gmail>) => ({
  myAddress: async () => 'me@example.com',
  search: async (q: string) => (q.startsWith('in:sent') ? [{ id: '1', threadId: '1' }] : []),
  headers: async () => [{ name: 'To', value: 'Sarah Jones <sarah@example.com>' }],
  ...over,
}) as unknown as Gmail;

describe('finding a contact', () => {
  it('finds people the user has written to', async () => {
    expect(await findContacts(mail({}), 'sarah')).toEqual([{ name: 'Sarah Jones', email: 'sarah@example.com', score: 3 }]);
  });

  it('reports a dead connection rather than "nobody by that name"', async () => {
    await expect(findContacts(mail({ search: offline }), 'sarah')).rejects.toMatchObject({ code: 'network' });
    await expect(findContacts(mail({ headers: offline }), 'sarah')).rejects.toMatchObject({ code: 'network' });
  });

  it('stops after the first failed batch instead of timing out on each one', async () => {
    const refs = Array.from({ length: 15 }, (_, i) => ({ id: String(i), threadId: String(i) }));
    const headers = jest.fn(offline);
    await expect(findContacts(mail({ search: async () => refs, headers }), 'sarah')).rejects.toBeTruthy();
    expect(headers).toHaveBeenCalledTimes(5);
  });

  it('knows "myself"', async () => {
    expect(await findContacts(mail({}), 'myself')).toEqual([{ name: 'yourself', email: 'me@example.com', score: 3 }]);
  });

  it('searches for the description too', async () => {
    const search = jest.fn(async (_q: string) => [] as { id: string; threadId: string }[]);
    await findContacts(mail({ search }), 'emmanuel', 'mcgill');
    expect(search.mock.calls.map(([q]) => q)).toEqual(['in:sent to:(emmanuel mcgill)', 'from:(emmanuel mcgill) -in:sent']);
  });

  it('matches the user by their own misheard full name (e.g. "emmanuel mclaren sony")', async () => {
    const search = jest.fn(async () => [] as { id: string; threadId: string }[]);
    const results = await findContacts(
      mail({ myAddress: async () => 'emmanuel.maclaren.yansouni@gmail.com', search }),
      'emmanuel mclaren sony',
    );
    expect(results).toHaveLength(1);
    expect(results[0].email).toBe('emmanuel.maclaren.yansouni@gmail.com');
    expect(results[0].name).toBe('yourself');
  });

  it('does not falsely match the user when a different surname is spoken', async () => {
    const search = jest.fn(async () => [] as { id: string; threadId: string }[]);
    const results = await findContacts(
      mail({ myAddress: async () => 'emmanuel.maclaren.yansouni@gmail.com', search }),
      'emmanuel smith',
    );
    expect(results).toEqual([]);
  });

  it('broadens multi-word searches to the first name when iOS mangles a contact surname', async () => {
    const search = jest.fn(async (q: string) => {
      if (q === 'in:sent to:cedric') return [{ id: '42', threadId: '42' }];
      return [];
    });
    const headers = jest.fn(async () => [
      { name: 'To', value: 'Cedric Yansouni <cedric.yansouni@example.com>' },
    ]);
    const results = await findContacts(mail({ search, headers }), 'cedric sony');
    expect(results).toHaveLength(1);
    expect(results[0].email).toBe('cedric.yansouni@example.com');
    expect(results[0].name).toBe('Cedric Yansouni');
  });

  it('scores exact matches above fuzzy matches and extracts self speech hints', () => {
    const exact = matchNameScore({ name: 'MacLaren Yansouni', email: 'm@example.com' }, ['maclaren', 'yansouni']);
    const fuzzy = matchNameScore({ name: 'MacLaren Yansouni', email: 'm@example.com' }, ['mclaren', 'sony']);
    expect(exact).toBe(1);
    expect(fuzzy).toBeGreaterThan(0.7);
    expect(exact).toBeGreaterThan(fuzzy);
    expect(selfNameHints('emmanuel.maclaren.yansouni@gmail.com')).toEqual([
      'Emmanuel Maclaren Yansouni',
      'Emmanuel',
      'Maclaren',
      'Yansouni',
    ]);
  });

  it('never picks a sound-alike without asking', async () => {
    const people = (value: string) => mail({
      search: async (q: string) => (q === 'in:sent to:sarah' ? [{ id: '1', threadId: '1' }, { id: '2', threadId: '2' }] : []),
      headers: async () => [{ name: 'To', value }],
    });
    const alike = await findContacts(people('Sarah Johnston <sj@example.com>'), 'sarah johnson');
    expect(alike.map((c) => c.email)).toEqual(['sj@example.com']);
    expect(clearWinner(alike)).toBeNull();
    const exact = await findContacts(mail({}), 'sarah jones');
    expect(clearWinner(exact)?.email).toBe('sarah@example.com');
  });

  it('leaves out sound-alikes when someone has the name that was said', async () => {
    const found = await findContacts(mail({
      headers: async () => [{ name: 'To', value: 'Dana Reed <dana@example.com>, Dan Moss <dan@example.com>' }],
    }), 'dana');
    expect(found.map((c) => c.email)).toEqual(['dana@example.com']);
  });
});
