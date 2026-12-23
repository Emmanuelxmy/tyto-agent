import type { Contact } from './contacts';
import { spokenName } from './text';

// Works out which Emmanuel someone means from how they'd say it: "the McGill
// one", "Tremblay", "his work email". All on the phone: these are people from
// the user's mailbox, so none of it may go to the AI.

export const PERSONAL = new Set(['gmail', 'googlemail', 'hotmail', 'outlook', 'live', 'msn', 'yahoo', 'ymail', 'icloud', 'me', 'mac', 'aol', 'proton', 'protonmail', 'videotron', 'bell', 'sympatico', 'gmx', 'fastmail']);
const WORK_WORDS = new Set(['work', 'job', 'office', 'professional', 'business', 'company', 'school', 'university', 'uni', 'college']);
const PERSONAL_WORDS = new Set(['personal', 'private', 'home']);
const FILLER = new Set(('a an the one ones person guy from at with in on of for to and no not yes i mean meant want it is its '
  + "it's that that's this his her their them him my um uh er who whose which works work's has have e-mail email emails mail address account "
  + 'last first name named called surname please actually other different another').split(' '));
const ORDINALS: Record<string, number> = {
  1: 1, 2: 2, 3: 3, 4: 4, one: 1, two: 2, three: 3, four: 4, first: 1, second: 2, third: 3, fourth: 4,
  '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, to: 2, too: 2, for: 4,
};

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const wordsOf = (s: string) => plain(s).split(/[^a-z0-9']+/).filter(Boolean);

// "a@mail.mcgill.ca" → "mcgill", "a@news.bbc.co.uk" → "bbc"
export function organisation(email: string): string {
  const parts = (email.split('@')[1] ?? '').toLowerCase().split('.').slice(0, -1);
  if (parts.length > 1 && /^(?:co|com|org|net|ac|edu|gov|gouv|gc|qc|on|bc)$/.test(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] ?? '';
}

// "emmanuel from mcgill" → who to look for, and what sets them apart.
export function splitPerson(said: string): { name: string; hint: string } {
  const m = said.trim().match(/^(.+?)\s+(?:from|at|with)\s+(.+)$/i);
  return m ? { name: m[1], hint: m[2] } : { name: said.trim(), hint: '' };
}

// The words worth searching Gmail for: "work" or "the one" would find nothing.
export function searchableHint(hint: string): string {
  return wordsOf(hint).filter((w) => !FILLER.has(w) && !WORK_WORDS.has(w) && !PERSONAL_WORDS.has(w)).join(' ');
}

function oneLetterOff(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (s: string, from: number) => s.slice(from);
  return rest(a, i + 1) === rest(b, i + 1) || rest(a, i) === rest(b, i + 1) || rest(a, i + 1) === rest(b, i);
}

function fits(word: string, c: Contact): boolean {
  const personal = PERSONAL.has(organisation(c.email));
  if (WORK_WORDS.has(word) && !personal) return true;
  if (PERSONAL_WORDS.has(word) && personal) return true;
  return [...wordsOf(c.name), ...wordsOf(c.email)].some((w) =>
    w === word || (word.length >= 3 && w.startsWith(word)) || oneLetterOff(w, word));
}

// Whoever fits the description best; several if it fits them equally, nobody
// if it fits no one. `asked` is the name they all share, which settles nothing.
export function narrow(people: Contact[], said: string, asked = ''): Contact[] {
  const spoken = plain(said).trim();
  const exact = people.filter((c) => c.email === spoken);
  if (exact.length) return exact;

  const bare = spoken.replace(/^(?:no )?(?:the |number |no )*/, '').replace(/ (?:one|person)$/, '');
  if (bare === 'last') return people.slice(-1);
  const n = ORDINALS[bare];
  if (n) return people.slice(n - 1, n);

  const shared = new Set(wordsOf(asked));
  const words = wordsOf(said).filter((w) => !FILLER.has(w) && !shared.has(w));
  // The recognizer may split a name: "mc gill".
  const pairs = words.slice(1).map((w, i) => words[i] + w);
  const scores = people.map((c) => [...words, ...pairs].filter((w) => fits(w, c)).length);
  const best = Math.max(0, ...scores);
  return best ? people.filter((_, i) => scores[i] === best) : [];
}

const spokenAddress = (c: Contact) => `${c.email.split('@')[0].replace(/\./g, ' dot ').replace(/_/g, ' underscore ')} at ${organisation(c.email)}`;

// Full spoken email address including TLD so ".com" vs ".org" vs ".ca" is clear.
export function fullSpokenAddress(email: string): string {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  if (!domain) return email;
  const speakPart = (s: string) => s.replace(/\./g, ' dot ').replace(/_/g, ' underscore ').replace(/-/g, ' dash ').replace(/\+/g, ' plus ');
  return `${speakPart(local)} at ${speakPart(domain)}`;
}

const sameName = (c: Contact, others: Contact[]) =>
  others.some((o) => o.email !== c.email && plain(spokenName(o)) === plain(spokenName(c)));

const sameOrg = (c: Contact, others: Contact[]) => {
  const org = organisation(c.email);
  return Boolean(org) && others.some((o) => o.email !== c.email && organisation(o.email) === org);
};

// What to call someone, with the address when another has the same name.
export function callThem(c: Contact, others: Contact[] = []): string {
  if (!c.name) return c.email;
  return sameName(c, others) ? `${spokenName(c)}, ${spokenAddress(c)}` : spokenName(c);
}

export function describePeople(people: Contact[]): string {
  return people
    .map((c, i) => `${i + 1}, ${sameName(c, people) || sameOrg(c, people) ? `${spokenName(c)}, ${spokenAddress(c)}` : `${spokenName(c)}, at ${organisation(c.email)}`}`)
    .join('. ');
}

// "No, the other Emmanuel": they've heard the name and it's the wrong person.
// Returns what they said about the right one ('' if nothing), or null when
// this is something else, such as a message that happens to start with "no".
export function wrongPerson(said: string, asked: string, others: () => Contact[]): string | null {
  const name = asked.replace(/[^a-z0-9' ]/gi, '');
  const who = `(?:one|person|guy|contact${name ? `|${name}` : ''})`;
  const m = said.match(new RegExp(
    `^(?:no |nope |sorry |wait |actually )*(?:(?:(?:that's |it's )?(?:the )?wrong|(?:i (?:meant|mean|want) )?(?:the |a |an )?(?:other|different|another)) ${who}|not (?:him|her|them|that one|this one|that ${who}))(?:\\s+((?:from|at|with|who) .{1,40}))?$`, 'i'));
  // "Another person at the desk said hello" is the message, not a correction.
  if (m) return m[1] && !narrow(others(), m[1], asked).length ? null : m[1] ?? '';
  const meant = said.match(/^(?:no |nope |sorry |wait |actually )*i (?:meant|mean) (.+)$/i) ?? said.match(/^(?:no|nope) ((?:the|his|her|their) .+)$/i);
  if (!meant || meant[1].split(' ').length > 5) return null;
  return narrow(others(), meant[1], asked).length ? meant[1] : null;
}
