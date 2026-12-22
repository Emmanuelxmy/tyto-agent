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
export const hasBlank = (text: string) => { BLANK.lastIndex = 0; return BLANK.test(text); };

const HOUR = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const TIME = new RegExp([
  `\\b\\d{1,2}(?:[:.]\\d{2})? ?(?:am|pm|a\\.m\\.|p\\.m\\.)(?![a-z])`,
  `\\b\\d{1,2}(?::\\d{2})? o'clock\\b`,
  `\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b`,
  `\\b(?:half|quarter)(?: past| to)? (?:${HOUR}|\\d{1,2})\\b`,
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
const AMOUNT = /(?:[£$€]\s?\d+(?:,\d{3})*(?:\.\d{1,2})?|\b\d+(?:,\d{3})*(?:\.\d{1,2})? ?(?:dollars|pounds|euros|quid|bucks|cents|pence|percent)\b|\b\d+(?:\.\d+)?%)/gi;
const PHONE = /(?<![\w£$€])\+?\(?\d(?:[\d ()-]{6,16})\d(?!\w)/g;
const STREET = '(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Square|Way|Court|Close|Place|Terrace|Boulevard|Blvd|Crescent)';
const PLACE = new RegExp([
  `\\b\\d{1,5}[A-Za-z]? (?:[A-Z][\\w']+ ){1,3}${STREET}\\b`,
  `\\b[Rr]oom [A-Z0-9][\\w-]*`,
  `(?<=\\b(?:at|in|to|outside|near|from) )(?:the )?(?:[A-Z][\\w'&-]+)(?: (?:(?:of|and|&|the) )?[A-Z][\\w'&-]+){0,4}`,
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
function dayNow(value: string, sent: number, now: number): string | null {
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
    each('amount', AMOUNT);
    each('place', PLACE, (v) => (NOT_A_PLACE.test(v) ? null : v));
    each('number', PHONE, (v) => (v.replace(/\D/g, '').length >= 7 && !/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null));
  }
  for (const [url] of m.body.matchAll(LINK)) add('link', url.replace(/[.,;:!?]+$/, ''), '');
  return out;
}

const same = (a: string, b: string) => tidy(a) === tidy(b);
const tidy = (v: string) => v.toLowerCase().replace(/[.,\s]+/g, '').replace(/^the/, '');

const NAMES: Record<Exclude<DetailKind, 'words'>, [string, string]> = {
  time: ['time', 'times'], day: ['day', 'days'], amount: ['amount', 'amounts'], place: ['place', 'places'], number: ['phone number', 'phone numbers'], link: ['link', 'links'],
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
  if (all.length > 1 && words.length) {
    const near = all.filter((d) => words.some((w) => mentions(d.sentence, w)));
    if (near.length) return near.map((d) => d.value);
  }
  return all.map((d) => d.value);
}

// Puts in every detail there is only one of. The first that can't be settled
// comes back, to be asked about; `soft` stands in for it meanwhile, so a blank
// can never be read out or sent.
export function fill(text: string, m: MailMessage | null, now: number): { text: string; filled: Filled[]; open: Unfilled | null } {
  const filled: Filled[] = [];
  let open: Unfilled | null = null;
  const done = text.replace(BLANK, (blank: string, k: string, cue = '') => {
    const kind = k.toLowerCase() as DetailKind;
    const options = choicesFor(kind, cue, m, now);
    if (options.length === 1) {
      filled.push({ blank, value: options[0] });
      return options[0];
    }
    open ??= { blank, kind, options };
    return soft(kind);
  });
  return { text: neat(done), filled, open };
}

// "at at 3pm", "on the the 14th" read badly; so does a quote's stop then ours.
const neat = (t: string) => t.replace(/\b(at|on|the|in) (?:\1 )/gi, '$1 ').replace(/([.?!])”\./g, '$1”').replace(/\b(on) (today|tonight|tomorrow)\b/gi, '$2');

export const soft = (kind: DetailKind): string => ({
  time: 'the time you said', day: 'the day you said', amount: 'the amount you said', place: 'the place you said', number: 'the number you gave', link: 'the link you sent', words: 'what you said',
}[kind]);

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
  const nth = ORDER.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  if (nth >= 0 && options[nth]) return options[nth];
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
