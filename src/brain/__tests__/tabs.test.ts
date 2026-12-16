import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { FakeEmail, INBOX, makeDeps } from './fakes';

// A tester heard "you're all caught up" while unread mail sat in Gmail's
// other inbox tabs. Tyto must never say that while any inbox mail is unread.

const bill: FakeEmail = { id: 'u1', tab: 'updates', from: 'City Power <bills@power.com>', subject: 'Your bill is ready', body: 'You owe 40 dollars.', minutesAgo: 30 };
const parcel: FakeEmail = { id: 'u2', tab: 'updates', from: 'Parcel Co <post@parcel.com>', subject: 'Out for delivery', body: 'Arriving today.', minutesAgo: 50 };
const sale: FakeEmail = { id: 'p1', tab: 'promotions', from: 'Shoe Shop <hi@shoes.com>', subject: 'Big sale', body: 'Half off.', minutesAgo: 120 };

describe('unread email in the other inbox tabs', () => {
  it('never says "all caught up" when only another tab has unread email', async () => {
    const { deps } = makeDeps({ emails: [bill, parcel, sale] });
    expect((await new Assistant(deps).handle('check my email')).say).toBe(
      'Nothing new in your main inbox, but you have 2 unread emails in Updates and 1 in Promotions. Want me to read them? Or say just one, like "Updates".',
    );
  });

  it('reads them out on "yes", and "yes" again opens the first', async () => {
    const { deps } = makeDeps({ emails: [sale, bill] });
    const a = new Assistant(deps);
    await a.handle('check my email');
    expect((await a.handle('yes')).say).toBe(
      'From your other tabs: 1, City Power: Your bill is ready, 30 minutes ago. 2, Shoe Shop: Big sale, 2 hours ago. Want me to read the first one? Or say a number.',
    );
    expect((await a.handle('yes')).say).toMatch(/^From City Power/);
    expect((await a.handle('next')).say).toMatch(/^From Shoe Shop/);
    expect((await a.handle('next')).say).toBe('That was the last unread email in your other tabs.');
  });

  it('mentions the other tabs up front when the main inbox has unread email too', async () => {
    const { deps } = makeDeps({ emails: [INBOX[0], bill, sale] });
    expect((await new Assistant(deps).handle('check my email')).say).toMatch(
      /^You have one unread email in your main inbox, plus 1 in Updates and 1 in Promotions\. 1, Sarah Jones/,
    );
  });

  it('offers the other tabs at the end of the main list', async () => {
    const { deps } = makeDeps({ emails: [INBOX[0], bill] });
    const a = new Assistant(deps);
    await a.handle('check my email');
    await a.handle('yes');
    expect((await a.handle('next')).say).toBe('That was the last unread email in your main inbox. You also have 1 in Updates. Want me to read it?');
    expect((await a.handle('yes')).say).toMatch(/^From your other tabs: 1, City Power/);
  });

  it.each(['next', 'more', 'read them', 'other tabs'])('takes "%s" as yes to that offer', async (reply) => {
    const { deps } = makeDeps({ emails: [bill] });
    const a = new Assistant(deps);
    await a.handle('check my email');
    expect((await a.handle(reply)).say).toMatch(/^From your other tabs: 1, City Power/);
  });

  it('offers the other tabs when "more" runs out of the list', async () => {
    const { deps } = makeDeps({ emails: [INBOX[0], bill] });
    const a = new Assistant(deps);
    await a.handle('check my email');
    expect((await a.handle('more')).say).toMatch(/You also have 1 in Updates/);
  });

  it('reads a single tab by name, then offers what is left', async () => {
    const { deps } = makeDeps({ emails: [sale, bill] });
    const a = new Assistant(deps);
    expect((await a.handle('check my promotions')).say).toMatch(/^You have one unread email in Promotions\. 1, Shoe Shop/);
    await a.handle('yes');
    expect((await a.handle('next')).say).toBe('That was the last unread email in Promotions. You also have 1 in Updates. Want me to read it?');
    expect((await a.handle('yes')).say).toMatch(/^From your other tabs: 1, City Power/);
  });

  it('says when a named tab has nothing new', async () => {
    const { deps } = makeDeps({ emails: [bill] });
    expect((await new Assistant(deps).handle('social')).say).toBe('No unread email in Social.');
  });

  it('does not keep offering a tab it has already read out', async () => {
    const { deps } = makeDeps({ emails: [bill], canModify: false });
    const a = new Assistant(deps);
    await a.handle('updates');
    await a.handle('yes');
    expect((await a.handle('next')).say).toBe('That was the last unread email in Updates.');
  });

  it('reads unread inbox mail that Gmail files under no tab at all', async () => {
    const { deps } = makeDeps({ emails: [bill] });
    deps.mail.unreadInTab = async () => ({ refs: [], hasMore: false });
    const turn = await new Assistant(deps).handle('check my email');
    expect(turn.say).toMatch(/^You have one unread email\. 1, City Power/);
  });

  it('reports the problem instead of "all caught up" when the tabs cannot be checked', async () => {
    const { deps, mail } = makeDeps({ emails: [] });
    mail.breakTabs();
    expect((await new Assistant(deps).handle('check my email')).say).toBe(new GmailError('network', 0).spoken);
  });

  it('still reads the main inbox when the tabs cannot be checked', async () => {
    const { deps, mail } = makeDeps({ emails: [INBOX[0]] });
    mail.breakTabs();
    const a = new Assistant(deps);
    expect((await a.handle('check my email')).say).toMatch(/^You have one unread email in your main inbox\. 1, Sarah Jones/);
    await a.handle('yes');
    expect((await a.handle('next')).say).toBe("That was the last unread email in your main inbox. I couldn't check your other tabs just now.");
  });

  it('only says "all caught up" when nothing in the inbox is unread', async () => {
    const { deps } = makeDeps({ emails: [{ ...bill, unread: false }, { ...INBOX[0], unread: false }] });
    expect((await new Assistant(deps).handle('check my email')).say).toBe("You're all caught up. No unread email.");
  });

  it('rounds a count it only knows part of', async () => {
    const { deps } = makeDeps({ emails: [bill] });
    const refs = Array.from({ length: 48 }, (_, i) => ({ id: 'u1', threadId: `t${i}` }));
    deps.mail.unreadInTab = async (tab) => (tab === 'updates' ? { refs, hasMore: true } : { refs: [], hasMore: false });
    expect((await new Assistant(deps).handle('check my email')).say).toMatch(/you have more than 40 unread emails in Updates\./);
  });

  it('can find email people send themselves', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    const search = jest.spyOn(deps.mail, 'search');
    await new Assistant(deps).handle('find emails about dinner');
    expect(search.mock.calls[0][0]).toBe('dinner {in:inbox -in:sent} -in:chats');
  });
});
