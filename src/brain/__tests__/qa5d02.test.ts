import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

// Tyto says "try again". Saying it back must do the thing again.
const rig = () => {
  const made = makeDeps({ emails: INBOX });
  let down = false;
  const mail = Object.fromEntries(Object.entries(made.deps.mail as Record<string, any>).map(([name, fn]) => [name, async (...args: unknown[]) => {
    if (down) throw new GmailError('network', 0);
    return fn(...args);
  }]));
  const a = new Assistant({ ...made.deps, mail: mail as any });
  return { a, offline: (v: boolean) => { down = v; } };
};

describe('"try again" after Gmail failed', () => {
  it.each([
    ["what's new", /3 unread/],
    ['find the email about dinner', /Call me/],
    ['read the email from Sarah', /coffee/i],
    ['read them all', /coffee/i],
  ])('repeats "%s"', async (request, answer) => {
    const { a, offline } = rig();
    offline(true);
    expect((await a.handle(request)).say).toMatch(/try again/i);
    offline(false);
    expect((await a.handle('try again')).say).toMatch(answer);
  });

  it('keeps repeating it while it keeps failing', async () => {
    const { a, offline } = rig();
    offline(true);
    await a.handle("what's new");
    await a.handle('try again');
    offline(false);
    expect((await a.handle('try again please')).say).toMatch(/3 unread/);
  });

  it('forgets it once something else has been asked', async () => {
    const { a, offline } = rig();
    offline(true);
    await a.handle("what's new");
    offline(false);
    await a.handle('read the email from Sarah');
    expect((await a.handle('try again')).say).not.toMatch(/3 unread/);
  });

  it('looks the recipient up again instead of treating the words as a name', async () => {
    const made = makeDeps({ people: { priya: [{ name: 'Priya Rao', email: 'priya@example.com', score: 3 }] } });
    let down = true;
    const find = made.deps.contacts.find;
    made.deps.contacts.find = async (name) => { if (down) throw new GmailError('network', 0); return find(name); };
    const a = new Assistant(made.deps);
    await a.handle('email Priya');
    down = false;
    expect((await a.handle('try again')).say).toMatch(/To Priya Rao/);
  });
});
