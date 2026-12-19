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

export function isFrom(m: MailSummary, name: string): boolean {
  const asked = words(name);
  const theirs = new Set([...words(spokenName(m.from)), ...words(m.from?.email ?? '')]);
  return asked.length > 0 && asked.every((w) => theirs.has(w));
}

// Two people, or one company writing from two addresses?
export function differentSenders(a: MailSummary, b: MailSummary, asked: string): boolean {
  if (senderKey(a) === senderKey(b)) return false;
  if (normalize(spokenName(a.from)) === normalize(spokenName(b.from))) return false;
  const org = organisation(a.from?.email ?? '');
  return !(org === organisation(b.from?.email ?? '') && normalize(asked).replace(/\s/g, '').includes(org) && !!org);
}

// The one option that fits what they said, or -1 if none or several do.
// `strict` is for remarks that may not be about an email at all: most of the
// words have to fit, not just one.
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

// What's left to say from the sentence being spoken when they tapped. `spoken`
// is how many words of `chunk` had started; 0 if unknown.
export function remainingFrom(chunk: string, spoken: number): string {
  const sentences = chunk.match(/[^.!?…]+(?:[.!?…]+["'”)\]]*\s*|$)/g) ?? [chunk];
  let count = 0;
  for (let i = 0; i < sentences.length; i++) {
    count += sentences[i].trim().split(/\s+/).length;
    if (spoken <= count) return sentences.slice(i).join('').trim();
  }
  return chunk.trim();
}
