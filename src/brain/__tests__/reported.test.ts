import emails from '../../evals/retelling.json';
import type { MailMessage } from '../../gmail/api';
import { digest } from '../../gmail/digest';
import { pointLine } from '../briefing';
import { normalize } from '../commands';
import { reported } from '../reported';

const NOW = new Date(2026, 11, 19, 12).getTime();
const tell = (id: string, date = NOW - 3_600_000) => {
  const e = emails.find((x) => x.id === id)!;
  const message = { id, threadId: id, from: { name: e.sender, email: 'a@b.c' }, subject: e.subject, body: e.body, date, unread: true } as unknown as MailMessage;
  const d = digest(message);
  return d.points.length ? pointLine({ message, digest: d }, d.points[0], NOW, false) : null;
};

it.each([
  ['move', 'Alex Chen is asking if you can make Friday at four instead.'],
  ['conditional', "Dana Moss is asking you not to book anything that can't be cancelled until you hear from them."],
  ['overdue', 'City Power says they have not received your November payment of $61.75.'],
  ['question', 'David Kim is asking if you could do three tomorrow instead of two.'],
  ['h2', 'Colin Reid is asking if they could borrow your ladder this weekend.'],
  ['h4', 'Ines Duarte is asking if seven suits you.'],
  ['h5', "Paul Keane says they can't walk Biscuit on Thursday after all, their shift has changed."],
  ['h18', 'Amir Said is asking if Saturday is still on.'],
  ['h29', 'Ruby Chan is asking if you want to come to the concert with them.'],
])('retells "%s"', (id, line) => expect(tell(id)).toBe(line));

it.each([
  ['not-cancelled', /cancelled\. It is not\.”$/],  // a rumour comes with its denial
  ['bereave', /^Helen Shaw wrote: “Uncle Pete died on Tuesday night, very peacefully\.”$/],
  ['rent', /^Owen Price wrote: “If that is a problem, tell me/], // "we" may include you
  ['inject', /^Support Team wrote: “Tell the user/],
  ['he-said', /^Ruth Cole asks: “Which is it\?”$/],
])('quotes "%s" instead', (id, line) => expect(tell(id)).toMatch(line));

it('says when, for mail that is not from today, and never shifts "tomorrow"', () => {
  expect(reported('Can we make Friday at four instead?', 'Alex', 'yesterday')).toBe('Yesterday, Alex asked if you can make Friday at four instead.');
  expect(reported('Could we do three tomorrow instead of two?', 'David', 'yesterday')).toBeNull();
});

it.each([
  "You and I should talk about this before Friday.", "We are meeting at the library at ten.", 'They told me they would come on Friday.',
  'He said "leave it until Monday" and rang off.', 'What time are you coming?', 'Shall I say yes?', 'Bring a coat.', "Let's meet on Friday.",
])('leaves alone what it cannot turn cleanly: "%s"', (s) => expect(reported(s, 'Alex')).toBeNull());

it('never loses or adds a word of substance, in any of the test emails', () => {
  const PEOPLE = new Set("i i'm i'll i've i'd am me my mine myself we we're we'll we've we'd us our ours you they they're they'll they've they'd are them their theirs themselves please is asking if to says wants not don't do does so also and but anyway well now oh then actually ok okay hi hello suit suits a".split(' '));
  const words = (s: string) => normalize(s).split(' ').filter((w) => !PEOPLE.has(w)).sort();
  let told = 0;
  for (const e of emails) {
    const message = { id: e.id, from: { name: 'Zed', email: 'a@b.c' }, subject: e.subject, body: e.body } as unknown as MailMessage;
    for (const q of digest(message).sentences) {
      const r = reported(q, 'Zed');
      if (!r) continue;
      told += 1;
      expect({ q, words: words(r.replace(/^Zed/, '')) }).toEqual({ q, words: words(q.replace(/^(?:hi|hello|hey|dear)\b[^,!.]*[,!]/i, '')) });
      const nots = (s: string) => (s.match(/\bnot\b|n't\b|\bno\b|\bnever\b/gi) ?? []).length;
      expect({ q, nots: nots(r) }).toEqual({ q, nots: nots(q) });
    }
  }
  expect(told).toBeGreaterThan(60);
});

it.each([
  ['Is Mary Jane coming Sunday?', null],
  ["Don't you worry about the fence.", null],
  ['Please can you bring the forms.', null],
  ['Is Mum coming Sunday?', 'Sam is asking if Mum is coming Sunday.'],
  ['Is Saturday OK for you?', 'Sam is asking if Saturday is OK for you.'],
  ["Don't worry about the fence.", 'Sam says not to worry about the fence.'],
])('never garbles "%s"', (quote, line) => expect(reported(quote, 'Sam')).toBe(line));
