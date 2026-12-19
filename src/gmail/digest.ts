import type { MailMessage } from './api';
import { splitSentences, toSpeakable } from './text';

// Finds the sentence in an email that matters most: a question, a request, a
// deadline, a change of plan. It runs entirely on the phone, because email
// content never goes to the AI (see src/brain/__tests__/privacy.test.ts).
//
// It only ever picks out sentences that are really there. It never rewrites
// or infers, so whatever Tyto says about an email can be quoted from it. An
// email that contains instructions is just more text to quote.

export type PointKind = 'question' | 'request' | 'deadline' | 'change';

export interface Point {
  kind: PointKind;
  quote: string; // word for word, after links etc. are made speakable
  index: number; // which sentence
}

export interface Digest {
  sentences: string[];
  points: Point[]; // most useful first
  bulk: boolean;   // newsletter, receipt, automated notice
}

const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
const WHEN = `(?:today|tonight|tomorrow|${DAY}|(?:this|next) (?:week|month|${DAY})|(?:the )?end of (?:the |this )?(?:day|week|month)|noon|midnight|${MONTH} \\d{1,2}|\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}|the \\d{1,2}(?:st|nd|rd|th)|\\d{1,2}(?::\\d{2})? ?(?:am|pm|a\\.m\\.|p\\.m\\.|o'clock)|\\d{1,2}[/-]\\d{1,2})`;

const DATE = new RegExp(`\\b${WHEN}`, 'i');
const DEADLINE = new RegExp(`\\b(?:due|deadline|no later than|rsvp|(?:by|before|until) (?:the )?${WHEN}|(?:returned?|submit(?:ted)?|sign(?:ed)?|pay|paid|respond|reply) by)\\b`, 'i');
const FIRM_DEADLINE = /\b(?:due|deadline|no later than|must be (?:returned|submitted|signed|paid|received))\b/i;
const REQUEST = /^(?:hi|hello|hey|also|so|and|then|if you can|when you get a chance|when you can)?[\s,]*please\b(?! (?:find attached|note that|see below|do not reply|don't reply))|\b(?:can|could|would|will) you\b|\blet (?:me|us) know\b|\b(?:i|we)(?:'d| would)? (?:need|want|like) you to\b|\b(?:i|we) need (?:your|the|a|an)\b|\b(?:call|text|ring|email|write) me\b|\bget back to (?:me|us)\b/i;
const CHANGE = /\b(?:instead of|rescheduled?|postponed?|cancell?ed|moved to|has changed|running late|can't make it|cannot make it|won't be able to)\b/i;
const SMALL_TALK = /^(?:(?:hi|hey|hello)\b.{0,30})?\b(?:how are (?:you|things)|how's (?:it going|everything|life)|how have you been|what's up|you (?:ok|okay|well)|remember me|right|ok|okay|isn't it|know what i mean)\b.{0,25}\?$/i;
const NEGATED = /\b(?:no need to|(?:don't|do not|doesn't|does not|didn't) (?:need|have) to|no longer|nothing (?:is |else )?(?:due|needed)|not due|no (?:deadline|reply|response|action)|already (?:paid|done|submitted|sorted))\b/i;
// Padding in automated mail that looks like a question or a request.
const BOILERPLATE = /\b(?:unsubscribe|privacy policy|view (?:this|in)|your browser|all rights reserved|do not reply|questions\?|need help|contact (?:us|support)|having trouble|click here|didn't request|not you\?|confidential|intended recipient)\b/i;
const AUTOMATED_SENDER = /^(?:no-?reply|do-?not-?reply|donotreply|notifications?|newsletters?|news|marketing|promo(?:tion)?s?|offers?|deals|mailer(?:-daemon)?|alerts?|updates?|info|hello|hi|bills?|billing|post)(?:[+._-].*)?@/i;

export function isBulk(m: MailMessage): boolean {
  if (m.bulk !== undefined && m.bulk) return true;
  return AUTOMATED_SENDER.test(m.from?.email ?? '') || /\bunsubscribe\b/i.test(m.body);
}

// One sentence at a time; line breaks end a sentence too.
export function sentencesOf(body: string): string[] {
  return toSpeakable(body)
    // "3 p.m. on" and "Dr. Lee" don't end a sentence.
    .replace(/\b([ap])\.m\.(?=\s+[a-z])/gi, '$1m')
    .replace(/\b(Mr|Mrs|Ms|Dr|St|Prof)\.\s/g, '$1 ')
    .match(/[^.!?…]+(?:[.!?…]+(?=\s|$|["')\]])["')\]]*|[.!?…]+(?=\S)[^.!?…]*)*/g)
    ?.map((s) => s.trim())
    .filter((s) => /[a-z0-9]/i.test(s)) ?? [];
}

const WEIGHT: Record<PointKind, number> = { request: 3, question: 3, change: 3.5, deadline: 4 };

export function digest(m: MailMessage): Digest {
  const sentences = sentencesOf(m.body);
  const bulk = isBulk(m);
  const points: (Point & { score: number })[] = [];
  sentences.forEach((quote, index) => {
    if (quote.length > 400 || NEGATED.test(quote) || BOILERPLATE.test(quote)) return;
    const question = quote.endsWith('?') && !SMALL_TALK.test(quote);
    let kind: PointKind | null = null;
    if (bulk) {
      // Automated mail asks rhetorical questions and says "sale ends Friday".
      // Only a plain due date counts.
      if (FIRM_DEADLINE.test(quote) && DATE.test(quote)) kind = 'deadline';
    } else if (question) kind = 'question';
    else if (DEADLINE.test(quote) && DATE.test(quote)) kind = 'deadline';
    else if (CHANGE.test(quote)) kind = 'change';
    else if (REQUEST.test(quote)) kind = 'request';
    if (!kind) return;
    // A question that names a time ("could we do three?") is usually the point.
    const score = WEIGHT[kind] + (DATE.test(quote) && kind !== 'deadline' ? 1 : 0) - Math.min(index, 10) * 0.05;
    points.push({ kind, quote, index, score });
  });
  points.sort((a, b) => b.score - a.score);
  return { sentences, bulk, points: points.map(({ kind, quote, index }) => ({ kind, quote, index })) };
}

// How much an email seems to want something from the reader. 0 means it
// wouldn't be singled out. Subject lines don't count: "URGENT!!!" is free.
export function attention(d: Digest): number {
  const top = d.points[0];
  if (!top) return 0;
  return WEIGHT[top.kind] + Math.min(d.points.length - 1, 2) * 0.25 - (d.bulk ? 2 : 0);
}

// The sentences that say when: deadlines first, then days and times. "This
// month" only counts if there's nothing more exact.
export function dateSentences(d: Digest): string[] {
  const dated = d.sentences.filter((s) => s.length <= 400 && (DATE.test(s) || /\bdue\b|\bdeadline\b/i.test(s)));
  const deadlines = dated.filter((s) => DEADLINE.test(s));
  const exact = dated.filter((s) => !DEADLINE.test(s) && DATE.test(s.replace(/\b(?:this|next) (?:week|month)\b/gi, '')));
  return deadlines.length || exact.length ? [...deadlines, ...exact] : dated;
}

// A quote and the sentence either side of it, for "what did they mean?".
export function around(d: Digest, index: number): string {
  return d.sentences.slice(Math.max(0, index - 1), index + 2).join(' ');
}

// Shortens a long quote at a word, and says so out loud rather than with "…".
export function clip(quote: string, max = 220): { text: string; cut: boolean } {
  if (quote.length <= max) return { text: quote, cut: false };
  return { text: splitSentences(quote, max)[0].replace(/[,;:\s]+$/, ''), cut: true };
}
