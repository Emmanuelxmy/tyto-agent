import { takeOut } from './repair';
import { AI_LIMITS, type AiClient, type Draft, type Interpreted } from '../ai/client';
import type { Contact } from '../gmail/contacts';
import { clearWinner, joinSpelledLetters, looksLikeEmail, spokenToEmail } from '../gmail/contacts';
import type { MailMessage } from '../gmail/api';
import { createSendIdentifiers, replySubject } from '../gmail/mime';
import { callThem, describePeople, fullSpokenAddress, narrow, searchableHint, splitPerson, wrongPerson } from '../gmail/people';
import { type Address, spokenName, toSpeakable } from '../gmail/text';
import type { SpeakOutcome } from '../voice/speaker';
import { agreedTo, approves, blankKind, blankOut, choose, couldBe, fill, hasBlank, hintsFor, kindName, madeUpGap, soft, type Filled, type Unfilled } from './details';
import { matchCommand, normalize } from './commands';
import { lostNegation, takenOutNot, unsaidNote } from './drift';
import { asksWhoTo, dayToChange, saysIt, takesItBack, wantsToHear } from './plain';
import { almostSend, isApproval, isExplicitSend, isLooseSend, sendsTo } from './sendWords';
import { asName, closestWord, type Doubt, lettersFrom, memorySpellings, replaceWord, settleDoubt, spelledCorrection, type SpellingMemory, spellOut } from './spelling';
import { applySwap, bare, countOf, isLiteral, mendDictation, swapIn, understand } from './speech';
import type { InputMeta, Turn } from './types';
import { type AskedQuestions, mentionMissed, missedQuestion, questionsIn } from './unanswered';
import type { DraftStage, DraftView } from './view';

export interface ContactsDeps {
  find(name: string, hint?: string): Promise<Contact[]>;
  cached(name: string): Promise<Contact | null>;
  remember(name: string, contact: Contact): Promise<void>;
}

export interface ReplyContext {
  threadId: string;
  messageId: string;
  references: string;
  originalSubject: string;
}

export interface ReadyDraft extends Draft {
  to: string;
  toName: string;
  reply: ReplyContext | null;
  // Everyone else on the email, for a reply to all.
  cc?: Address[];
}

export interface SendIdentifiers {
  sendAttemptId: string;
  clientMessageId: string;
}

// What is kept on the phone so a draft survives Tyto being closed.
export interface SavedDraft {
  step: 'to' | 'message' | 'body' | 'confirm';
  waiting?: string; // words for somebody Tyto hasn't placed yet
  draft: ReadyDraft;
  original: string;
  held: string;
  replyNote: string;
  duplicateRisk: boolean;
  attempt: SendIdentifiers | null;
  attemptOf?: string; // the wording it carried, when the draft has changed since
  // What the phone put in from an email, so it is blanked out for the AI again.
  filled?: Filled[];
  givenSubject?: string;
  // Drafts set aside behind this one, oldest first.
  others?: SavedDraft[];
}

export type ComposeOutcome =
  | { turn: Turn }
  // Didn't make sense as an answer about this draft.
  // `wants`: what they asked for instead, when the AI could tell in the same call.
  | { turn: Turn; unclear: true; wants?: Interpreted; asked?: boolean }
  | { send: ReadyDraft; identifiers: SendIdentifiers; duplicateConfirmed?: boolean }
  | { checkSent: { draft: ReadyDraft; identifiers: SendIdentifiers | null } };

export { isExplicitSend, isLooseSend, sendsTo };

type Step = 'to' | 'pick' | 'message' | 'confirm' | 'change' | 'subject' | 'body' | 'sending';

// Explicit duplicate-risk confirmation required after an uncertain send.
const RESEND_ANYWAY = new Set(['send anyway', 'send it anyway', 'resend anyway', 'resend it anyway', 'send duplicate', 'send it again anyway']);
// Non-authorizing affirmatives are handled locally so they never send and never
// risk being misinterpreted by AI as an edit or send.
const NON_AUTHORIZING_AFFIRMATIVES = new Set([
  'yes', 'yeah', 'yep', 'yup', 'ya', 'yah', 'sure', 'ok', 'okay', 'alright', 'all right',
  'looks good', 'that looks good', 'it looks good', 'sounds good', 'that sounds good', 'it sounds good',
  'good', 'great', 'perfect', 'fine', 'nice', 'go ahead', 'do it', 'yep go ahead', 'yes go ahead',
  'confirm', 'approved', 'approve', 'correct', 'right', "that's right", "that's good", 'ship it',
]);
// Negated or qualified send utterances ("don't send", "send it tomorrow",
// "send it to Alex instead") must never trigger delivery or mutate the body.
const BLOCKED_SEND_PHRASE = /\b(?:don't|do not|dont|never|not)\s+send\b|^(?:(?:wait|no|please|actually)\s+)*send\b/;
// Starts another email; it must not be mistaken for an answer about this one.
const NEW_EMAIL = /^(?:please )?send (?:an?|another|a new) (?:e-?mail|message|note) to /;
const CHANGE_PART = /^(?:the )?(?:subject(?: line)?|message|body|whole message|text|e-?mail)$/;
const CANCEL = new Set(['cancel', 'cancel it', 'cancel that', 'cancel the email', 'discard', 'discard it', 'delete the draft', 'throw it away', 'scrap it', 'delete it', 'delete that']);
// Not now. Stops the sending, keeps the writing.
const NOT_NOW = new Set(['never mind', 'nevermind', 'forget it', 'forget about it', 'leave it', 'leave it for now', 'not now', 'maybe later', 'later']);
const READ_BACK = new Set(['read it', 'read it back', 'read it again', 'read that back', 'read me the draft', 'read the draft', 'read back', 'repeat', 'repeat it', 'say it again', 'what does it say', "what's that say", 'whats that say', 'what does that say', 'again', 'what did you write', 'read it to me', 'read that', 'read me that', 'read me that back', 'read it back to me', 'read that back to me', 'what have i got so far', 'what have i got']);
// "Um read it again", "read it me once more". Hearing it again changes nothing.
export const asksForReadback = (text: string): boolean => {
  const { said, restarted } = understand(text);
  if (SAYS_NOW.test(said) || wantsToHear(said)) return !restarted;
  const plain = bare(said).replace(/ (?:once more|one more time|again|back)$/, '');
  return !restarted && /^(?:read|say|play) (?:(?:it|that|the draft|the whole thing)(?: (?:back|to|for))?(?: me)?|me (?:it|that|the draft))$/.test(plain);
};
// "write exactly: …", "use my exact words …": no tidying, no AI.
const EXACT = /^\s*(?:please\s+)?(?:(?:write|type|put|say)\s+(?:this\s+|exactly\s+this\s+|these words\s+)?(?:exactly(?:\s+this)?|word for word|verbatim)|use my exact words)\s*[:,]?\s+(?!(?:what|when|where|why|who|which|as|how|the same)\b)(\S[\s\S]*)$/i;
export const exactWords = (text: string): string | null => EXACT.exec(text)?.[1].replace(/^["“]+|["”]+$/g, '').trim() || null;
const REDO = /^(?:redo|redo (?:that|it|the change)|undo the undo)$/;
const CHECK_SENT = new Set(['check sent', 'check my sent', 'check sent folder', 'check my sent folder', 'check sent mail', 'check sent email', 'check sent emails', 'did it send', 'did that send', 'did it go through', 'did that go through', 'was it sent']);
// "Did it go?", "has my reply been sent", "did that work". About whether it has
// left, however it's put. The phone knows; the AI can only guess, and a wrong
// "not yet" is how somebody sends a thing twice.
// "Why won't it go?"
const WHY_NOT = /^(?:(?:and|so|but|well|oh|ok|okay|then) )*(?:why|how come) (?:(?:won't|wont|didn't|hasn't|isn't|doesn't|can't|has|is|did) )?(?:it|that|this)(?: (?:not|won't|didn't|hasn't|isn't|just|still))* (?:go|gone|going|went|send|sent|sending|been sent)(?: (?:yet|then|off|now|through))*$/;
export const DID_IT_GO = /^(?:(?:wait|sorry|so|and|but|ok|okay|um|uh|oh|hang on|hold on|just checking|tell me) )*(?:(?:did|has|have|was|is) (?:it|that|this|you|(?:the|my|that) (?:e-?mail|reply|message|one)) (?:just |actually |definitely |already |now )*(?:go|gone|went|send|sent|been sent|work|worked|get sent|got sent|going|go off|go out|gone off|gone out|go through|gone through)(?: (?:it|that|my (?:e-?mail|reply)|off|through|out))?|(?:did|has|have) (?:she|he|they|\S+) (?:get|got|gotten|receive|received) (?:it|that|this|my reply))(?: (?:yet|ok|okay|then|now|or not|to (?:him|her|them)))*$/;
// "Done, I have sent it": the AI can't send, so it's never repeated.
const SAYS_SENT = /\b(?:i(?:'ve| have)?|we(?:'ve| have)?|it(?:'s| is| has| was)?|that(?:'s| is| has| was)?|(?:e-?mail|reply|message|draft)(?: is| has| was)?)(?: (?:now|just|been|already|all))* (?:sent|gone|delivered)\b/i;
const ABOUT_SENDING = /\b(?:sent|send|sending|gone|went|not yet|received|delivered|got it)\b/i;
// "What does it say now?": the draft they're working on.
const SAYS_NOW = /^(?:(?:so|and|ok|okay|right|wait) )*(?:what(?:'s|s| is| does)? it (?:say|says|saying|read)|how(?:'s| is| does)? it (?:read|reading))(?: now| so far| at the minute)*$/;
// They're off to do something else about it, not unhappy with the wording.
const WALKING_AWAY = /\b(?:leave (?:it|that)|never ?mind|forget|don't bother|not bother(?:ing)?|(?:i'll|i will) (?:just )?(?:text|call|ring|phone|tell|see|do it))\b/;
// "Try again": whatever just failed, not the writing from scratch.
export const ONCE_MORE = /^(?:(?:ok|okay|yes|yeah|please|just|now|well|um|uh|right|can you|could you|let's) )*(?:(?:try|do) (?:(?:it|that|this) )?(?:again|once more|one more time)|(?:try|have|give (?:it|that)) another (?:go|try|shot)|try (?:sending|to send)(?: (?:it|that))?(?: again)?|retry(?: (?:it|that))?)(?: (?:please|now|then|for me))*$/;
const VERIFY_ADDRESS = new Set([
  'spell', 'spell it', 'spell the address', 'spell email', 'spell the email', 'spell their address',
  'spell recipient', 'spell the recipient', 'verify address', 'verify the address', 'check address',
  'check the address', 'read the address', 'what is the address', "what's the address",
  'who is it going to', "who's it going to", 'which address', 'which email',
]);
const SPELL_SUBJECT = new Set(['spell subject', 'spell the subject', 'spell subject line', 'spell the subject line']);
const USE_ORIGINAL = new Set(['original', 'use original', 'use my original words', 'keep my original words', 'revert', 'undo edit']);
const CHANGE = new Set(['change', 'change it', 'edit', 'edit it', 'make a change', 'fix it', 'fix', 'revise', 'revise it', 'change something', 'i want to change it', 'tweak it', 'no', 'no thanks', 'no thank you']);
const CHANGE_RECIPIENT = new Set(['change recipient', 'change the recipient', 'different recipient', 'change who it goes to', 'change the person']);
const START_OVER = new Set(['start over', 'redo', 'redo it', 'rewrite it', 'say it again from scratch', 'let me say it again', 'let me try again', 'start again']);
// Ends a message that was cut short, using just what was already said.
const USE_HELD = new Set(["that's all", "that's it", "that's everything", "i'm done", 'done', 'finish', 'finished', 'use it', 'use that']);
const HELP = new Set(['help', 'help me', 'what can i say', 'what do i say', 'options', 'what are my options', "i'm lost", "i'm stuck"]);
const LEAVE = new Set(['goodbye', 'bye', 'stop listening', "that's all", "i'm done", 'done for now']);
const LEAVE_FOR_NOW = new Set(['give me a minute', 'give me a moment', 'give me a second', 'give me a bit', 'just a minute', 'just a moment', 'let me think', 'let me think about it', 'save it for later', 'save it', 'keep it for later', 'finish it later', 'not yet']);

// "Go back" while reviewing a draft means the last wording, not the last email.
const UNDO_CHANGE = /^(?:undo|undo (?:that|it|the change|the last change)|(?:put|change|switch) it back|go back|take that back|(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the )?(?:previous|last|earlier|old|other) (?:version|one|wording|draft)(?: better| please)?|(?:leave it )?(?:the way|how|like) it was(?: before)?)$/;
const FIRST_VERSION = /^(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the |my )?(?:original|first)(?: (?:version|one|wording|draft))?(?: better| please)?$/;
// Plainly an edit, so one request to the AI (make it) is enough; no need to
// ask first what they meant. Nothing here can lead to sending.
const EDIT = /^(?:make (?:it|that|this|the)|say\b|add\b|also (?:say|mention|add|tell|ask)|mention|include|put in|change\b.+ (?:to|into|for)\b|change the|replace|swap|remove|take out|and (?:also )?(?:say|tell|ask|add|mention)|leave out|drop the|cut|delete the (?:part|bit|line|sentence|last|first|word)|don't (?:say|mention|include)|shorten|trim|tone (?:it|that) down|soften|(?:a (?:bit|little) )?(?:more|less) \w+|(?:a (?:bit|little) )?(?:shorter|longer|warmer|friendlier|softer|firmer|nicer|simpler|politer)|it should (?:say|be)|instead of|tell (?:him|her|them) (?:also|too|that))/;
const ASKING = /^(?:(?:ok|okay|yes|yeah|no|actually|wait|um|uh|and|but|hmm|maybe|please|can you|could you|would you|can we|could we|i want to|i'd like to|i want you to|let's|just) )+/;
// "Who am I replying to again?", "who's this going to", "who is it for".
const WHO_TO = /^(?:(?:wait|sorry|um|hang on|remind me)\s+)*who(?:'s| is| am i| are we| was i)?\s*(?:this|it|that|the (?:email|reply|draft|message))?\s*(?:going|sending|writing|replying|addressed|being sent)?\s*(?:to|for)(?: again| exactly)?$/;
// "What's the subject?", "read the subject".
const WHAT_SUBJECT = /^(?:(?:wait|sorry|um|hang on|remind me)\s+)*(?:what(?:'s| is) (?:the |my )?subject(?: line)?|read (?:me )?(?:the |my )?subject(?: line)?)$/;
// Direct subject/body edit commands while reviewing a draft.
const BARE_CHANGE_SUBJECT = /^(?:(?:change|edit|fix|update|replace|set|new) )?(?:the |my )?subject(?: line)?$/;
// Only a plainly dictated subject is set as said: "change the subject to X",
// "the subject should be X". Anything else about it is a remark or a request.
const SUBJECT_TO = /^(?:(?:(?:change|edit|fix|update|set|make) (?:the |my )?subject(?: line)? (?:to|as)|new subject(?: line)?(?: is| to)?)(?: (?:say|be|read))?)\s+(.+)$/;
const SUBJECT_IS = /^(?:the |my )?subject(?: line)?(?: should be| is)\s+(.+)$/;
const SUBJECT_OTHER = /^(?:change|edit|fix|update|set|make) (?:the |my )?subject(?: line)?\s+(.+)$/;
const REWORK = /^(?:something\b.*|(?:(?:a (?:bit|little|lot)|much|even|slightly) )?(?:shorter|longer|simpler|clearer|friendlier|warmer|softer|firmer|punchier|snappier|politer|nicer|better|(?:more|less) (?:formal|casual|friendly|polite|direct|specific|clear|professional|personal|serious|urgent|descriptive|interesting))(?: please)?)$/;
const SPELLING_FIX = /\b(?:typo|spelling|spelled|misspelt|misspelled|capital|capitals|capitali[sz]e)\b/;
const SUBJECT_FINE = /^(?:(?:really|just|all|perfectly|pretty|quite) )*(?:fine|good|ok|okay|great|perfect|right|correct|nice)(?: (?:as (?:it )?is|as it stands|now|for now|though|thanks|thank you|enough|like that))*(?: (?:(?:and|so|then|just) )*(?:please )?send (?:it|that)(?: (?:please|now))?)?$/;
const SUBJECT_REMARK = /^(?:(?:really|just|still|a bit|a little|kind of|sort of|way|far|pretty|quite|totally|all) )*(?:(?:too|not)\b|(?:wrong|incorrect|long|short|bad|weird|odd|off|boring|missing|empty|blank|confusing|misleading|vague|different|misspelled|misspelt)(?: (?:though|now|please|and|so|send it|send that))*$)|^(?:it|it's|its|that's|what|why|how|about|the same)\b/;
const SAYS_SEND = /\bsend (?:it|that)\b/;
// Said at "say the new subject" when they'd rather not after all.
const KEEP_SUBJECT = /^(?:(?:actually|wait|um|uh|oh|ok|okay|please|just|yes|yeah|no|nope) )*(?:no|nope|nah|no thanks|no thank you|never ?mind|cancel(?: (?:it|that))?|forget (?:it|that)|don't change (?:it|that|anything|the subject)|(?:leave|keep) (?:it|that|the subject|the old one)(?: (?:as (?:it )?(?:is|was)|how it (?:is|was)|the way it (?:is|was)|alone))?|(?:it's|it is|that's) (?:fine|good|ok|okay)(?: as it is)?)(?: (?:please|then|thanks))*$/;
const BARE_CHANGE_BODY = /^(?:(?:change|edit|fix|update|replace|rewrite) )?(?:the |my )?(?:message|body|whole message|text|email body)$/;
const GIVE_UP = /\b(?:cancel|delete|discard|forget|scrap|bin|trash|throw|toss|dump|ditch|kill (?:it|that|this)|get rid|never ?mind|(?:don't|do not) (?:want|send|bother)|changed my mind)\b/;

// "Forget that last thing I said" is about the last change, not the email.
const PART_OF_IT = /\b(?:last|that) (?:thing|bit|part|change|line|sentence|word|edit)\b|\bwhat (?:i|you) just\b/;
// "Don't send that" is only that: not sent. Their words are kept.
const HOLD_IT = /\b(?:don't|do not) send\b/g;
const givesUp = (said: string) => GIVE_UP.test(said.replace(HOLD_IT, '')) && !PART_OF_IT.test(said);

const namesFit = (name: string, asked: string) => {
  const theirs = normalize(name).split(' ');
  return normalize(asked).split(' ').every((w) => theirs.includes(w));
};

// Words no sentence ends on.
const TRAILS_OFF = /\b(?:the|a|an|my|your|and|but|because|i'll|we'll|i've|we've)[\s,.…]*$/i;
const CONFIRM_PROMPT = 'Send it, or change it?';
// Spoken with every bit of help inside a draft, so the way out is never a secret.
export const LEAVE_HINT = 'To stop, say "leave the draft". I\'ll keep it.';
const DUPLICATE_CONFIRM_PROMPT = 'Say "check sent", "send anyway", "change it", or "cancel".';
const DUPLICATE_WARNING = 'Warning: your last attempt may already have sent, so sending again could send a duplicate. ';

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

// What an email in Sent would have to match to be this one.
const wordingOf = (d: ReadyDraft): string => JSON.stringify([d.to.toLowerCase(), d.subject, d.body, d.reply?.threadId ?? '', (d.cc ?? []).map((c) => c.email.toLowerCase())]);

function draftSnapshot(d: ReadyDraft): string {
  return JSON.stringify([
    d.to,
    d.toName,
    d.subject,
    d.body,
    d.reply?.threadId ?? '',
    d.reply?.messageId ?? '',
    d.reply?.references ?? '',
    ...(d.cc ?? []).map((c) => c.email),
  ]);
}

const joinNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);

// Who a draft goes to, in a few words: "Sarah and 2 others".
export function sentTo(d: Pick<ReadyDraft, 'toName' | 'cc'>): string {
  const n = d.cc?.length ?? 0;
  return n ? `${d.toName} and ${n === 1 ? spokenName(d.cc![0]) : `${n} others`}` : d.toName;
}

// Every name when there are a few; "who is it going to?" always gives them all.
function copied(d: ReadyDraft, all = false): string {
  const names = (d.cc ?? []).map((c) => spokenName(c));
  if (!names.length) return '';
  return `, with ${joinNames(all || names.length <= 6 ? names : [...names.slice(0, 5), `${names.length - 5} others`])} copied`;
}

// In a longer email, the one sentence a change touched, so they hear what
// changed before the whole thing is read again. Empty when it's short, or when
// more than one sentence moved. Never a substitute for the full reading.
const LONG_DRAFT_WORDS = 35;
function whatChanged(before: string, now: string): string {
  if (countWords(now) < LONG_DRAFT_WORDS) return '';
  const sentences = (s: string) => toSpeakable(s).split(/(?<=[.!?])\s+/).filter(Boolean);
  const old = new Set(sentences(before));
  const fresh = sentences(now).filter((s) => !old.has(s));
  return fresh.length === 1 && countWords(fresh[0]) <= 30 ? `Now: “${fresh[0]}” In full: ` : '';
}

function spellLiteral(text: string): string {
  return text
    .split('')
    .map((ch) => {
      if (ch === '@') return 'at';
      if (ch === '.') return 'dot';
      if (ch === '-') return 'dash';
      if (ch === '_') return 'underscore';
      if (ch === '+') return 'plus';
      if (ch === ' ') return 'space';
      return ch;
    })
    .join(' ');
}

function capitalizeSentence(s: string): string {
  const t = s.trim();
  if (!t) return t;
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
}

function fallbackSubject(text: string): string {
  const words = text.replace(/[.!?]+$/, '').split(/\s+/).slice(0, 6).join(' ');
  return capitalizeSentence(words).replace(/[.!?]$/, '');
}

// An earlier wording, with what they had said by then.
type Version = Draft & { said: string[]; original: string };

// A new email's words, plus everything they've asked to change since.
interface Work {
  step: Step | null;
  draft: ReadyDraft;
  candidates: Contact[];
  found: Contact[];
  pendingMessage: string;
  askedFor: string;
  greetAs: string;
  asked: AskedQuestions | null;
  nudged: boolean;
  versions: Version[];    // earlier wordings, oldest first
  undone: Version[];      // wordings they undid, for "redo"
  said: string[];         // what they dictated, then each change they asked for
  unfinished: string;     // a change waiting on a detail only they know
  originalDictation: string;
  held: string;
  replyNote: string;
  source: MailMessage | null; // the email its details come from
  filled: Filled[];
  wanting: Unfilled | null;
  // Goes wherever the draft goes: setting it aside must not lose the warning.
  duplicateRisk: boolean;
  risked: { to: string; attempt: SendIdentifiers | null } | null;
  lastSendAttempt: SendIdentifiers | null;
  attemptOf: string;
  givenSubject: string;   // said by them, before there were words to go with it
}

// The end of a sentence exactly as the recognizer wrote it, given the same
// words normalized. Keeps capitals and punctuation for the AI.
export function asSpoken(original: string, normalizedTail: string): string {
  const words = original.trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const tail = words.slice(i).join(' ');
    if (normalize(tail) === normalizedTail) return tail;
  }
  return normalizedTail;
}

// Lasting preferences about how they write ("no exclamation marks"), in
// their words. Kept on the phone; sent with writing requests as their words.
export interface StyleMemory { notes(): string[]; add(note: string): void }
// A name spelled out when asked: letters, "P for papa", the phonetic alphabet,
// with or without "it's spelled". Three letters at least, so two names that
// happen to be alphabet words ("Charlie Echo") stay names.
function spelledName(text: string): string | null {
  const letters = text.replace(/\b([a-z])[, ]+(?:for|as in|like) [a-z]+/gi, '$1');
  const found = spelledCorrection(letters)?.word ?? lettersFrom(letters);
  return found && found.length >= 3 ? found : null;
}

export const memoryStyle = (initial: string[] = [], save?: (all: string[]) => void): StyleMemory => {
  let all = [...initial];
  return {
    notes: () => [...all],
    add: (note) => {
      const clean = note.trim().slice(0, 200);
      if (!clean || all.some((n) => n.toLowerCase() === clean.toLowerCase())) return;
      all = [...all, clean].slice(-8);
      save?.(all);
    },
  };
};

// Taking Tyto up on a suggestion it just made.
const ACCEPT = /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|all right|go on|go on then|go ahead|please|do it|do that|good idea|good call|fair enough|that's better|sounds good|sounds better|why not|let's do that|go for it|use that|use it|(?:pop|put|stick|add|chuck|include|write|say|use) (?:it|that|this)(?: (?:in|on|there|too|as well|at the end|on the end|in there))*)(?:,? please| then| thanks)?\s*)+$/;

// First names that are also ordinary words.
const WORD_NAMES = new Set('will may june april august mark bill grace hope rose pat art faith joy sky summer rob sue frank don dawn max gene guy ray rich bob jack sam ben dean chance drew'.split(' '));

// "alex chen" → "Alex". Pronouns, addresses and descriptions aren't names.
function firstWord(spoken: string): string {
  const word = spoken.trim().split(/\s+/)[0] ?? '';
  if (!/^[a-z][a-z'-]{1,20}$/i.test(word) || /^(?:him|her|them|that|this|the|my|our|his|their|someone|somebody|it)$/i.test(word)) return '';
  return word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function looksTruncated(source: string, result: string, instruction = ''): boolean {
  const srcLen = source.trim().length;
  const resLen = result.trim().length;
  if (srcLen < 600) return false;
  if (instruction && /\b(?:short|shorter|brief|condense|trim|cut|remove|delete|summar|one sentence|two sentences)\b/i.test(instruction)) {
    return false;
  }
  return resLen < srcLen * 0.35;
}

// A reading of the draft that lets the next "send" count.
interface Review { token: number; draftVersion: number; snapshot: string; validTurnSeq: number; completedAt: number; whole: boolean }

export class Composer {
  private step: Step | null = null;
  private draft: ReadyDraft = { to: '', toName: '', subject: '', body: '', reply: null };
  private originalDictation = '';
  private unclearCount = -1;
  private held = ''; // dictation cut short by a pause or a call
  private replyNote = ''; // said when replies go somewhere other than the sender
  private candidates: Contact[] = [];
  private found: Contact[] = []; // everyone by the name last asked for
  private pendingMessage = '';
  private askedFor = '';
  // The person's first name as the user said it ("Alex"), for the writer's
  // greeting. Never taken from Gmail or contacts, so it adds nothing private.
  private greetAs = '';
  private givenSubject = '';
  private questionHeard = false;
  // The email they may use details from, what the phone put in from it, a detail
  // it is asking them about, and what to say about where the last ones came from.
  private source: MailMessage | null = null;
  private filled: Filled[] = [];
  private wanting: Unfilled | null = null;
  private tookFrom = '';
  private versions: Version[] = [];
  private undone: Version[] = [];
  // Set when the edit just made lost a "not", for that wording's readback.
  private lostNot = -1;
  private signal: AbortSignal | undefined;
  private said: string[] = [];
  private unfinished = '';
  // Drafts set aside while they do something else, most recent last.
  private parked: Work[] = [];
  // The last draft thrown away, in case "cancel" was misheard.
  private thrown: Work | null = null;
  private draftVersion = 0;
  private turnSeq = 0;
  private readbackTokenSeq = 0;
  private pendingReadback: { token: number; draftVersion: number; snapshot: string } | null = null;
  // `whole`: played to the end, with nothing said or asked since.
  private completedReadback: Review | null = null;
  private cameBack = false;
  private lastReadbackOutcome: SpeakOutcome | 'pending' | null = null;
  private lastListenId: number | null = null;
  private affirmed = false;
  // An earlier attempt may have gone. Rewording the draft doesn't change that, so
  // only a different recipient, a confirmed send or giving the draft up ends it.
  private duplicateRisk = false;
  // Who an unconfirmed send went to, while the draft is being pointed elsewhere.
  private risked: { to: string; attempt: SendIdentifiers | null } | null = null;
  // What "try again" means: a remark that couldn't be worked on, or a send that
  // certainly didn't leave. Forgotten once anything else is said.
  private retry: { remark: string } | 'send' | null = null;
  private lookupFailed = '';
  private warnings: string[] = [];
  // Warnings about the wording that they have already heard in full.
  private warned = new Set<string>();
  private lastSendAttempt: SendIdentifiers | null = null;
  private wouldNotGo = false; // the last try at sending this failed, and nothing left
  private attemptOf = ''; // the wording that attempt carried

  // A name Tyto is asking them to spell, and whether it has asked this draft.
  private spellAsk: Doubt | null = null;
  private spellAsked = false;
  // How often the name it heard turned out right; once it keeps being right,
  // it stops asking when the recognizer gave no other spelling.
  private heardRight = 0;

  constructor(
    private contacts: ContactsDeps,
    private ai: AiClient,
    private nowFn: () => number = () => Date.now(),
    private spellings: SpellingMemory = memorySpellings(),
    private style: StyleMemory = memoryStyle(),
  ) {}

  // A change Tyto offered ("I'd drop the apology. Want that?"), kept until
  // they answer or anything else happens. Never applied without their yes.
  private offered: { draft: Draft; version: number } | null = null;
  // The questions in the email being answered, and whether the reply's first
  // readback has already mentioned one it seems to miss.
  private asked: AskedQuestions | null = null;
  private nudged = false;
  private nudge = '';

  // What has happened so far, in general terms, for the AI (Assistant.journal).
  context: () => { log?: string[]; situation?: string } = () => ({});

  // Called when new words are waiting on the AI, so they can be stored first.
  onHeld?: () => void;

  get active(): boolean {
    return this.step !== null;
  }

  get sending(): boolean {
    return this.step === 'sending';
  }

  // The open draft, when a send of it was never confirmed.
  get unconfirmed(): { draft: ReadyDraft; identifiers: SendIdentifiers | null } | null {
    if (!this.step || (!this.duplicateRisk && !this.risked)) return null;
    return { draft: { ...this.draft, reply: this.draft.reply ? { ...this.draft.reply } : null }, identifiers: this.sentAsIs };
  }

  // The unconfirmed attempt, if it was of this very wording. Changed since, and
  // finding the attempt in Sent says nothing about this one.
  private get sentAsIs(): SendIdentifiers | null {
    return this.lastSendAttempt && this.attemptOf === wordingOf(this.draft) ? this.lastSendAttempt : null;
  }

  // The same message to the same person, only under another subject or thread.
  get sameMessage(): boolean {
    const [to, , body] = this.attemptOf ? JSON.parse(this.attemptOf) : [];
    return to === this.draft.to.toLowerCase() && body === this.draft.body;
  }

  // Whatever was attempted last, reworded since or not.
  get earlierAttempt(): SendIdentifiers | null {
    return this.duplicateRisk ? this.lastSendAttempt : this.risked?.attempt ?? null;
  }

  // The earlier one turned up in Sent, and this one is different.
  settleRisk(): void {
    const { attempt = this.lastSendAttempt } = this.risked ?? {};
    if (attempt && this.attemptOf) this.went = { attempt, as: this.attemptOf };
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.risked = null;
    this.invalidateReview();
  }

  // "Not sent", but only when that's known.
  private get unsent(): string {
    return this.duplicateRisk ? '' : ', not sent';
  }

  get hasDuplicateRisk(): boolean {
    return this.duplicateRisk;
  }

  get lastAttemptIdentifiers(): SendIdentifiers | null {
    return this.sentAsIs;
  }

  // For the screen. 'ready' uses the same check that lets "send" through, so
  // "Ready to send" can never show for a draft that "send" would refuse.
  view(): DraftView | null {
    if (!this.step) return null;
    const stage: DraftStage =
      this.step === 'to' || this.step === 'pick' ? 'recipient'
        : this.step === 'message' ? 'dictating'
          : this.step === 'sending' ? 'sending'
            : this.canSendCurrentDraft(this.completedReadback, this.turnSeq) ? 'ready'
              : 'review';
    return {
      stage,
      toName: sentTo(this.draft),
      address: this.draft.to,
      subject: this.draft.subject,
      body: this.draft.body,
      isReply: !!this.draft.reply,
      duplicateRisk: this.duplicateRisk,
      keeps: this.hasUnsavedContent(),
    };
  }

  // Where things stand, for deciding whether a remark is about this draft.
  get stage(): 'none' | 'recipient' | 'dictating' | 'review' {
    if (!this.step) return 'none';
    if (this.step === 'to' || this.step === 'pick') return 'recipient';
    return this.step === 'confirm' || this.step === 'change' ? 'review' : 'dictating';
  }

  get isReply(): boolean {
    return !!this.draft.reply;
  }

  // The Message-ID of the email the open draft answers.
  get replyingToId(): string {
    return this.step ? this.draft.reply?.messageId ?? '' : '';
  }

  // Phrases the draft review always keeps for itself.
  owns(said: string): boolean {
    if (this.spellAsk) return true;
    // Answers to "what should I change?" and "what should I put?".
    if (this.unfinished || this.wanting || (this.step === 'change' && CHANGE_PART.test(said))) return true;
    if (NEW_EMAIL.test(said)) return false;
    if (isExplicitSend(said) || isLooseSend(said) || (this.step === 'confirm' && this.figureIn(said))) return true;
    return [RESEND_ANYWAY, NON_AUTHORIZING_AFFIRMATIVES, CANCEL, NOT_NOW, READ_BACK, CHECK_SENT, VERIFY_ADDRESS, SPELL_SUBJECT, USE_ORIGINAL, CHANGE, CHANGE_RECIPIENT, START_OVER, HELP, LEAVE, LEAVE_FOR_NOW].some((set) => set.has(said))
      || WHO_TO.test(said) || asksWhoTo(said)
      || UNDO_CHANGE.test(said) || REDO.test(said) || SAYS_NOW.test(said) || !!exactWords(said) || FIRST_VERSION.test(said) || BLOCKED_SEND_PHRASE.test(said);
  }

  isEdit(said: string): boolean {
    return !!swapIn(said) || EDIT.test(said.replace(ASKING, ''));
  }

  isSend(said: string): boolean {
    return isExplicitSend(said);
  }

  // ─── Setting a draft aside ─────────────────────────────────────────────────

  // "Go back" means the previous wording while there is one.
  get canGoBack(): boolean {
    return (this.step === 'confirm' || this.step === 'change' || (this.step === 'message' && !this.held)) && this.versions.length > 0;
  }

  get draftTo(): string {
    return this.step ? this.draft.to : '';
  }

  // Who the open draft is to, for saying so. Empty if nobody yet.
  get draftName(): string {
    return this.step ? this.draft.toName : '';
  }

  // Erasing everything: the open draft, those set aside, and one thrown away.
  forgetAll(): void {
    this.cancel();
    this.parked = [];
    this.thrown = null;
  }

  // The draft as it stands, or what they've said of it so far.
  get words(): string {
    return this.step ? this.held || this.draft.body || this.pendingMessage : '';
  }

  get parkedCount(): number {
    return this.parked.length;
  }

  // Whether the open draft is the one just brought back from being thrown away.
  get wasThrown(): boolean {
    return this.step === 'confirm' && this.cameBack;
  }

  get parkedName(): string | null {
    return this.parked.length ? this.parked[this.parked.length - 1].draft.toName || 'someone' : null;
  }

  // "Make sure that goes to Sarah" can come back as a request to write the same
  // thing to Sarah. One email, not two: the copy set aside goes.
  dropTwin(): boolean {
    const last = this.parked[this.parked.length - 1];
    if (!this.step || !last || last.duplicateRisk) return false;
    const same = normalize(last.draft.body) === normalize(this.draft.body) && last.draft.to.toLowerCase() === this.draft.to.toLowerCase()
      && (last.draft.reply?.threadId ?? '') === (this.draft.reply?.threadId ?? '');
    if (!same || !this.draft.body) return false;
    this.parked.pop();
    return true;
  }

  park(): void {
    if (!this.step) return;
    this.questionHeard = false;
    this.parked.push(this.snapshot());
    this.cancel();
  }

  private snapshot(): Work {
    const {
      step, draft, candidates, found, pendingMessage, askedFor, greetAs, asked, nudged, versions, undone, said, unfinished,
      originalDictation, held, replyNote, duplicateRisk, risked, lastSendAttempt, attemptOf, source, filled, wanting, givenSubject,
    } = this;
    return {
      step, draft, candidates, found, pendingMessage, askedFor, greetAs, asked, nudged, versions, undone, said, unfinished,
      originalDictation, held, replyNote, duplicateRisk, risked, lastSendAttempt, attemptOf, source, filled, wanting, givenSubject,
    };
  }

  // A draft that comes back has not been read out, whatever was true before.
  private bringBack(work: Work): void {
    Object.assign(this, work);
    if (!this.draft.to) this.step = 'to';
    this.draftVersion += 1;
    this.invalidateReview();
  }

  // Starting again, with no new words yet: what they had is still theirs.
  private takeUpLast(): void {
    if (this.step === 'message' && !this.draft.body && !this.held && this.versions.length) this.show(this.versions.pop()!);
  }

  private throwAway(): Turn {
    this.takeUpLast();
    if (!this.draft.body) {
      this.cancel();
      return { say: 'Okay.' };
    }
    this.thrown = { ...this.snapshot(), step: 'confirm', unfinished: '' };
    this.cameBack = false;
    this.cancel();
    return { say: "Okay, it's gone. Undo if you want it back." };
  }

  // Bring back a draft that was thrown away. Read out again, like any other.
  recover(): Turn | null {
    const work = this.thrown;
    if (!work || this.step) return null;
    this.thrown = null;
    this.bringBack(work);
    this.cameBack = true;
    return this.draft.to ? this.makeReadbackTurn("It's back. ") : this.resumePrompt();
  }

  // The people Tyto asked them to choose between.
  get choices(): readonly Contact[] {
    return this.step === 'pick' ? this.candidates : [];
  }

  choose(person: Contact): Promise<Turn> {
    return this.setRecipient(person, this.askedFor);
  }

  forgetThrown(): void {
    this.thrown = null;
  }

  // Back to a draft set aside: the one to that person, or else the last one.
  // With one already open, that one is set aside instead. Always read out
  // again before it can be sent.
  // Who the drafts are to, when none of them is to the person named.
  noneTo(name: string): string[] | null {
    const names = [...(this.step && this.draft.toName ? [this.draft.toName] : []), ...this.parked.map((w) => w.draft.toName).reverse()].filter(Boolean);
    return names.length && !names.some((n) => namesFit(n, name)) ? Array.from(new Set(names)) : null;
  }

  unpark(to?: string): Turn | null {
    const wanted = to ? this.parked.findIndex((w) => namesFit(w.draft.toName, to)) : -1;
    if (this.step && (!this.parked.length || (to && wanted < 0))) return this.resumePrompt();
    const at = wanted >= 0 ? wanted : this.parked.length - 1;
    const [work] = this.parked.splice(at, 1);
    if (!work) return null;
    if (this.step) this.park();
    this.bringBack(work);
    return this.resumePrompt();
  }

  // For the AI's situation line. Generic on purpose: no names or content.
  describe(): string {
    if (!this.step) return '';
    if (this.step === 'sending') return 'Tyto is sending an email.';
    if (this.step === 'to' || this.step === 'pick') return 'Tyto is asking who a new email should go to.';
    if (this.step === 'message') return 'Tyto is waiting for the user to dictate an email.';
    return 'A draft email is ready and Tyto asked whether to send it, change it, or cancel.';
  }

  // Words kept from before a pause: the end of them, to carry on from.
  get heldTail(): string {
    const words = this.held.split(/\s+/).filter(Boolean);
    return words.length > 14 ? `… ${words.slice(-14).join(' ')}` : words.join(' ');
  }

  // A number they name that is in the draft: "the number eight".
  private figureIn(said: string): string | null {
    const figure = said.match(/^(?:(?:yes|yeah|no|it's|its|as in|i said|i meant) )*(?:the )?(?:number|figure) (\w+)$/)?.[1];
    return figure && normalize(this.draft.body).split(' ').includes(figure) ? figure : null;
  }

  get copiesTo(): number {
    return this.draft.cc?.length ?? 0;
  }

  // Everyone on the original email, or with none, the sender alone. Read out
  // again with every name before it can be sent.
  copyIn(cc: Address[]): Turn {
    this.draft = { ...this.draft, cc: cc.length ? cc : undefined };
    this.draftVersion += 1;
    this.invalidateReview();
    if (this.draft.body && this.step !== 'message') {
      this.step = 'confirm';
      return this.makeReadbackTurn('Okay. ');
    }
    return { say: `Okay, replying to ${cc.length ? '' : 'just '}${this.draft.toName}${copied(this.draft)}. Go ahead.`, listen: 'dictation' };
  }

  get copying(): boolean {
    return !!this.draft.cc?.length;
  }

  invalidateReview(): void {
    this.pendingReadback = null;
    this.completedReadback = null;
    this.lastReadbackOutcome = null;
    this.offered = null; // a later "yes" is about something else
    this.turnSeq += 1;
  }

  resumePrompt(): Turn | null {
    if (!this.step) return null;
    if (this.step === 'sending') {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    this.invalidateReview();
    const who = this.draft.toName;
    switch (this.step) {
      case 'to':
      case 'pick':
        return { say: 'You were starting an email. Who should it go to?' };
      case 'message':
      case 'body':
        if (this.held) {
          return {
            say: `You were writing to ${who}. So far: ${toSpeakable(this.held)}. Carry on, or tell me that's all.`,
            listen: 'dictation',
          };
        }
        if (this.step === 'message' && this.versions.length) {
          this.takeUpLast();
          return this.makeReadbackTurn("Here's the one you had. ");
        }
        if (this.step === 'message') return { say: `You were writing to ${who}. What should it say?`, listen: 'dictation' };
        this.step = 'confirm';
        return this.makeReadbackTurn("Here's your draft. ");
      default:
        this.step = 'confirm';
        return this.makeReadbackTurn("Here's your draft. ");
    }
  }

  // Keep words dictated before a pause. They are read out on return, never sent
  // or polished by themselves.
  hold(text: string): void {
    const words = text.trim();
    if (!words || (this.step !== 'message' && this.step !== 'body')) return;
    this.held = this.held ? `${this.held} ${words}` : words;
  }

  // True when an active draft has a known recipient and actual written or
  // partially dictated content worth preserving across Home and restarts.
  hasUnsavedContent(): boolean {
    if (!this.step) return false;
    if (!this.draft.to) return !!(this.pendingMessage.trim() || this.draft.body.trim());
    if (this.step === 'message' && this.versions.length) return true;
    return !!(
      this.draft.body.trim()
      || this.held.trim()
      || this.originalDictation.trim()
      || this.pendingMessage.trim()
      || this.givenSubject
    );
  }

  // Null when there is nothing worth keeping yet.
  save(): SavedDraft | null {
    // The open one, or with nothing to keep there, the one set aside last. The
    // rest go with it: starting another email must not cost anyone the first.
    const all = [...this.parked, this.snapshot()].flatMap((w) => this.saved(w) ?? []);
    const main = all.pop();
    return main ? { ...main, ...(all.length ? { others: all } : {}) } : null;
  }

  private saved(w: Work): SavedDraft | null {
    if (!w.step) return null;
    // Written, but not yet to anybody: "which Sam?"
    if (!w.draft.to) {
      const waiting = w.pendingMessage.trim();
      return waiting || w.draft.body ? { step: 'to', waiting, draft: { ...w.draft, reply: null }, original: w.originalDictation, held: '', replyNote: '', duplicateRisk: false, attempt: null, ...(w.filled.length ? { filled: w.filled } : {}) } : null;
    }
    // Starting again, with no new words yet: the last ones are kept.
    const before = w.step === 'message' && !w.held && !w.draft.body ? w.versions[w.versions.length - 1] : undefined;
    if (before) return this.saved({ ...w, step: 'confirm', draft: { ...w.draft, subject: w.draft.reply ? w.draft.subject : before.subject, body: before.body }, originalDictation: before.original || before.body });
    const step = w.step === 'message' || w.step === 'body' ? w.step : 'confirm';
    if (step === 'confirm' && !w.draft.body) return null;
    return {
      step,
      draft: { ...w.draft, reply: w.draft.reply ? { ...w.draft.reply } : null },
      original: w.originalDictation,
      held: w.held,
      replyNote: w.replyNote,
      duplicateRisk: w.duplicateRisk,
      attempt: w.lastSendAttempt,
      ...(w.lastSendAttempt && w.attemptOf !== wordingOf(w.draft) ? { attemptOf: w.attemptOf } : {}),
      ...(w.filled.length ? { filled: w.filled } : {}),
      ...(w.givenSubject ? { givenSubject: w.givenSubject } : {}),
    };
  }

  load(saved: SavedDraft): void {
    for (const other of saved.others ?? []) {
      this.loadOne(other);
      this.parked.push(this.snapshot());
    }
    this.loadOne(saved);
  }

  private loadOne(saved: SavedDraft): void {
    this.restore(saved.draft, { ambiguous: saved.duplicateRisk, identifiers: saved.attempt });
    if (saved.attemptOf !== undefined) this.attemptOf = saved.attemptOf;
    this.step = saved.step;
    this.pendingMessage = saved.waiting ?? '';
    this.originalDictation = saved.original;
    // Nothing of the draft before it, and the name in "Hi Alex" stays masked.
    this.said = [];
    this.versions = [];
    this.undone = [];
    const first = firstWord(saved.draft.toName);
    this.greetAs = first && saved.draft.body.includes(first) ? first : '';
    this.held = saved.held;
    this.replyNote = saved.replyNote;
    this.source = null;
    this.wanting = null;
    this.filled = saved.filled ?? [];
    this.givenSubject = saved.givenSubject ?? '';
  }

  cancel(): void {
    this.step = null;
    this.spellAsk = null;
    this.spellAsked = false;
    this.risked = null;
    this.held = '';
    this.replyNote = '';
    this.draft = { to: '', toName: '', subject: '', body: '', reply: null };
    this.originalDictation = '';
    this.candidates = [];
    this.found = [];
    this.askedFor = '';
    this.greetAs = '';
    this.givenSubject = '';
    this.questionHeard = false;
    this.source = null;
    this.filled = [];
    this.wanting = null;
    this.tookFrom = '';
    this.asked = null;
    this.nudged = false;
    this.nudge = '';
    this.offered = null;
    this.pendingMessage = '';
    this.versions = [];
    this.undone = [];
    this.said = [];
    this.unfinished = '';
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.retry = null;
    this.wouldNotGo = false;
    this.warned.clear();
    this.affirmed = false;
    this.draftVersion += 1;
    this.invalidateReview();
  }

  markSent(): void {
    this.cancel();
  }

  markSendFailed(opts: { ambiguous?: boolean; identifiers?: SendIdentifiers | null } = {}): void {
    if (!this.draft.to && !this.draft.body) {
      this.cancel();
      return;
    }
    this.step = 'confirm';
    if (opts.ambiguous) {
      this.duplicateRisk = true;
      if (opts.identifiers) {
        this.lastSendAttempt = opts.identifiers;
        this.attemptOf = wordingOf(this.draft);
      }
    } else {
      this.lastSendAttempt = null;
      this.retry = 'send';
      this.wouldNotGo = true;
    }
    this.invalidateReview();
  }

  // Put a draft back on the table after a failed send.
  restore(draft: ReadyDraft, opts: { ambiguous?: boolean; identifiers?: SendIdentifiers | null } = {}): void {
    this.draft = { ...draft, reply: draft.reply ? { ...draft.reply } : null };
    this.draftVersion += 1;
    this.step = 'confirm';
    this.duplicateRisk = !!opts.ambiguous;
    this.lastSendAttempt = opts.ambiguous ? (opts.identifiers ?? null) : null;
    this.attemptOf = this.lastSendAttempt ? wordingOf(this.draft) : '';
    this.invalidateReview();
  }

  async start(opts: { to?: string; subject?: string; message?: string; replyTo?: MailMessage; spoken?: string; about?: MailMessage | null; cc?: Address[] }): Promise<Turn> {
    // Never over the top of something they've written.
    if (this.step && this.draft.to && (this.draft.body || this.held)) this.park();
    else this.cancel();
    this.went = null;
    this.thrown = null;
    this.signal = undefined;
    // "I want to write to Peter", then a reply to him: nothing was written there.
    this.parked = this.parked.filter((w) => w.draft.to || w.draft.body || w.held || w.pendingMessage);
    this.greetAs = firstWord(opts.spoken ?? opts.to ?? '');
    this.givenSubject = opts.subject ? capitalizeSentence(opts.subject).replace(/[.]$/, '') : '';
    const message = opts.message?.trim() ?? '';
    this.source = opts.replyTo ?? opts.about ?? null;
    if (opts.replyTo) {
      this.draft = this.replyDraft(opts.replyTo);
      if (opts.cc?.length) this.draft.cc = opts.cc;
      this.asked = questionsIn(opts.replyTo);
      if (message) return this.writeDraft(message);
      this.step = 'message';
      // One of the addresses is their own; any more, and others were on it.
      const others = new Set([...opts.replyTo.to, ...(opts.replyTo.cc ?? [])].map((a) => a.email.toLowerCase()).filter((e) => e !== this.draft.to.toLowerCase()));
      const just = !opts.cc?.length && others.size > 1 ? 'just ' : '';
      return { say: `Replying to ${just}${this.draft.toName}${copied(this.draft)}. ${this.replyNote}Go ahead.`, listen: 'dictation' };
    }
    this.pendingMessage = message;
    if (!opts.to) {
      this.step = 'to';
      return { say: 'Who should it go to?' };
    }
    return this.findRecipient(opts.to);
  }

  private replyDraft(m: MailMessage, body = ''): ReadyDraft {
    const target = m.replyTo ?? m.from;
    // Reply-To can point anywhere, and the name alone wouldn't give it away.
    const elsewhere = m.replyTo && m.from && m.replyTo.email.toLowerCase() !== m.from.email.toLowerCase();
    this.replyNote = elsewhere ? `Replies go to a different address, ${fullSpokenAddress(m.replyTo!.email)}. ` : '';
    return {
      to: target?.email ?? '',
      toName: spokenName(target),
      subject: replySubject(m.subject),
      body,
      reply: { threadId: m.threadId, messageId: m.messageId, references: m.references, originalSubject: m.subject },
    };
  }

  // "Reply to that one instead": same words, different email. The new name is
  // read out with the whole message before anything can be sent.
  redirectTo(m: MailMessage): Turn {
    this.noteRisk();
    this.draft = this.replyDraft(m, this.draft.body);
    this.newRecipient();
    this.sameAgain();
    this.askedFor = '';
    this.greetAs = '';
    this.asked = questionsIn(m);
    this.source = m;
    this.nudged = false;
    this.found = [];
    this.candidates = [];
    if (this.draft.body) {
      // Their name is from Gmail, so it isn't written in where the AI might see it.
      this.regreet('');
      this.step = 'confirm';
      return this.makeReadbackTurn('Switched. ');
    }
    this.step = 'message';
    return { say: `Okay, ${this.draft.toName} instead. ${this.replyNote}Go ahead.`, listen: 'dictation' };
  }

  // "Hey Alex," must not travel to someone else.
  private regreet(name: string): void {
    const first = this.draft.toName.split(/\s+/)[0]?.toLowerCase();
    this.draft.body = this.draft.body.replace(/^((?:[Hh]i|[Hh]ey|[Hh]ello|[Dd]ear))( (?!(?:all|there|team|everyone|both|guys|folks)\b)([A-Z][\w'-]*))(?=[,!.:\n])/,
      (all: string, hello: string, _spaced: string, old: string) => (old.toLowerCase() === first ? all : name ? `${hello} ${name}` : hello));
  }

  // "Send it to Sarah instead": becomes a new email, outside the old thread.
  async redirectToPerson(name: string): Promise<Turn> {
    this.signal = undefined; // the last answer's, not this request's
    this.noteRisk();
    if (this.draft.reply) {
      this.draft = { ...this.draft, reply: null, subject: this.draft.body ? fallbackSubject(this.draft.body) : '' };
      // The old email's subject is somebody else's words. "Undo" mustn't bring
      // it along, to the new person or to the AI.
      const own = (v: Version): Version => ({ ...v, subject: fallbackSubject(v.body) });
      this.versions = this.versions.map(own);
      this.undone = this.undone.map(own);
    }
    this.draft.to = '';
    this.draft.toName = '';
    delete this.draft.cc;
    this.replyNote = '';
    this.newRecipient();
    return this.findRecipient(name);
  }

  // Addressed to someone else: nothing said or sent before counts for it.
  private noteRisk(): void {
    if (this.duplicateRisk && this.draft.to) this.risked = { to: this.draft.to.toLowerCase(), attempt: this.lastSendAttempt };
  }

  // Pointed back at whoever may already have it: that is still a second copy.
  private sameAgain(): void {
    if (this.risked?.to !== this.draft.to.toLowerCase()) return;
    this.duplicateRisk = true;
    this.lastSendAttempt = this.risked.attempt;
  }

  private newRecipient(): void {
    this.questionHeard = false;
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.unfinished = '';
    this.invalidateReview();
  }

  private isStaleInput(meta?: InputMeta): boolean {
    if (!meta) return false;
    if (meta.stale) return true;
    if (meta.listenId !== undefined && this.lastListenId !== null && meta.listenId <= this.lastListenId) {
      return true;
    }
    if (this.completedReadback) {
      if (meta.startedAt !== undefined && meta.startedAt < this.completedReadback.completedAt) return true;
      if (meta.heardAt !== undefined && meta.heardAt < this.completedReadback.completedAt) return true;
    }
    return false;
  }

  // Something happened while waiting on the network or the AI, including
  // their interrupting: whatever comes back now is no longer wanted.
  private moved(version: number, turn: number): boolean {
    return this.draftVersion !== version || this.turnSeq !== turn || !!this.signal?.aborted;
  }

  // "Who is it going to?" wants a name. Letters are for when they ask to spell it.
  private verifyAddressTurn(said: string, nextHint: string, listen?: 'command' | 'dictation'): Turn {
    const addr = this.draft.to;
    const spoken = fullSpokenAddress(addr);
    if (!/\b(?:spell|verify|check)\b/.test(said)) {
      return { say: `${this.draft.toName}, at ${spoken}${copied(this.draft, true)}. ${nextHint}`.trim(), ...(listen ? { listen } : {}) };
    }
    const spelled = spellLiteral(addr);
    return {
      say: `Recipient: ${this.draft.toName}, ${spoken}. Spelled: ${spelled}${copied(this.draft, true)}. ${nextHint}`,
      ...(listen ? { listen } : {}),
    };
  }

  async handle(text: string, meta?: InputMeta): Promise<ComposeOutcome> {
    if (meta?.signal?.aborted) return { turn: { say: '', quiet: true } };
    if (this.step === 'sending') {
      return { turn: { say: "I'm still sending your email. Please wait a moment." } };
    }
    if (this.isStaleInput(meta)) {
      this.invalidateReview();
      return {
        turn: {
          say: "I caught something from before, so I haven't acted on it. Say it again?",
        },
      };
    }
    if (meta?.listenId !== undefined) {
      this.lastListenId = meta.listenId;
    }
    this.signal = meta?.signal;
    this.pendingDoubt = meta?.doubt;
    this.pendingKnown = meta?.known ?? [];

    const priorTurnSeq = this.turnSeq;
    const currentTurnSeq = ++this.turnSeq;
    const heard = normalize(text);
    const said = this.step === 'confirm' && !/\?\s*$/.test(text) && sendsTo(heard, this.draft.toName) ? 'send' : heard;
    // They'd rather not make the change after all. The draft stays.
    if (this.step === 'change' && /^(?:never ?mind|forget it|skip it|skip that|leave it|leave it out|i don't know|i don't have it|no|nope|nah|no thanks|no thank you|nothing|nothing really|don't)$/.test(said)) {
      const wanted = this.wanting;
      this.unfinished = '';
      this.wanting = null;
      this.step = 'confirm';
      return { turn: this.makeReadbackTurn(wanted ? 'Okay. ' : "Okay, I've left the draft as it was. ") };
    }
    // At "say the new subject", thinking better of it is not the new subject.
    if (this.step === 'subject') {
      const sending = isExplicitSend(said) || isLooseSend(said) || RESEND_ANYWAY.has(said) || isExplicitSend(understand(text).said);
      if (sending || KEEP_SUBJECT.test(said)) {
        this.step = 'confirm';
        return { turn: this.makeReadbackTurn(!sending ? 'Okay, the subject stays. ' : this.duplicateRisk ? '' : "I didn't send it yet. ") };
      }
    }
    if (CANCEL.has(said)) {
      return { turn: this.throwAway() };
    }
    if (NOT_NOW.has(said)) {
      this.takeUpLast();
      if (!this.draft.body && !this.held) {
        this.cancel();
        return { turn: { say: 'Okay.' } };
      }
      const unsent = this.unsent;
      this.park();
      return { turn: { say: `Okay${unsent}. I've kept it.`, keptDraft: true } };
    }
    if (HELP.has(said)) {
      this.invalidateReview();
      return { turn: this.help() };
    }
    // Tidied up here only because the answer is no: "um, send it" isn't a message.
    if ((this.step === 'message' || this.step === 'body') && (isExplicitSend(said) || isExplicitSend(understand(text).said))) {
      return { turn: {
        say: this.held
          ? "I haven't written that up yet. Carry on, or tell me that's all and I'll read it back."
          : this.canGoBack ? "There's nothing to send yet. Say go back for the one you had, or tell me what it should say." : "There's nothing to send yet. Go ahead.",
        listen: 'dictation',
      } };
    }
    // "Subject is swapping shifts" is the subject, not the message.
    const subject = this.step === 'message' && !this.held && !this.draft.reply && text.trim().match(/^(?:the )?subject(?: line)?(?: is| should be|:)? (?:(?:um|uh|er)[, ]+)*(.{2,80})$/i);
    if (subject) {
      this.givenSubject = capitalizeSentence(subject[1]).replace(/[.]$/, '');
      return { turn: { say: `Subject: ${this.givenSubject}. And the message?`, listen: 'dictation' } };
    }
    if (this.step === 'to' && isExplicitSend(said)) return { turn: { say: "Not yet. I still don't know who it's for. What's their name?" } };
    if (this.held && (this.step === 'message' || this.step === 'body') && !VERIFY_ADDRESS.has(said)) {
      if (START_OVER.has(said)) return { turn: this.startOver() };
      // Asking to hear it is not more of the email.
      if (READ_BACK.has(said) || asksForReadback(text)) {
        return { turn: { say: `So far: ${this.held.replace(/[.?!]+$/, '')}. Carry on, or tell me that's all.`, listen: 'dictation' } };
      }
      const whole = USE_HELD.has(said) ? this.held : `${this.held} ${text.trim()}`;
      const wasBody = this.step === 'body';
      const turn = wasBody ? await this.replaceBody(whole, currentTurnSeq) : await this.writeDraft(whole, currentTurnSeq);
      if ((this.step as Step | null) === 'confirm') this.held = '';
      return { turn };
    }
    if (LEAVE.has(said)) {
      this.invalidateReview();
      return { turn: { say: "Bye for now. I've kept your draft.", then: 'end' } };
    }
    if (LEAVE_FOR_NOW.has(said)) {
      this.invalidateReview();
      return { turn: { say: '', then: 'pause' } };
    }

    switch (this.step) {
      case 'to':
        return this.onRecipientAnswer(text, currentTurnSeq);
      case 'pick':
{
        const before = this.candidates;
        const turn = await this.onPick(said, currentTurnSeq);
        // None of them, as far as can be told: maybe not an answer at all.
        return this.step === 'pick' && this.candidates === before ? { turn, unclear: true } : { turn };
      }
      case 'message': {
        if (VERIFY_ADDRESS.has(said) && this.draft.to) {
          return { turn: this.verifyAddressTurn(said, 'What should it say?', 'dictation') };
        }
        // Started over, and thought better of it.
        if (this.canGoBack && (UNDO_CHANGE.test(said) || FIRST_VERSION.test(said))) return { turn: this.goBack(false) };
        const switched = await this.switchPerson(said, currentTurnSeq) ?? await this.someoneElse(said, currentTurnSeq);
        if (switched) return { turn: switched };
        if (this.turnSeq !== currentTurnSeq) {
          return { turn: { say: "Something changed while I was working on that, so I left it." } };
        }
        return { turn: await this.writeDraft(text, currentTurnSeq) };
      }
      case 'confirm':
        return this.onConfirm(text, said, priorTurnSeq, currentTurnSeq);
      case 'change': {
        if (this.wanting && !READ_BACK.has(said) && !START_OVER.has(said)) {
          const answered = this.onWanted(text, said);
          if (answered) return { turn: answered };
          // "That's grand, send it." Not with a gap in it. Asked once more, then
          // the draft is read out in plain words for them to judge.
          if (!couldBe('words', text) && approves(text)) {
            if (!this.wantedAgain) {
              this.wantedAgain = true;
              return { turn: this.askFor('Not yet. ') ?? this.makeReadbackTurn() };
            }
          } else {
            // Something else altogether: another change, or another email.
            this.step = 'confirm';
            return this.onConfirm(text, said, priorTurnSeq, currentTurnSeq);
          }
        }
        return { turn: await this.onChange(text, said, currentTurnSeq) };
      }
      case 'subject':
        this.keepVersion();
        this.said.push(text);
        this.draft.subject = capitalizeSentence(text).replace(/[.]$/, '');
        this.draftVersion += 1;
        this.step = 'confirm';
        return { turn: this.makeReadbackTurn('Okay. ') };
      case 'body':
        return { turn: await this.replaceBody(text, currentTurnSeq) };
      default:
        this.cancel();
        return { turn: { say: "I've lost that one, sorry. Say \"write to\" and a name to start again." } };
    }
  }

  private help(): Turn {
    const turn = this.stepHelp();
    return { ...turn, say: `${turn.say} ${LEAVE_HINT}` };
  }

  private stepHelp(): Turn {
    switch (this.step) {
      case 'to':
        return { say: "Give me a name, spell it, or tell me the email address." };
      case 'pick':
        return { say: `${describePeople(this.candidates)}. A number will do, or a last name.` };
      case 'message':
        return { say: `It's going to ${this.draft.toName}. Say what you want to say, and I'll read it back.`, listen: 'dictation' };
      case 'change':
        return { say: "Tell me what's wrong with it and I'll fix it: the wording, the subject, or who it goes to." };
      default:
        return this.duplicateRisk
          ? { say: 'Say "check sent", "read it back" then "send anyway", "verify address", "edit", or "cancel".' }
          : { say: "Say send, tell me what to change, or say read it." };
    }
  }

  // ─── Recipient ─────────────────────────────────────────────────────────────

  private async onRecipientAnswer(text: string, expectedTurnSeq: number): Promise<ComposeOutcome> {
    const said = normalize(text);
    // "Leave it, don't send anything": out, not somebody called that.
    if (said.split(' ').length > 3 && !this.pendingMessage && !this.held && (givesUp(said) || WALKING_AWAY.test(said))) return { turn: this.throwAway() };
    const meant: { wants?: Interpreted } = {};
    const turn = await this.whoFor(text, expectedTurnSeq, meant);
    return meant.wants ? { turn, unclear: true, wants: meant.wants } : { turn };
  }

  private async whoFor(text: string, expectedTurnSeq: number, meant: { wants?: Interpreted }): Promise<Turn> {
    const startVersion = this.draftVersion;
    const said = normalize(text);
    // People often re-say the whole request ("send an email to Alex about
    // lunch") instead of just the name.
    if (said.split(' ').length > 3 && !spokenToEmail(said)) {
      const local = matchCommand(text);
      if (local?.kind === 'compose' && local.to) {
        if (local.body) this.pendingMessage = local.body;
        return this.findRecipient(local.to, expectedTurnSeq);
      }
      const ai = await this.ai.interpret(text, 'Who should the new email go to?', 'Tyto is asking who a new email should go to.');
      if (this.step !== 'to' || this.moved(startVersion, expectedTurnSeq)) {
        return { say: 'That request is no longer current.' };
      }
      if (ai?.command.kind === 'compose' && ai.command.to) {
        if (ai.command.body) this.pendingMessage = ai.command.body;
        return this.findRecipient(ai.command.to, expectedTurnSeq);
      }
      // They've asked for something else. It is never looked up as a name.
      if (ai && ai.command.kind !== 'compose' && (ai.command.kind !== 'unknown' || (ai.chat && ai.say))
        && !READ_BACK.has(said) && !asksForReadback(text) && !approves(said) && !swapIn(said) && ai.command.kind !== 'resume_draft') {
        meant.wants = ai;
        return { say: "Who's the email for? Or say leave it." };
      }
    }
    if (matchCommand(text)?.kind === 'resume_draft') return { say: 'You were starting an email. Who should it go to?' };
    // Nor is "read it back to me", or putting right a word of the message.
    if (READ_BACK.has(said) || asksForReadback(text)) {
      const words = this.pendingMessage || this.held || this.draft.body;
      return { say: `${words ? `So far you've said: ${words.replace(/[.?!]+$/, '')}. ` : ''}Who should it go to?` };
    }
    const swap = swapIn(said);
    const waiting = swap && this.pendingMessage ? applySwap(this.pendingMessage, swap) : null;
    if (waiting) {
      this.pendingMessage = waiting;
      return { say: `Changed. So far you've said: ${waiting.replace(/[.?!]+$/, '')}. Who should it go to?` };
    }
    if (said.split(' ').length > 3 && /^(?:that's|thats|it's|its|no|not|i said|i meant) .*\bnot\b/.test(said)) return { say: "Let's find who it's for, then we'll fix the words. What's their name?" };
    if (approves(said)) return { say: "I still don't know who it's for. What's their name, or their address?" };
    // "Who does it say it's going to?" is asking, not somebody's name.
    if (said.split(' ').length > 2 && /^(?:(?:and|so|wait|um|but) )*(?:who|who's|what|what's|when|where|how|why|which|is|are|does|did|have|has)\b/.test(said)) {
      return { say: "I don't know who it's for yet. What's their name?" };
    }
    // The lookup failed and they want it done again; "try again" is nobody's name.
    if (this.lookupFailed && ONCE_MORE.test(said)) return this.findRecipient(this.lookupFailed, expectedTurnSeq);
    const name = said.replace(/^(?:to|it'?s|it is|send it to|email|it goes to)\s+/, '');
    const spelled = spelledName(text);
    if (!spelled && name.split(' ').length > 6 && !spokenToEmail(name)) return { say: "Who's the email for? Just their name, or say leave it." };
    return this.findRecipient(spelled ?? name, expectedTurnSeq);
  }

  private async findRecipient(raw: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    const startVersion = this.draftVersion;
    this.greetAs = firstWord(raw);
    const asEmail = looksLikeEmail(raw) ? raw.trim().toLowerCase() : spokenToEmail(raw);
    if (asEmail) return this.setRecipient({ name: '', email: asEmail, score: 0 }, raw, expectedTurnSeq);
    this.lookupFailed = '';
    const whole = joinSpelledLetters(raw);
    const { name, hint } = splitPerson(whole.replace(/^our (?=\S)/i, ''));
    this.askedFor = name;
    const cached = await this.contacts.cached(whole);
    if (this.moved(startVersion, expectedTurnSeq)) {
      return { say: 'That recipient lookup is no longer current.' };
    }
    if (cached) return this.setRecipient(cached, whole, expectedTurnSeq);
    let matches: Contact[] = [];
    let described: Contact[] = [];
    try {
      matches = await this.contacts.find(name);
      if (hint) described = await this.describedAs(matches, hint);
    } catch {
      if (this.moved(startVersion, expectedTurnSeq)) {
        return { say: 'That recipient lookup is no longer current.' };
      }
      this.step = 'to';
      this.lookupFailed = raw;
      return { say: "I couldn't look them up just now. What's their email address?" };
    }
    if (this.moved(startVersion, expectedTurnSeq)) {
      return { say: 'That recipient lookup is no longer current.' };
    }
    if (!matches.length) {
      this.step = 'to';
      return { say: `I can't find ${name} in your email. Could you spell it, or give me the address?` };
    }
    this.found = matches;
    const winner = hint ? (described.length === 1 ? described[0] : null) : clearWinner(matches);
    if (winner) return this.setRecipient(winner, whole, expectedTurnSeq);
    return this.askWhich(described.length ? described : matches);
  }

  private askWhich(people: Contact[]): Turn {
    this.candidates = people.slice(0, 4);
    this.step = 'pick';
    const n = this.candidates.length;
    return { say: n === 1
      ? `I only found ${describePeople(this.candidates).slice(3)}. Them?`
      : `I found ${n} people called ${this.askedFor}. ${describePeople(this.candidates)}. Which one?` };
  }

  // The first look covers recent mail with that name; someone written to less
  // often may need a search for the description as well.
  private async describedAs(people: Contact[], hint: string): Promise<Contact[]> {
    const here = narrow(people, hint, this.askedFor);
    if (here.length || !searchableHint(hint)) return here;
    return narrow(await this.contacts.find(this.askedFor, hint), hint, this.askedFor);
  }

  // "No, the other Emmanuel", once a name has been read out. Null when they
  // said something else. The message written so far is kept.
  private async switchPerson(said: string, expectedTurnSeq = this.turnSeq): Promise<Turn | null> {
    if (this.draft.reply || !this.askedFor) return null;
    const maybe = /^(?:no|nope|sorry|wait|actually|not|wrong|i mean|i meant|the|that's|it's|a|an|other|another|different)\b/.test(said);
    if (!maybe || said.split(' ').length > 9) return null;
    const startVersion = this.draftVersion;
    // Someone remembered from last time was never looked up.
    if (!this.found.length) this.found = await this.contacts.find(this.askedFor).catch(() => []);
    if (this.moved(startVersion, expectedTurnSeq)) return null;
    const others = this.found.filter((c) => c.email !== this.draft.to);
    const hint = wrongPerson(said, this.askedFor, () => others);
    if (hint === null) return null;
    const described = hint ? await this.describedAs(others, hint).catch(() => []) : [];
    if (this.moved(startVersion, expectedTurnSeq)) return null;
    const people = described.length ? described : others;
    if (people.length === 1) return this.setRecipient(people[0], this.askedFor, expectedTurnSeq);
    if (people.length) return this.askWhich(people);
    this.step = 'to';
    return { say: `I don't know another ${this.askedFor}. What's their full name, or their address?` };
  }

  // "Oh sorry, I meant Priya" before a word of the email: a different person,
  // not the message. Only when the name is someone they really email; "I
  // meant to call you" is left as dictation.
  private async someoneElse(said: string, expectedTurnSeq: number): Promise<Turn | null> {
    if (this.draft.reply) return null;
    const m = said.match(/^(?:(?:oh|oops|no|sorry|wait|actually|hang on)\s+)*(?:i meant|i mean|no to|it'?s (?:for|to)|make it to|send it to)\s+([a-z][a-z.' -]{1,30})$/);
    const name = m?.[1].trim();
    if (!name || name.split(' ').length > 3 || /^(?:to|say|ask|tell|call|write)\b/.test(name)) return null;
    const startVersion = this.draftVersion;
    const people = await this.contacts.find(name).catch(() => [] as Contact[]);
    if (this.moved(startVersion, expectedTurnSeq) || !people.length) return null;
    this.askedFor = name;
    this.greetAs = firstWord(name);
    this.found = people;
    return people.length === 1 ? this.setRecipient(people[0], name, expectedTurnSeq) : this.askWhich(people);
  }

  private async onPick(said: string, expectedTurnSeq: number): Promise<Turn> {
    const startVersion = this.draftVersion;
    const everyone = this.candidates;
    if (everyone.length === 1 && /^(?:yes|yeah|yep|sure|ok|okay|that one|right|correct)$/.test(said)) {
      return this.setRecipient(everyone[0], this.askedFor, expectedTurnSeq);
    }
    const picked = said.split(' ').length > 10 ? [] : await this.describedAs(everyone, said).catch(() => []);
    if (this.step !== 'pick' || this.moved(startVersion, expectedTurnSeq)) {
      return { say: 'That selection is no longer current.' };
    }
    if (picked.length === 1) return this.setRecipient(picked[0], this.askedFor, expectedTurnSeq);
    if (picked.length && picked.length < everyone.length) return this.askWhich(picked);
    if (everyone.length === 1) return this.findRecipient(said, expectedTurnSeq);
    return { say: `Sorry, which one? ${describePeople(everyone)}.` };
  }

  private async setRecipient(contact: Contact, spoken: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    if (spoken && !looksLikeEmail(spoken)) this.contacts.remember(spoken, contact).catch(() => {});
    const previous = this.draft.to;
    this.noteRisk();
    this.draft.to = contact.email;
    this.draft.toName = callThem(contact, this.found);
    this.draftVersion += 1;
    if (contact.email !== previous) {
      delete this.draft.cc;
      this.questionHeard = false;
      this.duplicateRisk = false;
      this.lastSendAttempt = null;
      this.sameAgain();
    }
    this.invalidateReview();
    this.candidates = [];
    if (this.pendingMessage) {
      const message = this.pendingMessage;
      this.pendingMessage = '';
      return this.writeDraft(message, this.turnSeq);
    }
    if (this.draft.body) {
      this.regreet(this.greetAs);
      this.step = 'confirm';
      return this.makeReadbackTurn();
    }
    void expectedTurnSeq;
    this.step = 'message';
    return {
      say: this.givenSubject
        ? `To ${this.draft.toName}. Subject: ${this.givenSubject}. What should the email say?`
        : `To ${this.draft.toName}. Go ahead.`,
      listen: 'dictation',
    };
  }

  // ─── Drafting ──────────────────────────────────────────────────────────────

  // Only the user's own words go to the AI — not the recipient, not the email
  // being answered. Never silently truncate long dictation.
  private async polish(dictation: string): Promise<{ draft: Draft; notice: string }> {
    const clean = dictation.trim();
    const exact = exactWords(clean);
    if (exact) return { draft: { subject: fallbackSubject(exact), body: capitalizeSentence(exact) }, notice: '' };
    const mended = mendDictation(clean);
    const fallback: Draft = { subject: fallbackSubject(mended), body: capitalizeSentence(mended) };
    if (clean.length > AI_LIMITS.dictation) {
      return { draft: fallback, notice: 'That was too long for AI polishing, so I kept all of your exact words. ' };
    }
    const drafted = this.unmaskDraft(await this.ai.draftEmail({ dictation: this.mask(clean), isReply: !!this.draft.reply, ...(this.greetAs ? { greet: true } : {}), style: this.styleNotes(), ...this.hints() }));
    if (
      !drafted
      || !drafted.body.trim()
      || (clean.length >= 20 && drafted.body.trim().length < 10 && drafted.body.trim().length < clean.length * 0.35)
      || (madeUpGap(`${drafted.subject} ${drafted.body}`) && !madeUpGap(clean))
    ) return { draft: fallback, notice: '' };
    if (looksTruncated(clean, drafted.body)) {
      return { draft: fallback, notice: 'AI cut part of your message, so I kept all of your exact words instead. ' };
    }
    return { draft: drafted, notice: '' };
  }

  private async writeDraft(dictation: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    if (!dictation.trim()) {
      this.step = 'message';
      return { say: 'What should the email say?', listen: 'dictation' };
    }
    // Hold raw dictation while AI polishes so pressing Home mid-request
    // preserves every dictated word locally.
    // Said in one breath ("reply saying…"), there was no open draft yet to hold
    // it in, and a pause, a call or Home lost every word.
    if (this.step !== 'confirm') this.step = 'message';
    this.held = dictation.trim();
    this.onHeld?.();
    const startVersion = this.draftVersion;
    const { draft: drafted, notice } = await this.polish(dictation);
    if (this.moved(startVersion, expectedTurnSeq)) {
      return { say: 'That draft is no longer current.' };
    }
    this.held = '';
    this.originalDictation = dictation.trim();
    this.said = [dictation];
    this.draft.body = this.putIn(drafted.body);
    this.draft.subject = this.draft.reply ? replySubject(this.draft.reply.originalSubject) : this.givenSubject || this.putIn(drafted.subject);
    this.draftVersion += 1;
    this.step = 'confirm';
    this.spellAsked = false;
    if (lostNegation(dictation, drafted.body)) this.lostNot = this.draftVersion;
    this.considerNudge();
    const ask = this.askFor(notice);
    if (ask) return ask;
    return this.checkSpelling(this.pendingDoubt, this.pendingKnown) ?? this.makeReadbackTurn(notice);
  }

  // ─── Spelling ──────────────────────────────────────────────────────────────

  private pendingDoubt: Doubt | undefined;
  private pendingKnown: string[] = [];

  // A name the recognizer wasn't sure of: fixed quietly when it matches someone
  // they know or a spelling they gave before, otherwise asked about, at most
  // once per draft. Null means read the draft back as usual.
  private checkSpelling(doubt: Doubt | undefined, known: string[]): Turn | null {
    if (!doubt || this.spellAsked || this.step !== 'confirm') return null;
    const inDraft = (w: string) => new RegExp(`(^|[^A-Za-z'])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z'])`, 'i').test(`${this.draft.subject} ${this.draft.body}`);
    const heard = doubt.options.find(inDraft);
    if (!heard) return null;
    const settled = settleDoubt({ heard, options: doubt.options }, [this.draft.toName, ...known], this.spellings);
    if (!settled) return null;
    if ('use' in settled) {
      this.swapName(heard, settled.use);
      return null;
    }
    // With nothing else to go on, stop checking once it keeps being right.
    if (settled.ask.options.length < 2 && this.heardRight >= 2) return null;
    this.spellAsked = true;
    this.spellAsk = settled.ask;
    this.invalidateReview();
    return { say: `Before I read it back: ${heard}. Is that spelled ${spellOut(heard)}?`, listen: 'command' };
  }

  private swapName(from: string, to: string): void {
    this.draft.body = replaceWord(this.draft.body, from, to);
    if (!this.draft.reply) this.draft.subject = replaceWord(this.draft.subject, from, to);
    if (this.lostNot === this.draftVersion) this.lostNot += 1; // a spelling isn't a rewording
    this.draftVersion += 1;
  }

  private onSpellAnswer(text: string, said: string): Turn | null {
    const ask = this.spellAsk!;
    this.spellAsk = null;
    const heard = ask.heard;
    if (/^(?:yes|yeah|yep|yup|correct|right|that's right|that is right|it is|that's it|exactly|perfect|good|fine|sure|ok|okay)(?: it is| that's right| thanks| thank you)?$/.test(said)) {
      this.spellings.set(heard, heard);
      this.heardRight += 1;
      return this.makeReadbackTurn('Good. ');
    }
    const fix = spelledCorrection(text);
    const letters = fix?.word ?? lettersFrom(text);
    const chosen = letters ? null : ask.options.find((o) => o.toLowerCase() === said.replace(/^(?:no,? )?(?:it'?s |its |it is )?/, ''));
    const word = letters ? asName(letters, heard) : chosen;
    if (word) {
      this.heardRight = 0;
      this.spellings.set(heard, word);
      if (word !== heard) this.swapName(heard, word);
      return this.makeReadbackTurn(word === heard ? 'Good. ' : `Got it, ${word}. `);
    }
    if (/^(?:no|nope|not quite|wrong|no it's not|no it isn't|that's wrong)$/.test(said)) {
      this.spellAsk = ask;
      return { say: 'How is it spelled? Letter by letter is fine.', listen: 'command' };
    }
    return null;
  }

  private async replaceBody(text: string, expectedTurnSeq: number): Promise<Turn> {
    this.held = text.trim();
    this.onHeld?.();
    const startVersion = this.draftVersion;
    const { draft: polished, notice } = await this.polish(text);
    if (this.step !== 'body' || this.moved(startVersion, expectedTurnSeq)) {
      return { say: "Something changed while I was working on that, so I left it." };
    }
    this.held = '';
    this.keepVersion();
    this.said = [text];
    this.originalDictation = text.trim();
    this.draft.body = this.putIn(polished.body);
    this.draftVersion += 1;
    this.step = 'confirm';
    this.spellAsked = false;
    const ask = this.askFor(notice);
    if (ask) return ask;
    return this.checkSpelling(this.pendingDoubt, this.pendingKnown) ?? this.makeReadbackTurn(notice || 'Okay. ');
  }

  // Always names the recipient and gives the whole message: this is what they
  // are agreeing to when they say "send".
  readback(): string {
    const body = this.trailsOff ? `${toSpeakable(this.draft.body).replace(/[.,…\s]+$/, '')}…` : toSpeakable(this.draft.body);
    const unheard = unsaidNote(`${this.draft.reply ? '' : this.draft.subject}\n${this.draft.body}`, [...this.said, ...this.filled.map((f) => f.value)].join(' '));
    const nobody = this.draft.reply && /^(?:no-?_?reply|do-?_?not-?_?reply)\b/i.test(this.draft.to) ? "That address doesn't usually take replies." : '';
    this.warnings = [unheard, nobody].filter((n) => n && !this.warned.has(n));
    const note = this.warnings.join(' ');
    const lost = this.lostNot === this.draftVersion ? `${takenOutNot} ` : '';
    const check = `${this.tookFrom ? `${this.tookFrom} ` : ''}${lost}${this.said.length && note ? `${note} ` : ''}`;
    const warning = this.duplicateRisk ? DUPLICATE_WARNING : '';
    // Asked once for each draft. After that the tone says "go ahead".
    const prompt = this.duplicateRisk ? DUPLICATE_CONFIRM_PROMPT : this.trailsOff ? 'What comes next?' : this.questionHeard ? '' : CONFIRM_PROMPT;
    // A reply keeps the original's subject, so there is nothing there to check.
    const nudge = this.nudge ? `${this.nudge} ` : '';
    if (this.draft.reply) return `${warning}Your reply to ${this.draft.toName}${copied(this.draft)}. ${this.replyNote}${body} ${check}${nudge}${prompt}`.trim();
    return `${warning}To ${this.draft.toName}. Subject: ${this.draft.subject}. ${body} ${check}${prompt}`.trim();
  }

  // "Thank you for the": they lost the thread, or the microphone did.
  get trailsOff(): boolean {
    return this.step === 'confirm' && TRAILS_OFF.test(this.draft.body.trim());
  }

  // "The eighteenth", after "I'm planning to be back on the".
  carryOn(text: string): Turn {
    this.keepVersion();
    this.said.push(text);
    const more = text.trim().replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
    const before = this.draft.body.trim().replace(/[.,…\s]+$/, '');
    const twice = /\b(the|a|an|my|your)$/i.test(before) && /^(?:the|a|an|my|your) /.test(more);
    this.draft = { ...this.draft, body: `${twice ? before.replace(/\s+\S+$/, '') : before} ${more}${/[.?!]$/.test(more) ? '' : '.'}` };
    this.draftVersion += 1;
    this.invalidateReview();
    return this.makeReadbackTurn('Okay. ');
  }

  get parkedRisk(): boolean {
    return this.parked.some((w) => w.duplicateRisk);
  }

  // Dropped a draft on purpose, and can still have it back.
  get thrownName(): string | null {
    return this.thrown && !this.thrown.duplicateRisk && !this.step ? this.thrown.draft.toName || 'someone' : null;
  }

  // "Bin it", just after hearing that the draft was kept.
  throwParked(): Turn | null {
    const last = this.parked[this.parked.length - 1];
    if (this.step || !last || last.duplicateRisk) return null;
    this.parked.pop();
    this.thrown = { ...last, step: 'confirm', unfinished: '' };
    this.cameBack = false;
    return { say: `Okay, your draft to ${last.draft.toName} is gone. Undo if you want it back.` };
  }

  private keepVersion(): void {
    if (this.draft.body) this.versions.push(this.version());
    this.undone = [];
  }

  private version(): Version {
    return { subject: this.draft.subject, body: this.draft.body, said: [...this.said], original: this.originalDictation };
  }

  private goBack(toFirst: boolean): Turn {
    const version = toFirst ? this.versions[0] : this.versions[this.versions.length - 1];
    if (!version) return { say: "I haven't changed anything yet. This is how it first was." };
    this.versions = toFirst ? [] : this.versions.slice(0, -1);
    if (this.draft.body) this.undone.push(this.version());
    this.show(version);
    return this.makeReadbackTurn(`Back to the ${toFirst ? 'first' : 'earlier'} version. `);
  }

  private redo(): Turn {
    const version = this.undone.pop()!;
    if (this.draft.body) this.versions.push(this.version());
    this.show(version);
    return this.makeReadbackTurn('Put back. ');
  }

  // A change they took back stays out of later edits, along with their words for it.
  private show(version: Version): void {
    this.warned.clear(); // other wording, so say again anything it needs checking for
    this.said = [...version.said];
    if (version.original) this.originalDictation = version.original;
    this.draft.body = version.body;
    if (!this.draft.reply) this.draft.subject = version.subject;
    this.draftVersion += 1;
    this.step = 'confirm';
  }

  // An email found in Sent after this draft had moved on from it.
  private went: { attempt: SendIdentifiers; as: string } | null = null;

  // The same words to the same person as a draft set aside that may already
  // have gone: this is that one, warning and all.
  private takeOverRisk(): void {
    if (this.duplicateRisk || !this.draft.to || !this.draft.body) return;
    // Back to the very wording that turned up in Sent.
    if (this.went?.as === wordingOf(this.draft)) {
      this.duplicateRisk = true;
      this.lastSendAttempt = this.went.attempt;
      return;
    }
    const at = this.parked.findIndex((w) => w.duplicateRisk && w.draft.to.toLowerCase() === this.draft.to.toLowerCase() && normalize(w.draft.body) === normalize(this.draft.body));
    if (at < 0) return;
    const [work] = this.parked.splice(at, 1);
    this.duplicateRisk = true;
    this.lastSendAttempt = work.lastSendAttempt;
    this.attemptOf = work.attemptOf;
  }

  private makeReadbackTurn(prefix = ''): Turn {
    this.takeOverRisk();
    this.completedReadback = null;
    this.turnSeq += 1;
    const token = ++this.readbackTokenSeq;
    const version = this.draftVersion;
    const snapshot = draftSnapshot(this.draft);
    const issuedTurnSeq = this.turnSeq;
    this.pendingReadback = { token, draftVersion: version, snapshot };
    this.lastReadbackOutcome = 'pending';
    const say = `${prefix}${this.readback()}`;
    const { warnings } = this;
    this.tookFrom = '';
    // Everything up to who it goes to (and where, if replies go elsewhere).
    const who = this.replyNote || `${this.draft.toName}${copied(this.draft)}`;
    const mustHear = countWords(say.slice(0, say.indexOf(who, prefix.length) + who.length));
    return {
      say,
      allowVoiceBargeIn: false,
      onSpoken: (outcome: SpeakOutcome, words?: number) => {
        if (outcome === 'done') warnings.forEach((w) => this.warned.add(w));
        const heardWho = outcome === 'done' || words === undefined || words >= mustHear;
        this.recordReadbackOutcome(token, version, snapshot, issuedTurnSeq, outcome, heardWho);
      },
    };
  }

  private recordReadbackOutcome(
    token: number,
    version: number,
    snapshot: string,
    issuedTurnSeq: number,
    outcome: SpeakOutcome,
    heardWho: boolean,
  ): void {
    if (!this.pendingReadback || this.pendingReadback.token !== token) return;
    if (this.step !== 'confirm' || this.draftVersion !== version || draftSnapshot(this.draft) !== snapshot) return;
    if (this.turnSeq !== issuedTurnSeq) return;
    this.pendingReadback = null;
    this.lastReadbackOutcome = outcome;
    if (outcome === 'done') this.questionHeard = true;
    // Once the draft has been read out, "send" works, even if they cut the
    // reading short. A reading that never played, or stopped before saying who
    // it goes to, doesn't count.
    if (outcome !== 'failed' && heardWho) {
      this.completedReadback = {
        token,
        draftVersion: version,
        snapshot,
        validTurnSeq: issuedTurnSeq,
        completedAt: this.nowFn(),
        whole: outcome === 'done',
      };
    } else {
      this.completedReadback = null;
    }
  }

  private canSendCurrentDraft(
    review: Review | null,
    priorTurnSeq: number,
  ): boolean {
    if (!review) return false;
    if (this.step !== 'confirm') return false;
    if (review.validTurnSeq !== priorTurnSeq) return false;
    if (review.draftVersion !== this.draftVersion) return false;
    if (review.snapshot !== draftSnapshot(this.draft)) return false;
    if (!this.draft.to.trim() || !this.draft.body.trim()) return false;
    if (this.wanting || hasBlank(`${this.draft.subject} ${this.draft.body}`)) return false;
    if (!this.draft.reply && !this.draft.subject.trim()) return false;
    return true;
  }

  private blockedSendMessage(lastOutcome: SpeakOutcome | 'pending' | null): string {
    if (this.duplicateRisk) {
      return 'That may have already sent, so sending again could send a duplicate. Say "check sent", or "read it back" then "send anyway".';
    }
    if (lastOutcome === 'stopped' || lastOutcome === 'cancelled' || lastOutcome === 'interrupted') {
      return "I didn't finish reading it, so it hasn't gone. Here it is. ";
    }
    if (lastOutcome === 'timeout' || lastOutcome === 'uncertain') {
      return "I couldn't confirm you heard it all, so it hasn't gone. Here it is. ";
    }
    if (lastOutcome === 'failed') {
      return "I couldn't finish reading it out, so it hasn't gone. Here it is. ";
    }
    if (lastOutcome === 'pending') {
      return "I haven't finished reading it yet, so it hasn't gone. Here it is. ";
    }
    return 'Let me read it back first. ';
  }

  private async onConfirm(text: string, said: string, priorTurnSeq: number, currentTurnSeq: number): Promise<ComposeOutcome> {
    const retry = this.retry;
    this.retry = null;
    if (retry && typeof retry === 'object' && ONCE_MORE.test(said)) return this.onConfirm(retry.remark, normalize(retry.remark), priorTurnSeq, currentTurnSeq);
    const review = this.completedReadback;
    const lastOutcome = this.lastReadbackOutcome;
    // Consume/invalidate any prior review immediately so a stale turn can never authorize a later send.
    this.completedReadback = null;
    this.pendingReadback = null;
    this.lastReadbackOutcome = null;

    if (this.spellAsk) {
      const answered = this.onSpellAnswer(text, said);
      if (answered) return { turn: answered };
      // Something else entirely: keep the name as heard and carry on with it.
    }
    // An offer or a mention lasts one turn: answered now, or let go.
    const offer = this.offered;
    const mentioned = this.nudge;
    this.offered = null;
    this.nudge = '';
    if (!isExplicitSend(said) && ACCEPT.test(said)) {
      if (offer && offer.version === this.draftVersion) return { turn: this.applyRevision(offer.draft, 'Make the change you suggested.') };
      if (mentioned) {
        // Their answer is theirs to give; the question itself stays on the phone.
        this.unfinished = 'Add a sentence that says';
        this.step = 'change';
        return { turn: { say: 'What would you like to say about it?', listen: 'dictation' } };
      }
    }
    const spelled = spelledCorrection(text);
    if (spelled) {
      const already = !spelled.target && `${this.draft.subject} ${this.draft.body}`.match(new RegExp(`(?<![\\p{L}'])${spelled.word}(?![\\p{L}])`, 'iu'))?.[0];
      if (already) return { turn: this.keepReview(review, currentTurnSeq, { say: `Yes, that's how I have it: ${spellOut(already)}.` }) };
      const target = closestWord(`${this.draft.subject} ${this.draft.body}`, spelled.word, spelled.target);
      if (target) {
        const word = asName(spelled.word, target);
        this.keepVersion();
        this.spellings.set(target, word);
        this.swapName(target, word);
        return { turn: this.makeReadbackTurn(`Changed ${target} to ${word}, ${spellOut(word)}. `) };
      }
      return { turn: { say: `I couldn't find a word like ${spelled.word} in the draft. Which word did you mean?` } };
    }
    const spellWord = said.match(/^(?:how (?:do|did) you spell|how is|how's|spell)(?: the name| the word)? ([a-z'-]+)(?: spelled| spelt)?$/);
    if (spellWord && !['it', 'that', 'the', 'subject', 'address', 'email', 'recipient'].includes(spellWord[1])) {
      const found = closestWord(`${this.draft.subject} ${this.draft.body}`, spellWord[1], spellWord[1]);
      if (found) return { turn: { say: `${found}: ${spellOut(found)}. If that's wrong, spell it for me.` } };
    }

    const exact = exactWords(text);
    if (exact) return { turn: this.useExactly(exact, text) };
    // "Send it?" is asking, not telling. What they heard stays ready.
    if ((isExplicitSend(said) || isLooseSend(said) || RESEND_ANYWAY.has(said)) && /\?\s*$/.test(text)) {
      return { turn: this.keepReview(review, currentTurnSeq, { say: "That sounded like a question, so I haven't sent it. Say send if you want it to go." }) };
    }
    if (REDO.test(said) && this.undone.length) return { turn: this.redo() };

    // After an unconfirmed send, asking to send again means looking first.
    const sendsAgain = this.duplicateRisk && (ONCE_MORE.test(said) || /^(?:(?:ok|okay|yes|please|just|now) )*(?:re-?send|send)(?: (?:it|that|this))?(?: (?:again|now|please))*$/.test(said));
    // Sent to Owen, perhaps, and since pointed at Priya: "did it go?" means that one.
    if (!this.duplicateRisk && !this.risked && DID_IT_GO.test(said)) return { turn: this.keepReview(review, currentTurnSeq, { say: "No, it hasn't been sent." }) };
    if (retry === 'send' && ONCE_MORE.test(said)) return { turn: this.makeReadbackTurn() };
    if (CHECK_SENT.has(said) || DID_IT_GO.test(said) || sendsAgain) {
      return {
        checkSent: {
          draft: { ...this.draft, reply: this.draft.reply ? { ...this.draft.reply } : null },
          identifiers: this.sentAsIs,
        },
      };
    }
    if (VERIFY_ADDRESS.has(said)) {
      // Hearing who it goes to changes nothing, so what they heard stays ready.
      return { turn: this.keepReview(review, currentTurnSeq, this.verifyAddressTurn(said, '')) };
    }
    if (SPELL_SUBJECT.has(said)) {
      return { turn: this.keepReview(review, currentTurnSeq, { say: `Subject spelled: ${spellLiteral(this.draft.subject)}.` }) };
    }
    if (USE_ORIGINAL.has(said) && this.originalDictation) {
      this.keepVersion();
      this.draft.body = capitalizeSentence(this.originalDictation);
      this.wanting = null;
      this.wantedToo = [];
      this.draftVersion += 1;
      return { turn: this.makeReadbackTurn('Restored your original words. ') };
    }
    if (RESEND_ANYWAY.has(said)) {
      if (!this.duplicateRisk) {
        return {
          turn: {
            say: 'Not sent yet. Just say send.',
          },
        };
      }
      if (this.canSendCurrentDraft(review, priorTurnSeq)) return this.beginSend(true);
      return { turn: { say: this.blockedSendMessage(lastOutcome) } };
    }
    const loose = isLooseSend(said);
    if (isExplicitSend(said) || loose) {
      if (this.duplicateRisk) {
        return { turn: { say: this.blockedSendMessage(lastOutcome) } };
      }
      if ((!loose || review?.whole) && this.canSendCurrentDraft(review, priorTurnSeq)) return this.beginSend(false);
      // Not heard to the end yet, so this "send" can't count. Read it out now
      // and the next one will.
      return { turn: this.makeReadbackTurn(this.blockedSendMessage(lastOutcome)) };
    }
    if (READ_BACK.has(said) || asksForReadback(text)) return { turn: this.makeReadbackTurn() };
    if (START_OVER.has(said)) return { turn: this.startOver() };
    if (FIRST_VERSION.test(said)) return { turn: this.goBack(true) };
    // "Wait, who am I replying to again?" Answered here, at once, and the
    // draft they've already heard stays ready to send.
    if (WHO_TO.test(said) || asksWhoTo(said)) return { turn: this.keepReview(review, currentTurnSeq, { say: `${this.recipientWords()}.` }) };
    if (WHAT_SUBJECT.test(said)) return { turn: this.keepReview(review, currentTurnSeq, { say: `The subject is ${this.draft.subject}.` }) };
    const subjectEdit = this.handleDirectSubjectOrBody(text, said, currentTurnSeq);
    if (subjectEdit) return { turn: await subjectEdit };
    if (CHANGE_RECIPIENT.has(said)) {
      if (this.draft.reply) {
        return {
          turn: {
            say: `This is a reply, so it goes to ${this.draft.toName}. Who did you want? I can send them these words instead.`,
          },
        };
      }
      this.step = 'to';
      this.draftVersion += 1;
      this.invalidateReview();
      return { turn: { say: 'Who should it go to instead?' } };
    }
    const switched = await this.switchPerson(said, currentTurnSeq);
    if (this.turnSeq !== currentTurnSeq && !switched) {
      return { turn: { say: "Something changed while I was looking, so I didn't send it." } };
    }
    if (switched) return { turn: switched };
    if (UNDO_CHANGE.test(said) || takesItBack(said)) return { turn: this.goBack(false) };
    if (CHANGE.has(said)) {
      this.step = 'change';
      return { turn: { say: 'What should I change?' } };
    }
    if (NON_AUTHORIZING_AFFIRMATIVES.has(said) || isApproval(said)) {
      return { turn: this.sayTheWord() };
    }
    if (almostSend(said)) return { turn: this.sayTheWord() };
    // "It says eight, and I didn't hear you say that." "The number eight."
    const figure = this.figureIn(said);
    if (figure) return { turn: this.keepReview(review, currentTurnSeq, { say: `Yes, it says ${figure}.` }) };
    // "Hang on, don't, what time did I put?" has a question in it.
    if (BLOCKED_SEND_PHRASE.test(said) && (said.split(' ').length <= 6 || !this.ai.canReview?.())) {
      if (/\b(?:don't|dont|do not|never|not)\b/.test(said)) return { turn: { say: "Okay, I won't." } };
      return { turn: { say: this.duplicateRisk ? this.blockedSendMessage(lastOutcome) : "I can only send it as it is, right now, so it hasn't gone." } };
    }
    if (WHY_NOT.test(said) && !this.duplicateRisk) {
      return { turn: this.keepReview(review, currentTurnSeq, { say: this.wouldNotGo ? "I couldn't get it out last time. Say send and I'll try again." : "It hasn't gone because it's waiting for you. Just say send." }) };
    }
    const wondered = saysIt(said);
    if (wondered) {
      const has = `${this.draft.body}`.split(/(?<=[.!?])\s+|\n+/).find((s) => wondered.split(' ').every((w) => countOf(s, w) > 0));
      return { turn: this.keepReview(review, currentTurnSeq, { say: has ? `Yes. “${toSpeakable(has)}”` : `No, ${wondered} isn't in your ${this.draft.reply ? 'reply' : 'email'}.` }) };
    }
    const swapped = this.swapWords(said, text);
    if (swapped) return { turn: swapped };
    const edit = said.replace(ASKING, '');
    // Plainly an edit. Only worth deciding here for a server that would otherwise
    // need one call to understand it and another to do it.
    if (EDIT.test(edit) && !this.ai.canReview?.()) return { turn: await this.revise(asSpoken(text, edit), currentTurnSeq) };
    // One call that both understands the remark and, for a change, makes it.
    const reviewed = await this.reviewRemark(text, review, currentTurnSeq);
    if (reviewed) return reviewed;
    // A reply's subject is the original email's; don't send it.
    const startVersion = this.draftVersion;
    const decision = await this.ai.decideOnDraft(this.mask(text), this.forAi(this.draft.reply ? '' : this.draft.subject), this.forAi(this.draft.body));
    if (this.step !== 'confirm' || this.moved(startVersion, currentTurnSeq)) {
      return { turn: { say: "Something changed while I was working, so I didn't send it." } };
    }
    switch (decision?.kind) {
      case 'send':
        // AI must never authorize a send. Their words didn't say anything we
        // can act on, so it counts as not understood.
        return {
          turn: {
            say: this.duplicateRisk
              ? 'It may already have gone, so I\'m holding it. Say "check sent" and I\'ll look.'
              : 'Not sent yet. Just say send.',
          },
          unclear: true,
        };
      case 'cancel':
        // Nor can it throw their words away on a guess.
        if (givesUp(said)) return { turn: this.throwAway() };
        if (WALKING_AWAY.test(said) || /\b(?:don't|do not) send\b/.test(said)) return { turn: this.keepForLater() };
        return { turn: { say: "I've kept your draft. What isn't right about it?" } };
      case 'read_back':
        return { turn: this.makeReadbackTurn() };
      case 'start_over':
        if (START_OVER.has(said) || /\b(?:start over|start again|from scratch|rewrite|redo|say it again)\b/.test(said)) {
          return { turn: this.startOver() };
        }
        return { turn: { say: "I've kept your draft. What would you like to change?" } };
      case 'revise':
        return { turn: await this.revise(decision.instruction, currentTurnSeq) };
      default:
        return { turn: this.notFollowing(), unclear: true };
    }
  }

  // The person's name never goes to the server: it travels as [name] and is
  // put back here. Names that are also everyday words ("will", "may") are
  // only hidden when capitalized, so "I will be there" stays as it is.
  private mask(text: string): string {
    const name = this.greetAs;
    if (!name || !text) return text;
    const flags = WORD_NAMES.has(name.toLowerCase()) ? 'g' : 'gi';
    return text.replace(new RegExp(`(?<![A-Za-z'])${name}(?![A-Za-z])`, flags), '[name]');
  }

  private unmask(raw: string): string {
    // A blank it already filled reads as itself; drafts are filled separately.
    const text = this.filled.reduce((t, f) => t.split(f.blank).join(f.value), raw);
    if (!text.includes('[name]')) return text;
    if (this.greetAs) return text.replace(/\[name\]/g, this.greetAs);
    // No name to put back: drop a placeholder greeting rather than invent one.
    return text.replace(/\b(?:hi|hey|hello|dear) \[name\],?\s*/gi, '').replace(/\s*\[name\]/g, '').trim();
  }

  // The draft on its way to the AI: their name and anything from an email out.
  private forAi(text: string): string {
    const out = this.mask(blankOut(text, this.filled, this.said.join(' ')));
    const gaps = this.wanting ? [this.wanting, ...this.wantedToo] : [];
    return gaps.reduce((t, g) => t.replace(soft(g.kind, this.toSomeoneElse), () => g.blank), out);
  }

  // Shape only, never content. Absent when there is no email to take from.
  private hints(): { hints?: string } {
    if (!this.source && !this.filled.length) return {};
    return { hints: (this.source && hintsFor(this.source, this.nowFn())) || 'Nothing is known about it.' };
  }

  private filledIn<T extends Draft | null>(d: T): T {
    return d && { ...d, subject: this.putIn(d.subject), body: this.putIn(d.body) };
  }

  // Fills the AI's blanks from the email, here on the phone.
  private putIn(text: string): string {
    if (!hasBlank(text)) return text;
    // One it has filled before stays what it was.
    let known = text;
    // What they told Tyto to put counts as their own words, not the email's.
    for (const { blank, value } of this.filled) known = known.split(blank).join(value);
    const { text: done, filled, open, rest } = fill(known, this.source, this.nowFn(), this.toSomeoneElse, this.settled);
    if (filled.length) {
      this.filled.push(...filled);
      for (const f of filled) this.settle(f.blank, f.value);
      const values = filled.map((f) => (f.value.startsWith('“') ? 'the quote' : f.value));
      this.tookFrom = `I took ${values.length > 1 ? `${values.slice(0, -1).join(', ')} and ${values[values.length - 1]}` : values[0]} from ${spokenName(this.source?.from ?? null)}'s email.`;
    }
    if (open) {
      if (this.wanting?.blank !== open.blank) this.wantedAgain = false;
      this.wanting = open;
      this.wantedToo = rest;
    }
    return done;
  }

  // One detail the phone couldn't settle. The draft is kept with ordinary words
  // in its place, so whatever they say next it is still a proper email.
  private askFor(prefix = ''): Turn | null {
    const w = this.wanting;
    if (!w) return null;
    // A later change took that part out.
    if (!`${this.draft.subject} ${this.draft.body}`.includes(soft(w.kind, this.toSomeoneElse))) {
      this.wanting = this.wantedToo.shift() ?? null;
      return this.askFor(prefix);
    }
    this.step = 'change';
    this.invalidateReview();
    const whose = this.source ? `${spokenName(this.source.from)}'s email` : 'the email';
    if (w.options.length > 1) return { say: `${prefix}Which ${kindName(w.kind)}: ${w.options.slice(0, -1).join(', ')} or ${w.options[w.options.length - 1]}?` };
    return { say: `${prefix}I can't find the ${kindName(w.kind)} in ${whose}. What should I put?` };
  }

  // Which of an email's times (days, prices) they went for. They tell Jean
  // "the later one", then ask Tyto to let Peter know "what time": the same one.
  private picks: { id: string; kind: string; value: string }[] = [];
  private settle(blank: string, value: string): void {
    const kind = blankKind(blank);
    if (!this.source || !kind || kind === 'words') return;
    const id = this.source.id;
    this.picks = [...this.picks.filter((p) => p.id !== id || p.kind !== kind), { id, kind, value }].slice(-12);
  }
  // "The fourteenth, please", sent: that's the day, if they pass it on.
  private rememberAgreed(): void {
    const from = this.source;
    if (!from || !this.draft.reply || this.toSomeoneElse) return;
    for (const kind of ['day', 'time'] as const) {
      const value = agreedTo(kind, this.draft.body, from, this.nowFn());
      if (value) this.settle(`[email ${kind}]`, value);
    }
  }
  private settled = (kind: string): string | undefined => this.picks.find((p) => p.id === this.source?.id && p.kind === kind)?.value;

  private wantedToo: Unfilled[] = []; // the draft's other gaps, asked about in turn
  private wantedAgain = false;
  private get toSomeoneElse(): boolean {
    const from = this.source && (this.source.replyTo ?? this.source.from)?.email.toLowerCase();
    return !!from && from !== this.draft.to.trim().toLowerCase();
  }

  // Their answer goes straight in. Nothing to wait for, and nothing to send.
  private onWanted(text: string, said: string): Turn | null {
    const w = this.wanting!;
    if (exactWords(text) || USE_ORIGINAL.has(said)) return null;
    // "Now tell Ray the second day's fine" is about somebody else.
    const picked = /\b(?:tell|email|reply|write|ask|read|let)\b/.test(said) && said.split(' ').length > 4 ? null : choose(w.options, text);
    if (!picked && (/\?\s*$/.test(text) || said.split(' ').length > 8 || CHANGE_PART.test(said))) return null;
    const value = picked ?? text.trim().replace(/^(?:(?:um|uh|er|no|it's|it was|put|say|just|make it|neither)[ ,]+)+/i, '').replace(/[.\s]+$/, '');
    if (!picked && !couldBe(w.kind, value)) return null;
    if (!value || (!picked && w.options.length > 1 && /^(?:either|both|any|whichever)\b/.test(said))) return this.askFor();
    this.wanting = this.wantedToo.shift() ?? null;
    this.wantedAgain = false;
    const gap = soft(w.kind, this.toSomeoneElse);
    this.draft.body = this.draft.body.replace(gap, () => value);
    if (!this.draft.reply) this.draft.subject = this.draft.subject.replace(gap, () => value);
    if (picked) {
      this.filled.push({ blank: w.blank, value });
      this.settle(w.blank, value);
    }
    else this.said.push(text);
    this.draftVersion += 1;
    this.step = 'confirm';
    return this.askFor('Okay. ') ?? this.makeReadbackTurn('Okay. ');
  }

  private unmaskDraft(d: Draft | null): Draft | null {
    return d ? { ...d, subject: this.unmask(d.subject), body: this.unmask(d.body) } : null;
  }

  private recipientWords(): string {
    const name = this.draft.toName.trim();
    return `${name || fullSpokenAddress(this.draft.to)}${copied(this.draft, true)}`;
  }

  // "No, don't reply yet": with nothing written it's dropped, else it's kept.
  callOff(): Turn {
    this.takeUpLast();
    if (this.draft.body || this.held) return this.keepForLater();
    this.cancel();
    return { say: 'Okay, no reply.' };
  }

  private keepForLater(): Turn {
    const unsent = this.unsent;
    this.park();
    return { say: `Okay${unsent}. I've kept it.`, keptDraft: true };
  }

  // They agree with it but haven't said "send", which uses up that hearing of
  // the draft. So it is read again now: "yes", "just say send", "send" and only
  // then the whole email again is how people give up.
  private sayTheWord(): Turn {
    if (this.duplicateRisk) return { say: 'It may already have gone, so I\'m holding it. Say "check sent" and I\'ll look.' };
    // A second "yes" gets other words, not the same ones again.
    this.affirmed = !this.affirmed;
    return this.makeReadbackTurn(this.affirmed ? 'Not sent yet. Just say send. ' : "I'm still holding it. The word is send. ");
  }

  // A question that leaves the draft exactly as heard doesn't make them hear
  // it all again before "send" counts. Any change to the draft still does.
  private keepReview(
    review: Review | null,
    currentTurnSeq: number,
    turn: Turn,
  ): Turn {
    if (review && review.draftVersion === this.draftVersion && review.snapshot === draftSnapshot(this.draft) && this.turnSeq === currentTurnSeq) {
      this.completedReadback = { ...review, validTurnSeq: currentTurnSeq, whole: false };
    }
    return turn;
  }

  // Sonnet reads the remark with the draft and the conversation so far.
  // Null means the server can't (older or unreachable) or the remark wasn't
  // about this draft; the older path then takes over.
  private async reviewRemark(
    text: string,
    review: Parameters<Composer['keepReview']>[0],
    currentTurnSeq: number,
  ): Promise<ComposeOutcome | null> {
    if (!this.ai.reviewDraft) return null;
    const startVersion = this.draftVersion;
    const isReply = !!this.draft.reply;
    const raw = await this.ai.reviewDraft(
      this.mask(text), { subject: this.forAi(isReply ? '' : this.draft.subject), body: this.forAi(this.draft.body) }, isReply, this.said.map((w) => this.mask(w)), !!this.greetAs,
      this.styleNotes(), { ...this.context(), ...this.hints() },
    );
    const result = !raw ? null
      : raw.kind === 'revise' ? { ...raw, draft: this.unmaskDraft(raw.draft)! }
        : raw.kind === 'suggest' ? { ...raw, say: this.unmask(raw.say), draft: this.unmaskDraft(raw.draft)! }
          : raw.kind === 'question' || raw.kind === 'clarify' ? { ...raw, say: this.unmask(raw.say) }
            : raw.kind === 'missing' ? { ...raw, missing: this.unmask(raw.missing) } : raw;
    if (!result) {
      if (!this.ai.canReview?.() || this.moved(startVersion, currentTurnSeq)) return null;
      // The server knows how to do this and didn't answer. Asking it twice more
      // in older ways would only keep them waiting for the same thing.
      this.retry = { remark: text };
      return { turn: this.keepReview(review, currentTurnSeq, { say: "I heard you, but I couldn't work on that just now. Your draft hasn't changed. Try again in a moment." }) };
    }
    // Kept for good and sent with later drafts, so never anything from an email.
    if (result.remember && !hasBlank(result.remember)) this.style.add(this.unmask(result.remember));
    if (!this.active || this.step !== 'confirm' || this.moved(startVersion, currentTurnSeq)) {
      return { turn: { say: "Something changed while I was working, so I didn't send it." } };
    }
    switch (result.kind) {
      case 'revise': {
        const turn = this.applyRevision(result.draft, text);
        // A question asked in the same breath is answered first. Never by
        // saying anything has gone.
        const answer = result.say ? this.unmask(result.say) : '';
        if (!answer || madeUpGap(answer) || ABOUT_SENDING.test(answer)) return { turn };
        const { onSpoken } = turn;
        const extra = countWords(answer);
        return { turn: { ...turn, say: `${answer} ${turn.say}`, ...(onSpoken ? { onSpoken: (outcome, words) => onSpoken(outcome, words === undefined ? words : Math.max(0, words - extra)) } : {}) } };
      }
      case 'missing':
        this.unfinished = text;
        this.step = 'change';
        return { turn: { say: `I don't know ${result.missing}. What should I put?` } };
      case 'recipient':
        return { turn: this.keepReview(review, currentTurnSeq, { say: `${this.recipientWords()}.` }) };
      case 'question':
      case 'clarify':
        // Whether it went is for the Sent folder to say, never the AI.
        if (this.unconfirmed && ABOUT_SENDING.test(result.say)) return { checkSent: this.unconfirmed };
        if (SAYS_SENT.test(result.say)) return { turn: this.keepReview(review, currentTurnSeq, { say: "No, it hasn't been sent." }) };
        if (madeUpGap(result.say)) return { turn: this.keepReview(review, currentTurnSeq, { say: "I'm not sure about that one. Your draft hasn't changed." }) };
        return { turn: this.keepReview(review, currentTurnSeq, { say: result.say }) };
      case 'suggest':
        // Nothing changes until they say yes; the draft they heard stays ready.
        if (SAYS_SENT.test(result.say) || madeUpGap(`${result.say} ${result.draft.subject} ${result.draft.body}`)) return { turn: this.keepReview(review, currentTurnSeq, { say: "I'm not sure about that one. Your draft hasn't changed." }) };
        this.offered = { draft: result.draft, version: this.draftVersion };
        return { turn: this.keepReview(review, currentTurnSeq, { say: result.say }) };
      case 'send':
        // The AI never authorizes a send; only their own "send" does. Reading it
        // now means that one word is then enough, not a word and another reading.
        return { turn: this.sayTheWord() };
      case 'cancel':
        if (givesUp(this.lastHeard(text))) return { turn: this.throwAway() };
        if (WALKING_AWAY.test(normalize(text)) || /\b(?:don't|do not) send\b/.test(normalize(text))) return { turn: this.keepForLater() };
        return { turn: { say: "I've kept your draft. What isn't right about it?" } };
      case 'read_back':
        return { turn: this.makeReadbackTurn() };
      case 'start_over': {
        const plain = normalize(text);
        if (START_OVER.has(plain) || /\b(?:start over|start again|from scratch|rewrite|redo|say it again)\b/.test(plain)) {
          return { turn: this.startOver() };
        }
        return { turn: { say: "I've kept your draft. What would you like to change?" } };
      }
      case 'undo':
        return { turn: this.goBack(false) };
      case 'redo':
        return { turn: this.undone.length ? this.redo() : this.makeReadbackTurn("There's nothing to put back. ") };
      case 'first_version':
        return { turn: this.goBack(true) };
      case 'set_aside':
        return { turn: this.keepForLater() };
      case 'elsewhere':
        if (this.goesThereAlready(result.wants?.command)) return { turn: this.keepReview(review, currentTurnSeq, { say: `${this.recipientWords()}. That's who it's going to.` }) };
        // Asking where things stand changes nothing: the draft they heard stays ready.
        if (result.wants?.command.kind === 'orient') return { turn: this.keepReview(review, currentTurnSeq, { say: '' }), unclear: true, wants: result.wants };
        return { turn: this.notFollowing(), unclear: true, ...(result.wants ? { wants: result.wants } : {}) };
      case 'unclear':
        return { turn: this.notFollowing(), unclear: true, asked: true };
    }
  }

  // "Make sure that goes to Sarah": the person it's already to, so it's a check,
  // not another email.
  private goesThereAlready(c: Interpreted['command'] | undefined): boolean {
    if (!c || (c.kind !== 'reply' && c.kind !== 'compose') || !c.to || c.body) return false;
    return (c.kind === 'compose' || !!this.draft.reply) && namesFit(this.draft.toName, c.to);
  }

  private styleNotes(): string[] {
    return this.style.notes().map((n) => this.mask(n));
  }

  // Once per draft: a question in their email the reply seems to miss.
  private considerNudge(): void {
    this.nudge = '';
    if (this.nudged || !this.asked || !this.draft.reply) return;
    const missed = missedQuestion(this.asked, this.draft.body, this.said);
    if (!missed) return;
    this.nudged = true;
    this.nudge = mentionMissed(this.asked, missed);
  }

  private lastHeard(text: string): string {
    return text.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // A changed draft from the AI, checked the same way as any other edit.
  private applyRevision(raw: Draft, instruction: string): Turn {
    if (madeUpGap(`${raw.subject} ${raw.body}`) && !madeUpGap(`${this.draft.subject} ${this.draft.body} ${instruction}`)) {
      this.invalidateReview();
      return { say: "I couldn't make that change without a gap in it, so I kept it as it was. What words would you like?" };
    }
    const next = this.filledIn(raw);
    const isReply = !!this.draft.reply;
    if (looksTruncated(this.draft.body, next.body, instruction)) {
      this.invalidateReview();
      return { say: 'That lost too much of your email, so I kept it as it was.' };
    }
    if (next.body === this.draft.body && (isReply || next.subject === this.draft.subject)) {
      this.invalidateReview();
      return { say: "That came out the same. What words would you like?" };
    }
    const lost = lostNegation(this.draft.body, next.body, instruction);
    const changed = whatChanged(this.draft.body, next.body);
    this.keepVersion();
    this.said.push(instruction);
    this.draft.body = next.body;
    if (!isReply && next.subject) this.draft.subject = next.subject;
    this.draftVersion += 1;
    if (lost) this.lostNot = this.draftVersion;
    this.step = 'confirm';
    return this.askFor() ?? this.makeReadbackTurn(`Okay. ${changed}`);
  }

  // It stays unsent, and the same question is never put twice running.
  private notFollowing(): Turn {
    const lines = ["I didn't follow that. The draft hasn't changed.", 'It still says the same. Which part should change?', 'Sorry, still not with you. Nothing has changed. Shall I read it again?'];
    this.unclearCount = (this.unclearCount + 1) % lines.length;
    return { say: lines[this.unclearCount] };
  }

  private beginSend(duplicateConfirmed: boolean): ComposeOutcome {
    this.completedReadback = null;
    this.pendingReadback = null;
    this.lastReadbackOutcome = null;
    this.rememberAgreed();
    this.step = 'sending';
    const identifiers = createSendIdentifiers(this.nowFn());
    this.lastSendAttempt = identifiers;
    this.attemptOf = wordingOf(this.draft);
    return {
      send: { ...this.draft, reply: this.draft.reply ? { ...this.draft.reply } : null },
      identifiers,
      duplicateConfirmed,
    };
  }

  // Their last words were for Tyto, or for somebody else in the room, and went
  // into the message. They come out again and nothing else moves. Null when
  // they can't be found just as they were said.
  takeBack(words: string, forTyto: boolean): Turn | null {
    if (this.step === 'message' || this.step === 'body') {
      const left = this.held ? takeOut(this.held, words) : this.held;
      if (left === null) return null;
      const out = left !== this.held;
      this.held = left;
      return { say: out ? `Okay, that's out. ${left ? 'Carry on.' : 'Go ahead.'}` : forTyto ? "Okay, I won't write that. Go ahead." : '', listen: 'dictation' };
    }
    if (this.step !== 'confirm' || !this.draft.body) return null;
    // The whole message, tidied or not, came from those words.
    if (normalize(this.originalDictation) === normalize(words)) {
      if (!forTyto) return null;
      this.startOver();
      return { say: "Okay, that's out. What should it say?", listen: 'dictation' };
    }
    const left = takeOut(this.draft.body, words);
    if (!left) return null;
    this.keepVersion();
    this.draft.body = left;
    this.draftVersion += 1;
    return this.makeReadbackTurn("Okay, I've taken that out. ");
  }

  // They asked where things stand. What they heard read out is still what would
  // go, but from here only a plain "send" says so.
  questionAnswered(): void {
    if (this.completedReadback) this.completedReadback = { ...this.completedReadback, whole: false };
  }

  // Somebody else was being spoken to. The draft stays, and has to be heard
  // again before anything said in the room can send it.
  interrupted(): Turn {
    this.invalidateReview();
    return { say: '' };
  }

  // "Which bit is wrong?" The draft stays, and their answer is a change to it.
  askWhichBit(say: string): Turn {
    this.invalidateReview();
    if (this.step === 'confirm') this.step = 'change';
    return { say, listen: 'dictation' };
  }

  private startOver(): Turn {
    this.step = 'message';
    this.keepVersion();
    this.held = '';
    this.draft.body = '';
    // A subject they've since replaced doesn't come back.
    if (this.givenSubject && this.draft.subject) this.givenSubject = this.draft.subject;
    this.originalDictation = '';
    this.draftVersion += 1;
    this.invalidateReview();
    return { say: this.versions.length ? 'Okay, say the message again. Or say go back for the one you had.' : 'Okay, say the message again.', listen: 'dictation' };
  }

  private async onChange(text: string, said: string, currentTurnSeq: number): Promise<Turn> {
    this.wanting = null;
    if (READ_BACK.has(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      return this.makeReadbackTurn();
    }
    if (VERIFY_ADDRESS.has(said)) {
      return this.verifyAddressTurn(said, 'What should I change?');
    }
    const exact = exactWords(text);
    if (exact) {
      this.unfinished = '';
      return this.useExactly(exact, text);
    }
    if (REDO.test(said) && this.undone.length) {
      this.unfinished = '';
      return this.redo();
    }
    if (START_OVER.has(said)) return this.startOver();
    if (CHANGE_RECIPIENT.has(said) && !this.draft.reply) {
      this.step = 'to';
      this.draftVersion += 1;
      this.invalidateReview();
      return { say: 'Who should it go to instead?' };
    }
    if (isExplicitSend(said) || RESEND_ANYWAY.has(said) || BLOCKED_SEND_PHRASE.test(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      // "Send" here skipped the change. Read it once more rather than guess.
      if (isExplicitSend(said)) return this.makeReadbackTurn(this.duplicateRisk ? '' : "I didn't send it yet. ");
      return { say: this.duplicateRisk ? 'I can\'t tell if it went. Say "check sent" and I\'ll look.' : "I didn't send it." };
    }
    if (/^(?:the )?subject(?: line)?$/.test(said) && !this.draft.reply) {
      this.step = 'subject';
      return { say: `Current subject is ${this.draft.subject}. Say the new subject.` };
    }
    const subjectEdit = this.handleDirectSubjectOrBody(text, said, currentTurnSeq);
    if (subjectEdit) return subjectEdit;
    if (/^(?:the )?(?:message|body|whole message|text|email)$/.test(said)) {
      this.step = 'body';
      return { say: 'Say the new message.', listen: 'dictation' };
    }
    const swapped = this.unfinished ? null : this.swapWords(said, text);
    if (swapped) return swapped;
    if (!this.unfinished && UNDO_CHANGE.test(said)) return this.goBack(false);
    if (!this.unfinished && FIRST_VERSION.test(said)) return this.goBack(true);
    return this.revise(text, currentTurnSeq);
  }

  private handleDirectSubjectOrBody(text: string, said: string, turnSeq = this.turnSeq): Turn | Promise<Turn> | null {
    const clean = said.replace(ASKING, '');
    const to = clean.match(SUBJECT_TO)?.[1];
    const is = to ? undefined : clean.match(SUBJECT_IS)?.[1];
    const other = to || is ? undefined : clean.match(SUBJECT_OTHER)?.[1];
    const value = to ?? is ?? other;
    if (value) {
      if (this.draft.reply) return { say: 'This is a reply, so it keeps the original subject.' };
      if (is && SUBJECT_FINE.test(is)) {
        this.step = 'confirm';
        return { say: `Okay, the subject stays: ${this.draft.subject}. Not sent yet.` };
      }
      if (REWORK.test(value) || (other && SPELLING_FIX.test(other))) return this.revise(text, turnSeq);
      // Not plainly a new subject, so ask rather than guess.
      if (other || (is && SUBJECT_REMARK.test(is)) || SAYS_SEND.test(value)) return this.askSubject();
      const rawNext = asSpoken(text, value).replace(/[.]+$/, '').trim();
      if (!rawNext) return null;
      this.keepVersion();
      this.said.push(text);
      this.draft.subject = capitalizeSentence(rawNext).replace(/[.]$/, '');
      this.draftVersion += 1;
      this.step = 'confirm';
      return this.makeReadbackTurn(`Subject changed to ${this.draft.subject}. `);
    }
    if (BARE_CHANGE_SUBJECT.test(clean)) {
      if (this.draft.reply) return { say: 'This is a reply, so it keeps the original subject.' };
      return this.askSubject();
    }
    if (BARE_CHANGE_BODY.test(clean)) {
      this.step = 'body';
      this.invalidateReview();
      return { say: 'Say the new message.', listen: 'dictation' };
    }
    return null;
  }

  private askSubject(): Turn {
    this.step = 'subject';
    this.invalidateReview();
    return { say: `Current subject is ${this.draft.subject}. Say the new subject.` };
  }

  private useExactly(words: string, text: string): Turn {
    this.wanting = null;
    this.wantedToo = [];
    this.keepVersion();
    this.said.push(text);
    this.draft.body = capitalizeSentence(words);
    this.draftVersion += 1;
    this.step = 'confirm';
    return this.makeReadbackTurn('Okay, word for word. ');
  }

  // "I said fifteen, not fifty." Nothing else in the message can move.
  private swapWords(said: string, text: string): Turn | null {
    const swap = swapIn(said) ?? dayToChange(said, `${this.draft.body} ${this.draft.reply ? '' : this.draft.subject}`);
    if (!swap) return null;
    const body = applySwap(this.draft.body, swap);
    const subject = this.draft.reply ? null : applySwap(this.draft.subject, swap);
    if (body === null && subject === null) {
      // A day or a number that isn't there: ask, don't let anyone guess.
      // Unless the subject of a reply names it: "change Friday to Monday" is
      // then about the plan, which the editor can put into words.
      if (!isLiteral(swap.from) || !isLiteral(swap.to) || countOf(this.draft.subject, swap.from)) return null;
      const word = /day$/.test(swap.from) ? swap.from.charAt(0).toUpperCase() + swap.from.slice(1) : swap.from;
      return { say: `I can't find ${word} in the draft, so I haven't changed it. Which words should change?` };
    }
    const times = countOf(this.draft.body, swap.from);
    const changed = body === null ? '' : whatChanged(this.draft.body, body);
    this.keepVersion();
    this.said.push(text);
    if (body !== null) this.draft.body = body;
    if (subject !== null) this.draft.subject = subject;
    this.draftVersion += 1;
    this.step = 'confirm';
    return this.makeReadbackTurn(times > 1 ? `Okay, I changed ${times === 2 ? 'both' : `all ${times}`}. ${changed}` : `Okay. ${changed}`);
  }

  private async revise(request: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    const startVersion = this.draftVersion;
    const isReply = !!this.draft.reply;
    const instruction = this.unfinished ? `${this.unfinished} (${request})` : request;
    this.unfinished = '';
    if (
      this.draft.body.length > AI_LIMITS.body ||
      instruction.trim().length > AI_LIMITS.instruction ||
      (!isReply && this.draft.subject.length > AI_LIMITS.subject)
    ) {
      this.step = 'confirm';
      this.invalidateReview();
      return { say: "That's too long for me to edit, so I've kept it all. You could dictate it again in parts." };
    }
    // Only their own words again: the dictation and the changes asked for so far.
    const masked = await this.ai.reviseEmail(
      { subject: this.forAi(isReply ? '' : this.draft.subject), body: this.forAi(this.draft.body) }, this.mask(instruction), isReply, this.said.map((w) => this.mask(w)), !!this.greetAs,
      this.styleNotes(), this.hints().hints,
    );
    const revised = masked?.missing ? { ...masked, missing: this.unmask(masked.missing) } : this.filledIn(this.unmaskDraft(masked));
    if (!this.active || this.moved(startVersion, expectedTurnSeq)) {
      return { say: 'That draft is no longer active.' };
    }
    this.step = 'confirm';
    if (revised?.missing) {
      // Better to ask than to have the AI make something up.
      this.unfinished = instruction;
      this.step = 'change';
      return { say: `I don't know ${revised.missing}. What should I put?` };
    }
    if (!revised || (madeUpGap(`${revised.subject} ${revised.body}`) && !madeUpGap(`${this.draft.subject} ${this.draft.body} ${instruction}`))) {
      this.invalidateReview();
      return { say: "I couldn't make that change, so it's as it was." };
    }
    if (looksTruncated(this.draft.body, revised.body, instruction)) {
      this.invalidateReview();
      return { say: "That lost too much of your email, so I kept it as it was." };
    }
    if (revised.body === this.draft.body && (isReply || revised.subject === this.draft.subject)) {
      this.invalidateReview();
      return { say: "That came out the same. What words would you like?" };
    }
    const lost = lostNegation(this.draft.body, revised.body, instruction);
    const changed = whatChanged(this.draft.body, revised.body);
    this.keepVersion();
    this.said.push(instruction);
    this.draft.body = revised.body;
    if (!this.draft.reply) this.draft.subject = revised.subject;
    this.draftVersion += 1;
    if (lost) this.lostNot = this.draftVersion;
    return this.askFor() ?? this.makeReadbackTurn(`Okay. ${changed}`);
  }
}
