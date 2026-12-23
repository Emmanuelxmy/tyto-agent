import { makeMail, type FakeEmail } from '../../brain/__tests__/fakes';
import { GmailError } from '../api';
import { clearWinner, findContacts } from '../contacts';

const MAIL: FakeEmail[] = [
  { id: 's1', from: 'Me <me@example.com>', to: 'Sarah Jones <sarah.jones@example.com>', subject: 'Plans', body: 'See you.', minutesAgo: 500, sent: true },
  { id: 'r1', from: 'Sarah Webb <webb@example.com>', subject: 'Quote', body: 'Here it is.', minutesAgo: 4000 },
];

// The fake's headers leave out From, which the real API returns.
const gmail = (over: Record<string, unknown> = {}) => {
  const { mail } = makeMail(MAIL);
  const headers = async (id: string) => [...(await mail.headers!(id, [])), { name: 'From', value: MAIL.find((e) => e.id === id)!.from }];
  return { ...mail, headers, myAddress: async () => 'me@example.com', ...over } as any;
};

describe('a contact search that only partly worked', () => {
  it('does not take the only match it saw without asking, when the search of Sent failed', async () => {
    const whole = gmail();
    const broken = gmail({ search: async (q: string, n: number) => {
      if (q.startsWith('in:sent')) throw new GmailError('server', 500);
      return whole.search(q, n);
    } });
    const found = await findContacts(broken, 'sarah');
    expect(found.map((c) => c.email)).toEqual(['webb@example.com']);
    expect(clearWinner(found)).toBeNull();
  });

  it('nor when a header lookup was rate limited', async () => {
    const whole = gmail();
    const broken = gmail({ headers: async (id: string) => {
      if (id === 's1') throw new GmailError('rate', 429);
      return whole.headers(id);
    } });
    expect(clearWinner(await findContacts(broken, 'sarah'))).toBeNull();
  });

  it('still picks the clear favourite when one email had merely been deleted', async () => {
    const whole = gmail();
    const gone = gmail({ headers: async (id: string) => {
      if (id === 'r1') throw new GmailError('not_found', 404);
      return whole.headers(id);
    } });
    expect(clearWinner(await findContacts(gone, 'sarah'))?.email).toBe('sarah.jones@example.com');
  });
});
