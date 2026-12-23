// The email a reply answers must follow the draft that is open: after another
// reply, and after iOS closed Tyto. Otherwise "what did she say" reads someone
// else's email and "reply to everyone" copies in someone else's people.
const mockKeys = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeys.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeys.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeys.delete(k); },
}));

import { Assistant } from '../assistant';
import { secureDraftStore } from '../draftStore';
import { securePendingSendStore } from '../pendingSend';
import { type FakeEmail, makeDeps } from './fakes';

const EMAILS: FakeEmail[] = [
  { id: 's', from: 'Sarah Jones <sarah@example.com>', subject: 'Coffee', body: 'Want coffee Thursday at 3?', minutesAgo: 60 },
  { id: 'n', from: 'Nisha Rao <nisha@example.com>', to: 'Me <me@example.com>, Tom Hale <tom@example.com>', subject: 'Rota', body: 'Who can water on Sunday?', minutesAgo: 90 },
];
const tick = () => new Promise((r) => setTimeout(r, 5));

async function launch() {
  const made = makeDeps({ emails: EMAILS });
  made.deps.account.id = async () => 'acct-1';
  (made.deps.mail as any).myAddress = async () => 'me@example.com';
  made.deps.drafts = secureDraftStore;
  made.deps.pendingSend = securePendingSendStore;
  const a = new Assistant(made.deps);
  await a.loadPendingSend();
  const say = async (t: string) => { const turn = await a.handle(t); turn.onSpoken?.('done'); return turn.say; };
  return { ...made, a, say };
}

beforeEach(() => mockKeys.clear());

it('answers about, and copies from, the email this draft replies to, not the last one replied to', async () => {
  const p = await launch();
  await p.say('reply to Sarah');
  await p.say('Thursday works');
  await p.say('read the email from Nisha');
  await p.say('reply');
  await p.say('I can water');
  await p.say('send it');
  await p.say('my draft');
  expect(await p.say('what did she say')).toMatch(/coffee/i);
  await p.say('reply to everyone');
  await p.say('send it');
  await p.say('send it');
  expect(p.mail.sent[1].msg.to).toBe('sarah@example.com');
  expect(p.mail.sent[1].msg.cc ?? []).toEqual([]);
});

it('still knows the original email after a restart', async () => {
  const one = await launch();
  await one.say('reply to Nisha');
  await one.say('I can water');
  await one.say('reply to everyone');
  await tick();
  const two = await launch();
  two.a.opener().onSpoken?.('done');
  expect(await two.say('what did she say')).toMatch(/water on Sunday/i);
  await two.say('just Nisha');
  await two.say('send it');
  await two.say('send it');
  expect(two.mail.sent).toHaveLength(1);
  expect(two.mail.sent[0].msg.cc ?? []).toEqual([]);
});
