// Requests said plainly enough that the phone needn't ask the AI what they mean.
//
// Each one the phone settles is answered at once and costs nothing. Every rule
// here fits a whole sentence, and a question about an email is only answered
// when the answer is really in it. Anything else is left to the AI.

import type { MailMessage } from '../gmail/api';
import { sentencesOf } from '../gmail/digest';
import { detailsIn } from './details';
import { mentions } from './speech';

// ─── Answering the open email ────────────────────────────────────────────────

const THEM = "(?:him|her|them|'?im|'?er|'?em)";
const LEAD = "(?:(?:ok|okay|right|righto|lovely|grand|great|good|alright|all right|aye|yes|yeah|yep|yo|ah|oh|well|um|so|now|then|please|fine|cool|perfect|brilliant|go on|that's (?:great|grand|fine|lovely|good)) )*";
const JOIN = `(?:(?: and)? (?:say(?:ing)?|to say|tell(?:ing)? ${THEM}|let(?:ting)? ${THEM} know|confirming)(?: that)?)`;
const BACK = `(?:reply|respond|answer|write|write back|reply back)(?: back)?(?: (?:to )?(?:${THEM}|it|this|that one|this one))?(?: back)?`;
const REPLY = [
  new RegExp(`^${LEAD}${BACK}${JOIN} (.+)$`),
  // "Answer yes I will come at three", "write back, we'll go with the pine".
  // Not "answer the question" or "write her a nice note": those describe it.
  new RegExp(`^${LEAD}(?:(?:answer|write back|reply back)(?: (?:to )?${THEM})?|write (?:to )?${THEM}(?: back)?) (?!(?:a|an|the|my|his|her|their|number|one|both|all|some|${THEM})\\b)(.+)$`),
  new RegExp(`^${LEAD}(?:tell|let) (?:'?im|'?er|'?em) (?:know )?(?:that )?(.+)$`),
];
// Asking them something: the asking is part of what to write.
const ASK_THEM = new RegExp(`^${LEAD}(ask ${THEM} (?:to|if|whether|for|what|when|where|who|how|why|can|could) .+)$`);
// "Say" can as easily be said to Tyto ("say that again"), so what follows has
// to be the start of an answer.
const SAY = new RegExp(`^${LEAD}say ((?:yes|no|yeah|thanks|thank you|sorry|i|i'm|i'll|i've|i'd|im|ill|we|we're|we'll|count me|happy to|sure|of course) .+)$`);
// Something else to do as well, a change of mind, or a detail to look up: more
// than words for an email.
const MORE = /\b(?:send|sent|archive|delete|bin|trash|draft|reply|read (?:me|it|the)|(?:and|then) (?:tell|ask|email|write|open|read|find|check|say)|scratch|instead|actually|no wait|wait no|i mean|sorry no|the (?:time|date|day|place|address|number|amount|price) (?:he|she|they))\b/;
// Pointing at words already said, or at Tyto's own.
const NOT_WORDS = /^(?:it|that|this|again|the same|something|anything|nothing|what|whatever|to|back|later|now|first|about|with|for|from)\b/;

export function replyIn(said: string): string | null {
  const ask = said.match(ASK_THEM)?.[1];
  const words = ask ?? [...REPLY, SAY].map((shape) => said.match(shape)?.[1]).find(Boolean);
  if (!words || words.split(' ').length < 2 || MORE.test(words) || (!ask && NOT_WORDS.test(words))) return null;
  return words;
}

// ─── Asking about the open email ─────────────────────────────────────────────

const ASIDE = /^(?:(?:and|so|but|ok|okay|right|wait|sorry|um|uh|oh|hang on|hold on|hold on now|one minute|remind me|again) )+/;
// Words that say nothing about which thing is meant.
const EMPTY = new Set(`a an the it its it's that that's this those these there i i'm me my we us our you your he he's she she's they they're him her them his their
  is are was were be been being am do does did done has have had will would can could should shall may might must to of in on at by for from with about and-so
  again then now exactly though please say says said saying want wants wanted need needs needed suggest suggested ask asked mention mentioned give gave put mean meant
  going gonna supposed it'd it'll she'd he'd they'd thing`.split(/\s+/));
const WHEN = /^(?:when|what time|what day|what date|what night|what times|what days|what dates)(?:'s| is| are| was| were| does| do| did| will| would| am)?(?: (.+))?$/;
const MONEY = /^how much(?:'s| is| are| was| were| does| do| did| will| would)?(?: (.+))?$/;
const WHERE = /^(?:where|what address)(?:'s| is| are| was| were| does| do| did)?(?: (.+))?$/;
const COST = /^(?:cost|costs|costing|charge|charges|charging|price|total|altogether|owe|pay|paying|asking|come|comes|set|back|run|each|head)$/;
// Who sent it and when, another email, or two questions at once.
const OTHER = /\b(?:send|sent|write|wrote|written|arrive|arrived|come in|got here|and|or|other|another|one|next|last|e-?mail|message|if|not|long|late|more|half|share|left|rest)\b/;

// The word as the email has it: "when does it open" finds "opens at six".
const asWritten = (s: string, w: string): string | null => {
  if (mentions(s, w)) return w;
  const stem = w.replace(/(?:ing|ed|es|s)$/, '');
  return stem.length < 4 ? null : s.toLowerCase().match(new RegExp(`\\b${stem.replace(/[^a-z0-9]/g, '.')}(?:s|es|ed|ing)?\\b`))?.[0] ?? null;
};

export interface Asked { kind: 'when' | 'amount' | 'place'; about: string }

export function askedOf(said: string, m: MailMessage, now: number): Asked | null {
  const q = said.replace(ASIDE, '').replace(/ (?:again|then|please|now)$/, '');
  const [kind, found] = ([['when', WHEN], ['amount', MONEY], ['place', WHERE]] as const).map(([k, re]) => [k, q.match(re)] as const).find(([, f]) => f) ?? [];
  if (!kind || !found || OTHER.test(found[1] ?? '') || /^where (?:was|were|am|are) (?:i|we)$/.test(q)) return null;
  const about = (found[1] ?? '').split(' ').filter((w) => w && !EMPTY.has(w) && !(kind === 'amount' && COST.test(w)));
  const details = detailsIn(m, now);
  const lines = [...new Set(details.filter((d) => (kind === 'when' ? d.kind === 'time' || d.kind === 'day' : d.kind === kind)).map((d) => d.sentence))];
  if (!lines.length) return null;
  // They named a thing: a line that has the answer has to be about it. With
  // nothing named, there can't be several answers to choose between.
  if (about.length) {
    const inIt = lines.map((s) => about.map((w) => asWritten(s, w))).find((ws) => ws.every(Boolean));
    return inIt ? { kind, about: inIt.join(' ') } : null;
  }
  return lines.length <= 2 && sentencesOf(m.body).length > 0 ? { kind, about: '' } : null;
}

// "First, what did she charge?" said when it's their turn to dictate. Without
// that first word it could be something to write, so it is left as dictation.
const BEFORE_THAT = /^(?:(?:first|wait|hang on|hold on|before (?:that|i do|i start)|one (?:second|sec|minute|moment)|quickly) )+((?:what|when|where|how much|how many|which|did|does|has|was|is)\b.*\b(?:she|he|they)\b.*)$/;
export function asksFirst(said: string): string | null {
  const q = said.match(BEFORE_THAT)?.[1];
  return q && q.split(' ').length <= 10 ? q : null;
}

// ─── What's new ──────────────────────────────────────────────────────────────

const HELLO = '(?:(?:good )?(?:morning|afternoon|evening)|hello|hi|hiya|hey|oi|yo|right|ok|okay|so|now|then|quick|um|uh|tyto|well) ';
const END = '(?: (?:today|then|now|dear|please|yet|tyto|for me|this morning))*';
const WHATS_NEW = new RegExp(`^(?:${HELLO})*(?:${[
  "what'?s (?:in|new|arrived|come in|came in|happening|occurring)",
  "(?:is there |do i have |have i got )?(?:anything|owt|any (?:letters|post|news))(?: new)?(?: in| in the post| come in| arrived| come| for me)?",
  "who(?:'s| has)? (?:written|wrote|been writing|e-?mailed|messaged)(?: (?:to )?me)?",
  'read (?:me )?my (?:stuff|letters|post|messages)',
].join('|')})${END}$`);
export const asksWhatsNew = (said: string): boolean => WHATS_NEW.test(said);

// ─── About their own draft ───────────────────────────────────────────────────

const SO = '(?:(?:wait|sorry|um|uh|oh|hang on|hold on|ok|okay|so|and|right|well|now|no|yeah|yes|please|remind me|can you|could you|just) )*';
const WHOLE = "(?:it|that|this|us that|the (?:whole|full|entire) (?:thing|message|e-?mail|reply)|(?:the|my) (?:draft|reply|message)|what (?:i(?:'ve| have)?|you(?:'ve| have)?|we(?:'ve| have)?) (?:said|got|written|put|wrote)(?: so far)?|what i have)";
const AFTER = '(?: (?:back|out|over|first|again|once|through|now|then|please|aloud|so far|(?:to|for) (?:me|us)))*';
const HEAR = new RegExp(`^${SO}(?:${[
  `(?:read|play|tell)(?: (?:me|us))?(?: back)? ${WHOLE}`,
  `(?:can|could|may) i (?:just )?hear ${WHOLE}`,
  `(?:let(?:'s| me| us)|i(?:'d like| want) to) hear ${WHOLE}`,
  `run ${WHOLE} (?:past|by) (?:me|us)`,
  'now read',
  "what(?:'ve| have)? (?:you|i|we)(?:'ve)? got",
  "what(?:'s| is| does) (?:it|the draft|my (?:reply|message|draft)|the (?:new|short|last) one|the message) say",
].join('|')})${AFTER}$`);
export const wantsToHear = (said: string): boolean => HEAR.test(said);

const WHO = new RegExp(`^${SO}(?:who(?:'?s| is| was| are you| am i| did you)?|what address(?:'?s| is)?) (?:(?:it|this|that|the (?:e-?mail|reply|draft|message)) )?(?:(?:is|was) )?(?:(?:being )?(?:sent|addressed)|going|sending(?: (?:it|this|that))?|send (?:it|this|that)|writing|replying)? ?(?:to|for)(?: (?:now|then|again|exactly|please))*$`);
export const asksWhoTo = (said: string): boolean => WHO.test(said);

const UNDO = new RegExp(`^${SO}(?:undo (?:that|it|the last (?:change|bit|one))|(?:forget|scrap|undo|ignore|take back) (?:that last|the last|what) (?:thing |bit |change )?i (?:just )?(?:said|asked|changed)|the one before was better)$`);
export const takesItBack = (said: string): boolean => UNDO.test(said);

// "Does it say Thursday in it?" The words they want to know about, or null.
export function saysIt(said: string): string | null {
  const m = said.match(new RegExp(`^${SO}(?:(?:does|did) it (?:still |now )?(?:say|mention)|is it (?:still |now )?saying|has it (?:still )?got) (.+?)(?: (?:in (?:it|there)|now|anywhere|still))*$`));
  const words = m?.[1].replace(/^(?:the|a|my) /, '').split(' ');
  // "Does it say how much?" asks for something else, and "large or medium" for a choice.
  return words && words.length <= 3 && !/\b(?:how|what|when|where|who|why|which|if|or|and|not|no|anything|something|that|i|i'm|he|she|they|it|about)\b/.test(words.join(' ')) ? words.join(' ') : null;
}

const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const NEW_DAY = new RegExp(`^${SO}(?:actually |sorry |i (?:mean|meant|said) )*(?:(?:make|change) (?:it|that)(?: to)? |it's )?(${DAY})(?: (?:instead|please|sorry))*$`);
const OTHER_DATES = /\b(?:today|tonight|tomorrow|january|february|march|april|may|june|july|august|september|october|november|december)\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\w+teenth|twentieth|thirtieth|twenty[- ]\w+th)\b/i;
// "Make it Friday", with one day in the draft to change and no date that would
// then be wrong. The rest stays exactly as they said it.
export function dayToChange(said: string, body: string): { from: string; to: string } | null {
  const to = said.match(NEW_DAY)?.[1];
  const days = body.match(new RegExp(`\\b${DAY}s?\\b`, 'gi')) ?? [];
  if (!to || days.length !== 1 || OTHER_DATES.test(body)) return null;
  const from = days[0].toLowerCase();
  return from.endsWith('days') || from === to ? null : { from, to };
}
