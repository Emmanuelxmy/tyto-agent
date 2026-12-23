import { EMAIL_HINTS } from '../config';
import type { MailMessage } from '../gmail/api';
import { GRAVE, digest, sentencesOf } from '../gmail/digest';
import { mentions } from './speech';

// Lets someone use a detail from an email in what they write ("tell her that
// time's fine", "tell Bob what she said about the boiler") without the AI ever
// seeing the email. The AI writes a blank, "[email time]"; the phone fills it
// in from the email, here, and blanks it out again before the draft goes back
// to the AI for a change. If hints are switched
// on (EMAIL_HINTS, off by default) the AI is also told which kinds of detail the
// email has and how many (`hintsFor`): never a word, a name or a figure.

export type DetailKind = 'time' | 'day' | 'amount' | 'place' | 'number' | 'link' | 'words';
export interface Detail { kind: DetailKind; value: string; sentence: string }
// A detail the phone put in a draft, and the blank it goes back to.
export interface Filled { blank: string; value: string }

const KINDS: DetailKind[] = ['time', 'day', 'amount', 'place', 'number', 'link', 'words'];
const BLANK = /\[email (time|day|amount|place|number|link|words)(?:: ?([^\]\n]{1,60}))?\]/gi;
export const blankKind = (blank: string) => blank.match(/^\[email (\w+)/i)?.[1].toLowerCase() as DetailKind | undefined;
// "[your name]": a gap the AI made up, which nothing here can fill.
export const madeUpGap = (text: string) => /\[(?:your|my|the|their|his|her|insert|recipient|sender|name|e-?mail|phone|address|date|day|time|place|location|subject|unknown|company|number|amount|link|details?|x+)\b[^\]\n]{0,40}\]/i.test(text.replace(BLANK, '').replace(/\[name\]/gi, ''));
export const hasBlank = (text: string) => text.search(BLANK) >= 0;

const HOUR = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const TIME = new RegExp([
  `\\b\\d{1,2}(?:[:.]\\d{2})? ?(?:am|pm|a\\.m\\.|p\\.m\\.)(?![a-z])`,
  `\\b\\d{1,2}(?::\\d{2})? o'clock\\b`,
  `\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b`,
  `\\b(?:half|quarter)(?: past| to)? (?:${HOUR}|\\d{1,2})\\b`,
  // "Lessons finish 6.15", "4.30 to 7pm". A price has a sign or "each" by it.
  `(?<=\\b(?:at|for|by|from|until|till|before|after|about|around|finish(?:es)?|starts?|ends?|opens?|closes?) )(?:[1-9]|1[0-2])\\.(?:[0-4]0|15|30|45)\\b(?! ?(?:(?:each|an?|per|euros?|pounds?|dollars?|quid|kg)\\b|%))`,
  `(?<![£$€\\d.] ?)\\b(?:[1-9]|1[0-2])\\.(?:[0-4]0|15|30|45)(?= ?(?:to|till|until|-) ?\\d)`,
  `\\b(?:noon|midday|midnight)\\b`,
  `(?<=\\b(?:at|by|until|till|from|before|after|make it) (?:about |around )?)(?:${HOUR}(?: (?:fifteen|thirty|forty[- ]five))?|\\d{1,2})(?=[.,!?;)]|$| (?:on|in|and|if|or|for|then|instead|this|next|sharp|tomorrow|today|tonight|o'clock)\\b)`,
].join('|'), 'gi');
const DAYNAME = '(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day';
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)';
const DAY = new RegExp([
  `\\b(?:${DAYNAME},? )?(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b`,
  `\\b(?:${DAYNAME},? )?${MONTH} \\d{1,2}(?:st|nd|rd|th)?\\b`,
  `\\b(?:${DAYNAME} )?the \\d{1,2}(?:st|nd|rd|th)\\b`,
  `\\b(?:(?:this|next) )?${DAYNAME}\\b`,
  `\\b(?:today|tonight|tomorrow)\\b`,
].join('|'), 'gi');
const PRICE = '(?:total|price|cost|costs|fee|fees|rent|rates|bill|quote|deposit|refund|balance|charged|paid|pay|owe|owed)';
const FIGURE = '\\d+(?:,\\d{3})*(?:\\.\\d{2})?';
// Money written without a sign: "New total is 3,400", "an 850 deposit", "38 a head or 46 for three".
const BARE_AMOUNT = new RegExp([
  `(?<=\\b${PRICE}(?: (?:is|was|of|are|now|comes to|will be|to|you|me|us|about|around)){0,3}:? )${FIGURE}(?![\\d:.,]*\\d| ?(?:am|pm|st|nd|rd|th|people|days|weeks|months|hours|miles)\\b)`,
  `\\b${FIGURE}(?= (?:deposit|fee|refund|(?:a|per) (?:head|person|month|week|night|day|hour|year|bag|ticket|session|lesson|visit)|each)\\b)`,
  `(?<=\\b(?:a|per) (?:head|person|month|week|night|day|hour|year|bag|ticket)\\b[^.?!]{0,40}\\bor )${FIGURE}`,
  `(?<=\\b(?:for|is|of) )\\d{1,3}(?:,\\d{3})+(?:\\.\\d{2})?(?! (?:people|miles|words|steps|users|members)\\b)`,
].join('|'), 'gi');
const AMOUNT = /(?:[£$€]\s?\d+(?:,\d{3})*(?:\.\d{1,2})?|\b\d+(?:,\d{3})*(?:\.\d{1,2})? ?(?:dollars|pounds|euros|quid|bucks|cents|pence|percent)\b|\b\d+(?:\.\d+)?%)/gi;
// Together, so they stay in the order written: "the second one" counts them.
const ANY_AMOUNT = new RegExp(`${AMOUNT.source}|${BARE_AMOUNT.source}`, 'gi');
const PHONE = /(?<![\w£$€])\+?\(?\d(?:[\d ()-]{6,16})\d(?!\w)/g;
// "Code 5521", "reference BR-40817".
const CODE = /(?<=\b(?:code|reference|ref|pin|booking|order|account|policy|claim|tracking)(?: (?:number|no\.?|is))*:? #?)(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,}\b/gi;
const STREET = '(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Square|Way|Court|Close|Place|Terrace|Boulevard|Blvd|Crescent|Row|Hill|Gardens|Park)';
const ON_STREET = `(?:,? (?:on )?(?:\\d{1,5}[A-Za-z]? )?(?:[A-Z][\\w']+ ){1,3}${STREET}\\b)?`;
const PLACE = new RegExp([
  `\\b\\d{1,5}[A-Za-z]? (?:[A-Z][\\w']+ ){1,3}${STREET}\\b`,
  `\\b[Rr]oom [A-Z0-9][\\w-]*`,
  `(?<=\\bon )(?:[A-Z][\\w']+ ){1,3}${STREET}\\b`,
  `(?<=\\b(?:at|in|to|outside|near|from) )(?:the )?(?:[A-Z][\\w'&-]+)(?: (?:(?:of|and|&|the) )?[A-Z][\\w'&-]+){0,4}(?: \\d{1,4}[A-Za-z]?(?![\\d:.]))?${ON_STREET}`,
].join('|'), 'g');
const NOT_A_PLACE = new RegExp(`^(?:the )?(?:${DAYNAME}|${MONTH}|I|I'm|I'll|Mr|Mrs|Ms|Dr|Christmas|Easter|Gmail|Google)\\b`, 'i');
const LINK = /https?:\/\/[^\s<>"')\]]+/gi;
// "Four instead of three", "not Friday": the one that no longer holds.
const DROPPED = /\b(?:instead of|rather than|not|no longer|isn't|wasn't|moved from|changed from|was)(?: (?:at|on|by|the|for))?\s*$/i;

const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const midnight = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d; };

// "Tomorrow" in yesterday's email is today. Said as a day that is still right
// now, or left out when it can't be told for certain.
export function dayNow(value: string, sent: number, now: number): string | null {
  const said = value.toLowerCase();
  if (/\d/.test(said)) return value;
  const from = midnight(sent);
  const age = Math.round((midnight(now).getTime() - from.getTime()) / 86400000);
  if (age === 0) return value;
  if (said.startsWith('next ')) return null;
  const on = new Date(from);
  if (said === 'tomorrow') on.setDate(on.getDate() + 1);
  else if (said !== 'today' && said !== 'tonight') {
    if (age < 0) return null;
    const ahead = (WEEK.indexOf(said.replace('this ', '')) - on.getDay() + 7) % 7;
    on.setDate(on.getDate() + ahead);
    if (age <= 6 && midnight(on.getTime()) >= midnight(now)) return value;
  }
  const left = Math.round((midnight(on.getTime()).getTime() - midnight(now).getTime()) / 86400000);
  if (left === 0) return 'today';
  if (left > 0 && left <= 6) return WEEK[on.getDay()].replace(/^./, (c) => c.toUpperCase());
  return `${on.getDate()} ${MONTHS[on.getMonth()]}`;
}

export function detailsIn(m: MailMessage, now: number): Detail[] {
  const out: Detail[] = [];
  const add = (kind: DetailKind, value: string | null, sentence: string) => {
    const clean = value?.trim();
    if (clean && !out.some((d) => d.kind === kind && same(d.value, clean))) out.push({ kind, value: clean, sentence });
  };
  for (const sentence of sentencesOf(m.body)) {
    const each = (kind: DetailKind, re: RegExp, keep: (v: string) => string | null = (v) => v) => {
      for (const hit of sentence.matchAll(re)) if (!DROPPED.test(sentence.slice(0, hit.index))) add(kind, keep(hit[0]), sentence);
    };
    each('time', TIME);
    each('day', DAY, (v) => dayNow(v, m.date, now));
    each('amount', ANY_AMOUNT);
    each('place', PLACE, (v) => (NOT_A_PLACE.test(v) ? null : v));
    each('number', PHONE, (v) => (v.replace(/\D/g, '').length >= 7 && !/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null));
    each('number', CODE);
  }
  for (const [url] of m.body.matchAll(LINK)) add('link', url.replace(/[.,;:!?]+$/, ''), '');
  return out;
}

// Clock times to the minute, however they're put: "5:40", "5.40", "five forty".
const CLOCK_HOURS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const MINUTES: Record<string, number> = { 'oh five': 5, ten: 10, fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, 'thirty five': 35, forty: 40, 'forty five': 45, fifty: 50, 'fifty five': 55 };
const SPOKEN_CLOCK = new RegExp(`\\b(${CLOCK_HOURS.slice(1).join('|')}) (${Object.keys(MINUTES).sort((a, b) => b.length - a.length).join('|')})\\b`, 'g');
export function clocksIn(text: string): string[] {
  const t = text.toLowerCase().replace(/-/g, ' ');
  return [
    ...Array.from(t.matchAll(/(?<![£$€\d.:])\b(\d{1,2})[:.]([0-5]\d)\b(?![.:]?\d)/g), (m) => `${Number(m[1]) % 12}:${Number(m[2])}`),
    ...Array.from(t.matchAll(SPOKEN_CLOCK), (m) => `${CLOCK_HOURS.indexOf(m[1]) % 12}:${MINUTES[m[2]]}`),
  ];
}

const same = (a: string, b: string) => tidy(a) === tidy(b);
const tidy = (v: string) => v.toLowerCase().replace(/[.,\s]+/g, '').replace(/^the/, '');

const NAMES: Record<Exclude<DetailKind, 'words'>, [string, string]> = {
  time: ['time', 'times'], day: ['day', 'days'], amount: ['amount', 'amounts'], place: ['place', 'places'], number: ['number', 'numbers'], link: ['link', 'links'],
};
const COUNT = ['no', 'one', 'two', 'three'];
const count = (n: number) => COUNT[n] ?? 'several';

// The shape of a question, never its subject.
function shapeOf(question: string): string {
  const q = question.toLowerCase();
  if (/\b(?:when|what time|what day|which day)\b/.test(q)) return 'asks when';
  if (/\bhow (?:many|much)\b/.test(q)) return 'asks how many or how much';
  if (/\bwhere\b/.test(q)) return 'asks where';
  if (/\bwho\b/.test(q)) return 'asks who';
  if (/\bwhich\b|\bor\b[^?]*\?$/.test(q)) return 'offers a choice';
  if (/\b(?:what|why|how)\b/.test(q)) return 'asks an open question';
  return 'asks a yes-or-no question';
}

// What an email is like, for the AI to work from: which kinds of detail and how
// many, and the shape of what it asks. Built only from the fixed words here, so
// nothing written in an email can find its way in. News of illness or a death
// gives no hint at all: that it is there is private in itself.
export function hintsFor(m: MailMessage, now: number, on = EMAIL_HINTS): string {
  if (!on) return '';
  const found = detailsIn(m, now);
  const parts = (Object.keys(NAMES) as (keyof typeof NAMES)[]).flatMap((k) => {
    const n = found.filter((d) => d.kind === k).length;
    return n ? [`${count(n)} ${NAMES[k][n === 1 ? 0 : 1]}`] : [];
  });
  const { points, bulk } = digest(m);
  if (GRAVE.test(m.body)) return '';
  const shapes = Array.from(new Set(points.filter((p) => p.kind === 'question').map((p) => shapeOf(p.quote)))).slice(0, 3);
  const has = (kind: string) => points.some((p) => p.kind === kind);
  return [
    parts.length ? `It mentions ${parts.join(', ')}.` : 'It mentions no times, days, amounts or places.',
    shapes.length ? `It ${shapes.join(', ')}.` : '',
    has('request') ? 'It asks them to do something.' : '',
    has('change') ? 'It changes or cancels a plan.' : '',
    has('deadline') ? 'It has a date that matters.' : '',
    bulk ? 'It looks automated.' : '',
  ].filter(Boolean).join(' ');
}

const LITTLE = /^(?:the|a|an|of|for|about|to|in|on|at|and|or|it|they|she|he|said|their|her|his|email|one|when|what|where)$/;

export interface Unfilled { blank: string; kind: DetailKind; options: string[] }

function choicesFor(kind: DetailKind, cue: string, m: MailMessage | null, now: number): string[] {
  if (!m) return [];
  const words = cue.toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 1 && !LITTLE.test(w));
  if (kind === 'words') {
    // Their sentence, quoted, never retold. Without a word to find it by there is no telling which.
    const all = sentencesOf(m.body).filter((s) => s.length <= 300);
    const hits = all.map((s) => ({ s, n: words.filter((w) => mentions(s, w)).length })).filter((x) => x.n > 0);
    const most = Math.max(0, ...hits.map((x) => x.n));
    const best = hits.filter((x) => x.n === most).map((x) => x.s);
    return best.length ? [`“${best.slice(0, 2).join(' ')}”`] : [];
  }
  const all = detailsIn(m, now).filter((d) => d.kind === kind);
  // "The seventh": the one on the seventh.
  const dated = kind === 'day' ? onDate(all.map((d) => d.value), cue) : [];
  if (dated.length === 1 && !(COUNTS.test(cue) && all.length > 1)) return dated;
  // "The later one", "the second day": which of them, in their own words.
  if (COMPARES.test(cue)) {
    const values = all.map((d) => d.value);
    const picked = values.length > 1 ? compared(kind, values, cue) : null;
    // "The second" of the month, or the second one offered? Asked if they differ.
    if (picked && dated.length && !dated.includes(picked)) return values;
    // One on its own isn't "the later one": the other was written some way the
    // phone didn't spot, so it asks rather than put in the wrong one.
    return picked ? [picked] : values.length === 1 ? [values[0], ''] : values;
  }
  if (all.length > 1 && words.length) {
    const near = all.filter((d) => words.some((w) => mentions(d.sentence, w)));
    // "3,400 including removal, with an 850 deposit": the one right beside the word.
    const beside = near.map((d) => ({ d, gap: Math.min(...words.map((w) => gapTo(d, w))) })).sort((a, b) => a.gap - b.gap);
    if (beside.length > 1 && beside[0].gap <= 12 && beside[1].gap > beside[0].gap * 2 + 3) return [beside[0].d.value];
    if (near.length) return near.map((d) => d.value);
  }
  return all.map((d) => d.value);
}

const ONES = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const ORDINALS = [...ONES, 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth',
  ...ONES.map((w) => `twenty ${w}`), 'thirtieth', 'thirty first'];
const DATE_SAID = new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)|${[...ORDINALS].reverse().map((w) => w.replace(' ', '[ -]')).join('|')})\\b`, 'i');
// Words that may be counting what was offered rather than naming a date.
const COUNTS = /^(?!.*\b(?:twenty|thirty)\b).*\b(?:first|second|third|fourth)\b/i;

const monthIn = (s: string) => s.match(new RegExp(`\\b${MONTH}\\b`, 'i'))?.[0].slice(0, 3).toLowerCase();

// The days that fall on the date they said.
function onDate(options: string[], said: string): string[] {
  const m = said.match(DATE_SAID);
  if (!m) return [];
  const date = m[1] ? Number(m[1]) : ORDINALS.indexOf(m[0].toLowerCase().replace('-', ' ')) + 1;
  const month = monthIn(said);
  return options.filter((o) => Number(o.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/)?.[1]) === date && (!month || !monthIn(o) || monthIn(o) === month));
}

// The one day (or time) of the email's that they agreed to in an answer to it.
// Only from a plain yes to it: "I can't do the fourteenth", "the eleventh or
// the fourteenth" and a question settle nothing.
export function agreedTo(kind: 'day' | 'time', answer: string, m: MailMessage, now: number): string | null {
  if (UNSETTLED.test(answer)) return null;
  const options = detailsIn(m, now).filter((d) => d.kind === kind).map((d) => d.value);
  const hits = options.filter((o) => answer.search(whole(o)) >= 0 || (kind === 'day' && !COUNTS.test(answer) && onDate([o], answer).length > 0));
  return options.length > 1 && hits.length === 1 ? hits[0] : null;
}
const UNSETTLED = /\?|\b(?:not|no|never|\w+n't|cannot|nor|or|but|except|unless|if|instead|rather|other|else|another|unfortunately|sorry|afraid|maybe|might|either|both|any|after|before|until|by)\b/i;

// "11:20 on 7 January or 3:50 on 12 January": the one time that goes with that
// day. Null unless the email joins exactly one to it and every other time to
// some other day: "Tuesday at 2 or 4" doesn't say which.
function timeOn(day: string, m: MailMessage, now: number): string | null {
  const all = detailsIn(m, now);
  const body = m.body.replace(/\s+/g, ' ');
  const joins = (time: string, on: string) => [`${esc(time)},? (?:on|for) (?:the )?${esc(on)}`, `${esc(on)},? (?:at |from )?${esc(time)}`]
    .some((shape) => new RegExp(`(?<![\\w:])${shape}(?![\\w:])`, 'i').test(body));
  const times = all.filter((d) => d.kind === 'time').map((d) => d.value);
  const others = all.filter((d) => d.kind === 'day' && d.value !== day).map((d) => d.value);
  const mine = times.filter((x) => joins(x, day));
  return mine.length === 1 && times.every((x) => x === mine[0] || others.some((d) => joins(x, d))) ? mine[0] : null;
}

// Letters between a detail and a word in its sentence.
function gapTo({ sentence, value }: Detail, word: string): number {
  const s = sentence.toLowerCase();
  const at = s.indexOf(value.toLowerCase());
  if (at < 0) return Infinity;
  const gaps = [...s.matchAll(new RegExp(`\\b${esc(word)}`, 'g'))].map((m) => (m.index < at ? at - m.index - word.length : m.index - at - value.length));
  return Math.min(Infinity, ...gaps);
}

// Puts in every detail there is only one of. The first that can't be settled
// comes back, to be asked about; `soft` stands in for it meanwhile, so a blank
// can never be read out or sent.
export function fill(text: string, m: MailMessage | null, now: number, them = false, settled: (kind: DetailKind) => string | undefined = () => undefined): { text: string; filled: Filled[]; open: Unfilled | null; rest: Unfilled[] } {
  const filled: Filled[] = [];
  const open: Unfilled[] = [];
  // The day settles the time that goes with it, whichever is written first.
  BLANK.lastIndex = 0;
  const asked = [...text.matchAll(BLANK)].filter((b) => b[1].toLowerCase() === 'day').map((b) => b[2] ?? '');
  const days = asked.length === 1 ? choicesFor('day', asked[0], m, now) : [];
  const agreed = days.length > 1 && !COMPARES.test(asked[0]) ? settled('day') : undefined;
  const day = days.length === 1 ? days[0] : agreed && days.includes(agreed) ? agreed : null;
  const done = text.replace(BLANK, (blank: string, k: string, cue = '') => {
    const kind = k.toLowerCase() as DetailKind;
    let options = choicesFor(kind, cue, m, now);
    // Several, and no word of theirs to say which: the one they went for before.
    const before = options.length > 1 && !COMPARES.test(cue) ? settled(kind) : undefined;
    if (before && options.includes(before)) options = [before];
    const joined = kind === 'time' && day && m ? timeOn(day, m, now) : null;
    if (joined && options.length > 1 && !cue.trim()) options = [joined];
    // "The later one", but the email has that on another day.
    else if (joined && options.length === 1 && options[0] !== joined) options = [joined, options[0]];
    if (options.length === 1) {
      filled.push({ blank, value: options[0] });
      return options[0];
    }
    open.push({ blank, kind, options: options.filter(Boolean) });
    return soft(kind, them);
  });
  return { text: neat(done), filled, open: open[0] ?? null, rest: open.slice(1) };
}

// "at at 3pm", "on the the 14th" read badly; so does a quote's stop then ours.
const neat = (t: string) => t.replace(/\b(at|on|the|in) (?:\1 )/gi, '$1 ').replace(/([.?!])”\./g, '$1”').replace(/\b(on) (today|tonight|tomorrow)\b/gi, '$2');

// `them`: the draft is to somebody other than whoever sent the email.
export const soft = (kind: DetailKind, them = false): string => {
  const who = them ? 'they' : 'you';
  return { number: `the number ${who} gave`, link: `the link ${who} sent`, words: `what ${who} said` }[kind as string] ?? `the ${kind} ${who} said`;
};

const COMPARES = /\b(?:later|latest|last|earlier|earliest|first|second|third|morning|afternoon|evening|bigger|biggest|larger|dearer|more|most|smaller|smallest|cheaper|cheapest|less|least|lower|higher|other)\b/i;
const HOURS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

// Minutes past midnight, and whether am or pm had to be guessed.
function clockOf(value: string): { at: number; guessed: boolean } | null {
  const v = value.toLowerCase();
  if (/noon|midday/.test(v)) return { at: 720, guessed: false };
  const hour = v.match(/\d{1,2}/)?.[0] ?? v.match(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/)?.[0];
  if (!hour) return null;
  let h = HOURS[hour] ?? Number(hour);
  const minutes = Number(v.match(/\d[:.](\d{2})/)?.[1] ?? 0) + (/^half/.test(v) ? 30 : /^quarter past/.test(v) ? 15 : /^quarter to/.test(v) ? -15 : 0)
    + (/fifteen/.test(v) ? 15 : /thirty/.test(v) ? 30 : /forty/.test(v) ? 45 : 0);
  const half = v.match(/([ap])\.?m/)?.[1];
  if (half) h = (h % 12) + (half === 'p' ? 12 : 0);
  else if (h >= 1 && h < 7) h += 12;
  return { at: h * 60 + minutes, guessed: !half && h <= 18 };
}

// Which of several they mean by "later", "cheaper" or "second". Null if that
// takes a guess: people list times in order, so a guessed am or pm has to agree.
function compared(kind: DetailKind, options: string[], said: string): string | null {
  const t = said.toLowerCase();
  if (kind === 'time') {
    const times = options.map(clockOf);
    if (times.some((x) => !x)) return null;
    const at = times.map((x) => x!.at);
    const sure = !times.some((x) => x!.guessed) || at.every((x, i) => !i || x > at[i - 1]);
    const only = (ok: (x: number) => boolean) => { const hits = options.filter((_, i) => ok(at[i])); return hits.length === 1 ? hits[0] : null; };
    if (!sure) return /\bsecond\b/.test(t) && options.length === 2 ? options[1] : null;
    if (/\b(?:later|latest)\b/.test(t)) return only((x) => x === Math.max(...at));
    if (/\b(?:earlier|earliest)\b/.test(t)) return only((x) => x === Math.min(...at));
    if (/\bmorning\b/.test(t)) return only((x) => x < 720);
    if (/\bafternoon\b/.test(t)) return only((x) => x >= 720 && x < 1080);
    if (/\bevening\b/.test(t)) return only((x) => x >= 1020);
  }
  if (kind === 'amount') {
    const sums = options.map((o) => Number(o.replace(/[^\d.]/g, '')));
    const up = /\b(?:bigger|biggest|larger|dearer|more|most|higher)\b/.test(t);
    if (up || /\b(?:smaller|smallest|cheaper|cheapest|less|least|lower)\b/.test(t)) {
      const best = up ? Math.max(...sums) : Math.min(...sums);
      return sums.filter((x) => x === best).length === 1 && options.length === 2 ? options[sums.indexOf(best)] : null;
    }
  }
  // With three or more, "the second" could be counting something else.
  if (options.length !== 2) return null;
  if (/\bfirst\b/.test(t)) return options[0];
  return /\b(?:second|last)\b/.test(t) ? options[1] : null;
}

// Could this be the detail that was asked for? "Yeah go" isn't a day.
export function couldBe(kind: DetailKind, value: string): boolean {
  const v = value.trim();
  if (!v || APPROVES.test(v)) return false;
  const has = (re: RegExp) => { re.lastIndex = 0; return re.test(v); };
  const words = v.split(/\s+/).length;
  switch (kind) {
    case 'time': return words <= 6 && (has(TIME) || /\b\d{1,2}\b/.test(v) || new RegExp(`\\b${HOUR}\\b`, 'i').test(v));
    case 'day': return words <= 6 && (has(DAY) || /\b(?:\d{1,2}|first|second|third|\w+(?:th|tieth))\b/i.test(v));
    case 'amount': return words <= 8 && (/\d/.test(v) || /\b(?:hundred|thousand|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|ten|eleven|twelve|fifteen|five|six|seven|eight|nine)\b/i.test(v));
    case 'number': return v.replace(/\D/g, '').length >= 3 || (words >= 3 && v.split(/\s+/).every((w) => HOURS[w.toLowerCase()] || /^(?:zero|oh|double|triple)$/i.test(w)));
    case 'link': return /\bdot\b|\.\w/.test(v);
    default: return !ASKS_FOR_MORE.test(v);
  }
}
export const approves = (said: string) => APPROVES.test(said.trim());
const APPROVES = /\b(?:send|fire it|get it (?:sent|off))\b|^(?:(?:oh|well|right|okay|ok|yes|yeah|yep|yup|aye|sure|fine|good|great|grand|lovely|perfect|thanks|go|on|ahead|then|that's|thats|it's|its|it|is|please|just|do|si)\b[ ,.!]*)+$/i;
const ASKS_FOR_MORE = /^(?:(?:um|uh|no|naw|nah|and|also|actually|now|please|can you|could you) )*(?:put|add|tell|take|say|make|change|remove|don't|dont|dinnae|do|ask|read|reply|write|email|what|who|when|where|why|how|which|is|did|go|open|leave|get|give|sort)\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const whole = (v: string) => new RegExp(`(?<![A-Za-z0-9])${esc(v)}(?![A-Za-z0-9])`, 'gi');

// Before a draft goes back to the AI. What they've since reworded by hand may
// leave only part of a detail ("12 Elm Street" → "14 Elm Street"), so parts go too.
export function blankOut(text: string, filled: Filled[], said: string): string {
  const own = said.toLowerCase();
  let out = text;
  for (const { blank, value } of [...filled].sort((a, b) => b.value.length - a.value.length)) {
    const before = out;
    out = out.replace(whole(value), blank);
    if (out !== before) continue;
    const words = value.replace(/[“”]/g, '').split(/\s+/);
    for (let size = words.length - 1; size > 0; size -= 1) {
      for (let i = 0; i + size <= words.length; i += 1) {
        const run = words.slice(i, i + size).join(' ').replace(/^[^\w£$€+(]+|[^\w%)]+$/g, '');
        const telling = size >= 3 || /\d/.test(run) || /^[A-Z][\w'-]{2,}/.test(run);
        if (run && telling && !own.includes(run.toLowerCase())) out = out.replace(whole(run), blank);
      }
    }
  }
  return out;
}

const ORDER = ['first', 'second', 'third', 'fourth'];
// Which of the details they mean: by saying it, by its place, or by "later".
export function choose(options: string[], said: string): string | null {
  const t = said.toLowerCase();
  const dated = onDate(options, t);
  // A date none of them has isn't the first or the second of them either.
  if (DATE_SAID.test(t) && !COUNTS.test(t)) return dated.length === 1 ? dated[0] : null;
  const byKind = compared(options.some((o) => /[£$€]/.test(o) || /^\d{3,}|,\d{3}/.test(o)) ? 'amount' : options.every((o) => clockOf(o)) && !options.some((o) => /day|\b\d{1,2}(?:st|nd|rd|th)\b/i.test(o)) ? 'time' : 'day', options, t);
  if (byKind) return dated.length && !dated.includes(byKind) ? null : byKind;
  const nth = ORDER.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  if (nth >= 0 && options[nth]) return dated.length && !dated.includes(options[nth]) ? null : options[nth];
  if (dated.length === 1) return dated[0];
  if (/\blast\b/.test(t)) return options[options.length - 1];
  const spoken = numerals(t);
  const hits = options.filter((o) => {
    const mine = numerals(o.toLowerCase());
    if (mine.replace(/ (?:am|pm)$/, '') === spoken) return true;
    return mine === spoken || new RegExp(`(?<![a-z0-9])${esc(mine)}(?![a-z0-9])`).test(spoken) || (spoken.length > 1 && spoken.split(' ').every((w) => mine.split(' ').includes(w)));
  });
  return hits.length === 1 ? hits[0] : null;
}
const DIGIT: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', fifteen: '15', thirty: '30' };
const numerals = (t: string) => t.replace(/\b[a-z]+\b/g, (w) => DIGIT[w] ?? w)
  .replace(/(\d{1,2}):00\b/g, '$1').replace(/[:.]/g, ' ').replace(/(\d)(am|pm)\b/g, '$1 $2').replace(/[^a-z0-9£$€%' ]/g, ' ').replace(/\b(?:the|at|on|one i mean|um|uh|please|say|put)\b/g, ' ').replace(/\s+/g, ' ').trim();

export const kindName = (kind: DetailKind): string => (kind === 'words' ? 'part that covers that' : NAMES[kind][0]);
export const isDetailKind = (k: string): k is DetailKind => (KINDS as string[]).includes(k);
