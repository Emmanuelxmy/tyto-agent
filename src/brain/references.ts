import type { MailSummary } from '../gmail/api';
import { spokenName } from '../gmail/text';
import { normalize } from './commands';
import { organisation, PERSONAL } from '../gmail/people';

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

// How a word sounds, near enough: Kaz and Caz, Susana and Zuzanna, Shan and
// Siân. The vowels have to agree too: June isn't Jane, nor Dan Dean.
function soundOf(word: string): string {
  const w = word.replace(/[^a-z]/g, '').replace(/ch$/, 'x').replace(/ph/g, 'f').replace(/sh/g, 's').replace(/c(?=[eiy])/g, 's').replace(/ck|[cq]/g, 'k').replace(/z/g, 's')
    .replace(/r(?=[^aeiouy]|$)/g, '').replace(/(.)h/g, '$1').replace(/nne$/, 'n').replace(/(.)\1+/g, '$1').replace(/y/g, 'i').replace(/([^aeiou])i(?=[aeou])/g, '$1');
  return w;
}
// Everyday words that would pass for somebody's name.
const NOT_NAMES = new Set(['call', 'card', 'case', 'park', 'part', 'cat', 'car', 'one', 'two', 'work', 'form', 'farm', 'bank', 'care']);
const alike = (a: string, b: string): boolean => {
  if (a.length < 3 || b.length < 3 || NOT_NAMES.has(b)) return false;
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return a === b || same >= 9 || soundOf(a) === soundOf(b);
};

// "Margarita", and there's a Margaret: one name in two languages, or half heard.
// Never taken for the same person, only the one worth asking about first.
export function nearlyNamed(m: MailSummary, said: string): boolean {
  return words(said).some((w) => words(spokenName(m.from)).some((t) => {
    let same = 0;
    while (same < w.length && w[same] === t[same]) same++;
    return same >= 5 && same >= 0.6 * Math.max(w.length, t.length);
  }));
}

// Nobody is called what they said, but this one's name sounds like it, or their
// address has it: "the foodbank", "Kaz" for Caz. Only ever a guess, and said to
// be one, or followed by the name being read out.
export function soundsLikeSender(m: MailSummary, said: string): boolean {
  const asked = words(said).filter((w) => w.length > 2 && !FILLER.has(w) && !TITLES.has(w));
  const theirs = words(spokenName(m.from));
  // "mei@foodbank.example.org": any part of a company's address.
  const domain = (m.from?.email.split('@')[1] ?? '').split('.').slice(0, -1);
  const house = PERSONAL.has(organisation(m.from?.email ?? '')) ? [] : domain;
  return asked.some((w) => theirs.some((t) => alike(t, w)) || (w.length >= 5 && house.some((part) => part.includes(w))));
}

// Which of the emails being chosen between fits a description: "the work one
// about opening up". Their words first; then words such an email might use.
export function pickDescribed(options: { m: MailSummary; body: string }[], sender: string, about: string, also: string[]): { i: number; sure: boolean } {
  const could = options.map(({ m }) => !sender || isFrom(m, sender) || soundsLikeSender(m, sender));
  const root = (w: string) => w.replace(/(?:ing|er|ed|es|s)$/, '');
  const count = (list: string[], text: string) => {
    const theirs = words(text).map(root);
    return new Set(list.map(root).filter((w) => w.length > 2 && !/^(?:the|one|that|this|about|from|with|and)$/.test(w) && theirs.includes(w))).size;
  };
  for (const [list, sure] of [[words(about), true], [also.flatMap(words), false]] as [string[], boolean][]) {
    const scores = options.map(({ m, body }, i) => (could[i] ? count(list, `${spokenName(m.from)} ${m.subject} ${body}`) : 0));
    const best = Math.max(0, ...scores);
    if (best) return { i: scores.filter((n) => n === best).length === 1 ? scores.indexOf(best) : -1, sure };
  }
  return { i: -1, sure: false };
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
  const plain = normalize(said).replace(/^(?:no |yes |yeah |oh |um |uh |ok |okay |the |that |number )+/, '').replace(/(?: (?:one|email|message|please|one please))+$/, '')
    .replace(/^one (?=(?:from|about) )/, '');
  if (plain === 'last') return options.length - 1;
  if (plain in ORDINAL) return ORDINAL[plain] < options.length ? ORDINAL[plain] : -1;
  // "The second Sarah", when every one on offer is a Sarah.
  const nth = plain.match(/^(first|second|third|fourth|last) (.+)$/);
  if (nth && options.length > 1 && options.every((m) => isFrom(m, nth[2]))) {
    const i = nth[1] === 'last' ? options.length - 1 : ORDINAL[nth[1]];
    return i < options.length ? i : -1;
  }
  const asked = words(plain).map((w) => w.replace(/'s$/, '')).filter((w) => w && !['the', 's', 'from', 'about', 'a', 'an'].includes(w));
  if (!asked.length || asked.length > 4) return -1;
  const fits = options.map((m) => {
    const theirs = new Set([...words(spokenName(m.from)), ...words(m.subject)]);
    return asked.every((w) => theirs.has(w));
  });
  if (fits.some(Boolean)) return fits.filter(Boolean).length === 1 ? fits.indexOf(true) : -1;
  // "Sarahs one": the recogniser leaves out the apostrophe. Senders only, and
  // only when nothing fits as said, so James stays James.
  const owner = normalize(said).match(/([a-z]{3,})s (?:one|email|message)(?: please)?$/)?.[1];
  if (!owner) return -1;
  const theirs = options.map((m) => words(spokenName(m.from)).includes(owner));
  return theirs.filter(Boolean).length === 1 ? theirs.indexOf(true) : -1;
}

// "The same as before", "what I told Tom": it points at other words, and typed
// into an email as they stand it would say nothing.
const POINTS_BACK = /^(?:(?:exactly|just) )?(?:the (?:exact )?same(?: (?:thing|message|again))?(?: (?:as (?:before|last time|earlier|the (?:last|other)(?: one)?|i (?:said|sent|told|wrote)\b.*|[a-z']+)|i (?:said|sent|told|wrote)\b.*))?|same (?:as (?:before|last time)|again)|what i (?:just )?(?:said|sent|wrote|told [a-z']+)(?: (?:before|earlier|last time|already))?|that again)(?: (?:please|again))?$/;
export const refersBack = (body: string): boolean => POINTS_BACK.test(normalize(body));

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
