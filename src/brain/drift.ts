// Catches details in a draft that the person never said: a number, an email
// address, a link, a weekday. The AI is told not to add any; this checks, on
// the phone, and Tyto points out whatever slipped in before they say "send".

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const DAYS = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:today|tonight|tomorrow|yesterday)\b/g;
// "may" and "march" are too often ordinary words.
const MONTHS = /\b(?:january|february|april|june|july|august|september|october|november|december)\b/g;
// Numbers written out. "one" and "first" turn up in ordinary sentences.
const WRITTEN = /\b(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\b/g;
// Things people say that a tidy draft writes as figures.
const IMPLIED: [RegExp, number[]][] = [[/\bhalf\b/, [30, 50]], [/\bquarter\b/, [15, 45, 25]], [/\bnoon\b|\bmidday\b|\bmidnight\b/, [12]], [/\bcouple\b/, [2]], [/\bdozen\b/, [12]], [/\bhundred\b/, [100]], [/\bthousand\b/, [1000]]];

function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  const t = text.toLowerCase();
  for (const m of t.matchAll(/\d[\d,]*/g)) out.add(Number(m[0].replace(/,/g, '')));
  const words = t.split(/[^a-z]+/);
  words.forEach((w, i) => {
    if (w in UNITS) {
      out.add(UNITS[w]);
      const tens = TENS[words[i - 1]];
      if (tens && UNITS[w] < 10) out.add(tens + UNITS[w]);
      // "three hundred", "five thousand"
      if (words[i + 1] === 'hundred') out.add(UNITS[w] * 100);
      if (words[i + 1] === 'thousand') out.add(UNITS[w] * 1000);
    }
    if (w in TENS) out.add(TENS[w]);
  });
  return out;
}

// "Fry day", "wends day": how a recognizer spells a day it half heard.
const daysMended = (said: string) => said.replace(/\b(mon|tues|wednes|wends|thurs|fri|fry|satur|sun)[ -]day\b/gi, (_, d: string) => `${({ fry: 'fri', wends: 'wednes' } as Record<string, string>)[d.toLowerCase()] ?? d}day`);

// "Two one five zero" is 2150.
const DIGITS: Record<string, string> = { zero: '0', oh: '0', o: '0', nought: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const spelledOut = (said: string): string[] =>
  (said.match(/\b(?:(?:double |triple )?(?:zero|oh|o|nought|one|two|three|four|five|six|seven|eight|nine)\b[ ,-]*){3,}/g) ?? [])
    .map((run) => run.replace(/\b(double|triple) (\w+)/g, (_, n: string, d: string) => (n === 'double' ? `${d} ${d}` : `${d} ${d} ${d}`))
      .split(/[ ,-]+/).map((w) => DIGITS[w] ?? '').join(''));

export function unsaid(draft: string, heardAs: string): string[] {
  const said = daysMended(heardAs);
  const heard = numbersIn(said);
  for (const [re, values] of IMPLIED) if (re.test(said.toLowerCase())) values.forEach((v) => heard.add(v));
  const spoken = said.toLowerCase();
  const digits = spoken.replace(/\D/g, '');
  const runs = spelledOut(spoken);
  const found: string[] = [];
  const text = draft.toLowerCase();
  for (const m of text.matchAll(/[^\s<>]+@[^\s<>]+\.[a-z]{2,}|https?:\/\/\S+|www\.\S+/g)) {
    const address = m[0].replace(/[.,;:!?)]+$/, '');
    // Spoken as "bob at example dot com".
    const asSaid = spoken.replace(/\s+at\s+/g, '@').replace(/\s+dot\s+/g, '.');
    if (!asSaid.includes(address)) found.push(address);
  }
  const plain = text.replace(/[^\s<>]+@[^\s<>]+\.[a-z]{2,}|https?:\/\/\S+|www\.\S+/g, ' ');
  for (const m of plain.matchAll(/\d[\d,]*/g)) {
    const n = Number(m[0].replace(/,/g, ''));
    if (n === 0 || heard.has(n) || (m[0].length > 2 && [digits, ...runs].some((d) => d.includes(m[0].replace(/,/g, ''))))) continue;
    found.push(m[0]);
  }
  for (const m of plain.matchAll(WRITTEN)) if (![...numbersIn(m[0])].some((n) => heard.has(n))) found.push(m[0]);
  for (const m of plain.matchAll(MONTHS)) if (!spoken.includes(m[0])) found.push(m[0][0].toUpperCase() + m[0].slice(1));
  for (const m of plain.matchAll(DAYS)) if (!spoken.includes(m[0])) found.push(m[0].replace(/^(?:mon|tues|wednes|thurs|fri|satur|sun)/, (d) => d[0].toUpperCase() + d.slice(1)));
  return Array.from(new Set(found));
}

// Promises that would bind them: only theirs to make.
const PROMISE = /\b(?:i|we)(?:'ll| will| can| promise to| am going to|'m going to) (?:also |definitely )?(pay|send|call|bring|buy|cover|promise|guarantee|book|pick up|drop off|let you know|follow up|get back to you|be there|join)\b/g;
const PROMISED: Record<string, RegExp> = {
  pay: /\b(?:pay|paid|paying|payment|on me|treat)/, send: /\b(?:send|sent)/, buy: /\b(?:buy|bought|get)/, bring: /\b(?:bring|brought)/,
  book: /\bbook/, 'let you know': /\blet (?:you|him|her|them) know|\btell (?:you|him|her|them)/, 'get back to you': /\bget(?:ting)? back/,
  'follow up': /\bfollow(?:ing)? up/, 'be there': /\bthere\b|\bcoming\b|\bmake it\b/, join: /\bjoin|\bcoming\b|\bcome\b/,
};

function promisesNobodyMade(draft: string, said: string): string[] {
  return Array.from(draft.toLowerCase().matchAll(PROMISE))
    .filter((m) => !(PROMISED[m[1]] ?? new RegExp(`\\b${m[1].split(' ')[0]}`)).test(said))
    .map((m) => `“${m[0].replace(/^i\b/, 'I')}”`);
}

// "my car" turned into "your car", or back. "her gift" → "your gift" is fine:
// it only counts when they used the opposite word for the same thing.
function swappedOwners(draft: string, said: string): string[] {
  return Array.from(draft.toLowerCase().matchAll(/\b(my|your) ([a-z]{3,})\b/g)).flatMap(([phrase, mine, thing]) => {
    const other = `${mine === 'my' ? 'your' : 'my'} ${thing}`;
    return said.includes(other) && !said.includes(phrase) ? [`“${phrase}” where you said “${other}”`] : [];
  });
}

const NEGATION = /\b(?:not|no|never|nothing|nobody|none|neither|nor|cannot|without|unable)\b|n't\b/g;
// Ordinary turns of phrase and self-corrections that a tidy draft rightly drops.
const PASSING = /\b(?:no wait|wait no|no actually|actually no|no sorry|sorry no|why don't|don't forget|no problem|no worries)\b|^(?:no|nope)\b/g;
const nots = (text: string) => text.toLowerCase().replace(/’/g, "'").replace(PASSING, ' ').match(NEGATION)?.length ?? 0;
const ASKED_TO_REMOVE = /\b(?:remove|drop|delete|cut|take (?:it |that )?out|leave out|shorter|shorten|trim|brief|rewrite|instead|accept|i can\b|i will|i'll|say yes|don't (?:say|mention|include))/;

// Did a "not" go missing? With no instruction this is the first write-up, where
// only losing every one counts, as the writer may fold two into one.
export function lostNegation(before: string, after: string, instruction?: string): boolean {
  if (instruction === undefined) return nots(before) > 0 && nots(after) === 0;
  return nots(after) < nots(before) && !ASKED_TO_REMOVE.test(instruction.toLowerCase().replace(/’/g, "'"));
}
export const takenOutNot = 'Please check this: that took out a “not” or “no”.';

const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);

// What Tyto adds to the readback, or ''.
export function unsaidNote(draft: string, said: string): string {
  const heard = said.toLowerCase().replace(/’/g, "'");
  const text = draft.replace(/’/g, "'");
  const extra = [...unsaid(draft, said), ...promisesNobodyMade(text, heard)].slice(0, 3);
  const owners = swappedOwners(text, heard).slice(0, 1);
  return [
    extra.length ? `Please check this: the draft says ${list(extra)}, and I didn't hear you say that.` : '',
    owners.length ? `Please check this: it says ${owners[0]}.` : '',
  ].filter(Boolean).join(' ');
}
