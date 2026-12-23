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
  weight: number; // how much it seems to want something, before its place in the email
}

export interface Digest {
  sentences: string[];
  points: Point[]; // most useful first
  bulk: boolean;   // newsletter, receipt, automated notice
}

const DAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day\\b|(?:mon|tues?|weds?|thur?s?|fri)\\b|(?<=\\b(?:by|on|before|until|till|this|next) )(?:sat|sun)\\b)';
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december|(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\b)';
const WHEN = `(?:today|tonight|tomorrow|${DAY}|(?:this|next) (?:week|month|${DAY})|(?:the )?end of (?:the |this )?(?:day|week|month)|noon|midnight|(?<=\\b(?:by|before|until|till|after|at|over) )(?:thanksgiving|christmas|easter|new year|(?!may\\b|march\\b)${MONTH})|${MONTH} \\d{1,2}|\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}|the \\d{1,2}(?:st|nd|rd|th)|\\d{1,2}(?::\\d{2})? ?(?:am|pm|a\\.m\\.|p\\.m\\.|o'clock)|\\d{1,2}[/-]\\d{1,2})`;

// "Kick-off is at 8", "meet at half seven": a time with nothing else to mark it.
const AT_TIME = "at (?:about |around )?(?:(?:half|quarter)(?: past| to)? )?(?:\\d{1,2}(?:[:.]\\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=[.,!?;)]|$| (?:on|in|and|if|or|for|then|instead|this|next|sharp)\\b)";
const DATE = new RegExp(`\\b(?:${WHEN}|${AT_TIME})`, 'i');
const DEADLINE = new RegExp(`\\b(?:due|deadline|no later than|rsvp|(?:by|before|until|till) (?:the )?${WHEN}|(?:returned?|submit(?:ted)?|sign(?:ed)?|pay|paid|respond|reply) by)\\b`, 'i');
const FIRM_DEADLINE = /\b(?:due|deadline|no later than|must be (?:returned|submitted|signed|paid|received))\b/i;
// The ways people ask for things, most of which have no question mark.
const REQUEST = new RegExp([
  /^(?:hi|hello|hey|also|so|and|then|if you can|when you get a chance|when you can)?[\s,]*(?:please|kindly)\b(?! (?:find attached|note that|see below|do not reply|don't reply))/,
  /\b(?:can|could|would|will) you\b|\b(?:would|do) you mind\b|\b(?:wondering|hoping) (?:if|whether|you)\b|\bany (?:chance|news|update)\b/,
  /\blet (?:me|us) know\b|\b(?:call|text|ring|phone|email|write|tell|remind) (?:me|us)\b|\bwould love (?:a|it if|to hear|you to)\b|\bgive (?:me|us) (?:a|your)\b|\bget back to (?:me|us)\b/,
  /\b(?:don't|do not) forget\b|\bremember to\b|\b(?:make|be) sure (?:you|to|your|that)\b|\byou(?:'ll| will)? (?:need to|have to|must(?! (?:be|have|feel)\b))\b|\byou should(?! (?:have|be|get|receive|see|feel|know)\b)|\byou(?:'ll| will) need\b/,
  /\b(?:i|we|they|he|she)(?:'d| would)? (?:really |still |just |also )?(?:need|want|like) you(?:r)?\b|\b(?:would|'d) like you to\b|\b(?:i|we|they|he|she) (?:really |still |just |also )?needs? (?:your|the|a|an|to know|someone)\b|\bneeds? (?:your|a|an|another|more)\b/,
  /\bappreciate (?:it|you|your|any|a)\b|\b(?:would be|be) (?:much |really )?(?:appreciated|great if|helpful if|good if|nice if|lovely if|a help if)\b/,
  /\bwaiting (?:for|on) (?:you|your)\b|\b(?:haven't|have not|hasn't) (?:heard|got|gotten|received|had|seen) (?:back|from you|your|anything)\b|\b(?:is|are|still) missing\b/,
  // An instruction: "Bring your card." "Confirm any allergies."
  /^(?:(?:and|then|also|so|just)[\s,]+)?(?:bring|call|ring|send|reply|respond|confirm|return|complete|fill|pick up|register|review|sign|upload|contact|email|check|tell|ask) (?:me|us|your|the|it|this|that|them|in|out|back|to|any|a|an|by|before|page)\b|\bhave a (?:look|read|think)\b/,
].map((r) => r.source).join('|'), 'i');
const CHANGE = /\b(?:instead of|rescheduled?|postponed?|cancell?ed|called off|delayed|moved (?:to|our|your|the)|pushed (?:back|to|out)|brought forward|has changed|have changed|running late|no longer|(?:isn't|is not|aren't|are not|not) (?:running|happening|going ahead|available)|(?:is|are) (?:off|closed) (?:today|tonight|tomorrow|this|next|on|until|because)|can't make it|cannot make it|won't be able to)\b/i;
// News that must not be buried under a lesser detail, nor put in other words.
export const GRAVE = /\b(?:died|passed away|has died|is dying|funeral|cancer|tumou?r|miscarriage|hospice|heart attack|had a stroke|intensive care)\b/i;
// Something that will happen at a time: "The plumber will be there on Wednesday."
const EVENT = /\b(?:will|starts?|begins?|is (?:on|at|booked|set)|are (?:on|booked))\b/i;
const OWN_PLANS = /\b(?:i|we)(?:'ll| will)\b/i;
const SMALL_TALK = /^(?:(?:hi|hey|hello)\b.{0,30})?\b(?:how are (?:you|things)|how's (?:it going|everything|life)|how have you been|what's up|you (?:ok|okay|well)|remember me|right|ok|okay|isn't it|know what i mean)\b.{0,25}\?$/i;
const NEGATED = /\b(?:no need to|(?:don't|do not|doesn't|does not|didn't) (?:need|have) to|no longer (?:due|needed|necessary|required|need|have to)|nothing (?:is |else )?(?:due|needed)|not due|(?:nothing|not) (?:needed|required)|no (?:deadline|reply|response|action)|already (?:paid|done|submitted|sorted))\b/i;
// Padding in automated mail that looks like a question or a request.
const BOILERPLATE = /\b(?:unsubscribe|privacy policy|view (?:this|in)|your browser|all rights reserved|do not reply|questions\?|need help|contact (?:us|support)|having trouble|click here|didn't request|not you\?|confidential|intended recipient)\b/i;
const AUTOMATED_SENDER = /^(?:no-?reply|do-?not-?reply|donotreply|notifications?|newsletters?|news|marketing|promo(?:tion)?s?|offers?|deals|mailer(?:-daemon)?|alerts?|updates?)(?:[+._-].*)?@/i;

export function isBulk(m: MailMessage): boolean {
  if (m.bulk !== undefined && m.bulk) return true;
  // Small businesses write from info@ and hello@, so those don't count. Nor does
  // someone asking how to unsubscribe: only a footer does.
  return AUTOMATED_SENDER.test(m.from?.email ?? '') || /\bunsubscribe\b[^?]*$/i.test(m.body.slice(-400));
}

// One sentence at a time; line breaks end a sentence too.
export function sentencesOf(body: string): string[] {
  return toSpeakable(body)
    // "3 p.m. on" and "Dr. Lee" don't end a sentence.
    .replace(/\b([ap])\.m\.(?=\s+[a-z])/gi, '$1m')
    .replace(/\b(Mr|Mrs|Ms|Dr|St|Prof)\.\s/g, '$1 ')
    .replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.\s(?=\d)/g, '$1 ')
    .replace(/\b(e\.g|i\.e)\.\s/gi, '$1 ')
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
    if (!bulk && GRAVE.test(quote)) {
      points.push({ kind: 'change', quote, index, weight: 6, score: 6 - index * 0.05 });
      return;
    }
    if (bulk) {
      // Automated mail asks rhetorical questions and says "sale ends Friday".
      // Only a plain due date counts.
      if (FIRM_DEADLINE.test(quote) && DATE.test(quote)) kind = 'deadline';
    } else if (question) kind = 'question';
    else if (DEADLINE.test(quote) && DATE.test(quote)) kind = 'deadline';
    else if (CHANGE.test(quote)) kind = 'change';
    else if (REQUEST.test(quote)) kind = 'request';
    else if (EVENT.test(quote) && DATE.test(quote) && !OWN_PLANS.test(quote)) kind = 'deadline';
    if (!kind) return;
    // A question that names a time ("could we do three?") is usually the point.
    // "I'm out until 5pm" is worth knowing, but less than being asked something.
    let weight = kind === 'deadline' && !FIRM_DEADLINE.test(quote) && !REQUEST.test(quote) ? (DEADLINE.test(quote) ? 2.5 : 2) : WEIGHT[kind];
    // "Can you send me the numbers by Wednesday?" is a question with a deadline.
    if (kind === 'question' && DEADLINE.test(quote)) weight = WEIGHT.deadline;
    const score = weight + (DATE.test(quote) && kind !== 'deadline' ? 1 : 0) - Math.min(index, 10) * 0.05;
    points.push({ kind, quote, index, weight, score });
  });
  points.sort((a, b) => b.score - a.score);
  return { sentences, bulk, points: points.map(({ score, ...point }) => point) };
}

// How much an email seems to want something from the reader. 0 means it
// wouldn't be singled out. Subject lines don't count: "URGENT!!!" is free.
export function attention(d: Digest): number {
  const top = d.points[0];
  if (!top) return 0;
  return top.weight + Math.min(d.points.length - 1, 2) * 0.25 - (d.bulk ? 2 : 0);
}

// The sentences that say when: deadlines first, then days and times. "This
// month" only counts if there's nothing more exact.
export function dateSentences(d: Digest): string[] {
  const dated = d.sentences.filter((s) => s.length <= 400 && (DATE.test(s) || /\bdue\b|\bdeadline\b/i.test(s)));
  const deadlines = dated.filter((s) => DEADLINE.test(s));
  const exact = dated.filter((s) => !DEADLINE.test(s) && DATE.test(s.replace(/\b(?:this|next) (?:week|month)\b/gi, '')));
  return deadlines.length || exact.length ? [...deadlines, ...exact] : dated;
}

// "Some have heard it's cancelled. It is not." One without the other misleads.
const TAKES_IT_BACK = /^(?:(?:it|that|this|they|he|she|these|those)(?:'s| is| are| was| were|) ?(?:not|n't)\b|(?:it|that|this) (?:isn't|wasn't)|(?:they|these|those) (?:aren't|weren't)|not (?:true|so|any ?more)|but\b|however\b|except\b|unless\b|only\b|if not\b)/i;
export function withDenial(d: Digest, index: number): string | null {
  const next = d.sentences[index + 1];
  return next && TAKES_IT_BACK.test(next) ? `${d.sentences[index]} ${next}` : null;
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
