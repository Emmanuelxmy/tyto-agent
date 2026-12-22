import type { MailSummary } from '../gmail/api';
import { spokenName } from '../gmail/text';
import { normalize } from './commands';
import { organisation } from '../gmail/people';

// Works out which email someone means by a name, "the second one" or "the one
// about dinner". On the phone, because it compares against senders and subjects.

const words = (s: string) => normalize(s).split(/[\s.@'-]+/).filter(Boolean);
const FILLER = new Set('a an the one ones that this it email mail message from about by with of for to in on i mean meant want no not yes please read open hear his her their him them my is was'.split(' '));
const ORDINAL: Record<string, number> = { first: 0, '1': 0, '1st': 0, one: 0, former: 0, second: 1, '2': 1, '2nd': 1, two: 1, latter: 1, third: 2, '3': 2, '3rd': 2, three: 2, fourth: 3, '4': 3, four: 3 };

export const senderKey = (m: MailSummary) => m.from?.email ?? spokenName(m.from);

// "Mister Quill" and "Dr Osei" are under Quill and Osei, or under "Mr Quill".
const TITLES = new Set('mr mister mrs missus ms miss dr doctor prof professor sir madam reverend rev the'.split(' '));
export const plainName = (name: string) => words(name).filter((w, _i, all) => all.length === 1 || !TITLES.has(w)).join(' ') || name;

// "Gas" for Gus: the same first letter, and one letter changed, added or lost.
export function oneLetterOut(theirs: string, asked: string): boolean {
  const near = (a: string, b: string): boolean => {
    if (a === b || a[0] !== b[0] || Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    const [x, y] = [a.slice(i), b.slice(i)];
    return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1);
  };
  const said = words(asked);
  return said.length === 1 && words(theirs).some((w) => near(w, said[0]));
}

export function isFrom(m: MailSummary, name: string): boolean {
  const asked = words(plainName(name));
  const theirs = new Set([...words(spokenName(m.from)), ...words(m.from?.email ?? '')]);
  return asked.length > 0 && asked.every((w) => theirs.has(w));
}

// Two people, or one company writing from two addresses?
export function differentSenders(a: MailSummary, b: MailSummary, asked: string): boolean {
  if (senderKey(a) === senderKey(b)) return false;
  const name = normalize(spokenName(a.from));
  const org = organisation(a.from?.email ?? '');
  if (name === normalize(spokenName(b.from))) {
    // A full name at two addresses is one person. Two addresses that both just
    // say "Alex" may well be two people, and a reply must not go to the wrong one.
    const company = !!org && org === organisation(b.from?.email ?? '') && name.replace(/\s/g, '').includes(org);
    return !/\s/.test(name) && !company;
  }
  return !(org === organisation(b.from?.email ?? '') && normalize(asked).replace(/\s/g, '').includes(org) && !!org);
}

// The same, by what the emails say, for "the one about Friday".
export function pickByText(options: { body: string }[], said: string): number {
  const asked = words(said).filter((w) => !FILLER.has(w));
  if (!asked.length || asked.length > 5) return -1;
  const fits = options.map((m) => { const theirs = new Set(words(m.body)); return asked.every((w) => theirs.has(w)); });
  return fits.filter(Boolean).length === 1 ? fits.indexOf(true) : -1;
}

// The one option that fits what they said, or -1 if none or several do.
// `strict` is for remarks that may not be about an email at all: most of the
// words have to fit, not just one.
// Every word they said fits one email and no other: "the second one", "Mel",
// "the hall one". Anything more in the sentence is a request, not a choice.
export function pickExactly(options: MailSummary[], said: string): number {
  const plain = normalize(said).replace(/^(?:no |yes |yeah |oh |um |uh |ok |okay |the |that |number )+/, '').replace(/(?: (?:one|email|message|please|one please))+$/, '');
  if (plain === 'last') return options.length - 1;
  if (plain in ORDINAL) return ORDINAL[plain] < options.length ? ORDINAL[plain] : -1;
  const asked = words(plain).map((w) => w.replace(/'s$/, '')).filter((w) => w && !['the', 's', 'from', 'about', 'a', 'an'].includes(w));
  if (!asked.length || asked.length > 4) return -1;
  const fits = options.map((m) => {
    const theirs = new Set([...words(spokenName(m.from)), ...words(m.subject)]);
    return asked.every((w) => theirs.has(w));
  });
  return fits.filter(Boolean).length === 1 ? fits.indexOf(true) : -1;
}

export function pick(options: MailSummary[], said: string, strict = false): number {
  const plain = normalize(said).replace(/^(?:no |yes |the |that |number |um |uh )+/, '').replace(/ (?:one|email|message|please)$/, '');
  if (plain === 'last') return options.length - 1;
  if (plain in ORDINAL) return ORDINAL[plain] < options.length ? ORDINAL[plain] : -1;
  const asked = words(said).filter((w) => !FILLER.has(w));
  if (!asked.length || asked.length > 6) return -1;
  const scores = options.map((m) => {
    const theirs = new Set([...words(spokenName(m.from)), ...words(m.from?.email ?? ''), ...words(m.subject)]);
    return asked.filter((w) => theirs.has(w)).length;
  });
  const best = Math.max(...scores);
  if (strict && best * 2 < asked.length) return -1;
  return best > 0 && scores.filter((s) => s === best).length === 1 ? scores.indexOf(best) : -1;
}
