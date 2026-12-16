jest.mock('expo-secure-store', () => ({}));
import type { Gmail } from '../api';
import { GmailError } from '../api';
import { findContacts } from '../contacts';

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
});
