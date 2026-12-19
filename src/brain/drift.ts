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

export function unsaid(draft: string, said: string): string[] {
  const heard = numbersIn(said);
  for (const [re, values] of IMPLIED) if (re.test(said.toLowerCase())) values.forEach((v) => heard.add(v));
  const spoken = said.toLowerCase();
  const digits = spoken.replace(/\D/g, '');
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
    if (n === 0 || heard.has(n) || (m[0].length > 2 && digits.includes(m[0].replace(/,/g, '')))) continue;
    found.push(m[0]);
  }
  for (const m of plain.matchAll(DAYS)) if (!spoken.includes(m[0])) found.push(m[0].replace(/^(?:mon|tues|wednes|thurs|fri|satur|sun)/, (d) => d[0].toUpperCase() + d.slice(1)));
  return Array.from(new Set(found));
}

// What Tyto adds to the readback, or ''.
export function unsaidNote(draft: string, said: string): string {
  const extra = unsaid(draft, said).slice(0, 3);
  if (!extra.length) return '';
  const list = extra.length > 1 ? `${extra.slice(0, -1).join(', ')} and ${extra[extra.length - 1]}` : extra[0];
  return `Please check this: the draft says ${list}, and I didn't hear you say that.`;
}
