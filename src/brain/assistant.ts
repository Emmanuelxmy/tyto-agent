import type { AiClient, Interpreted } from '../ai/client';
import { PAYWALL_ENABLED } from '../billing/subscription';
import type { Gmail, MailMessage, MailSummary, MessageRef, Tab } from '../gmail/api';
import { GmailError, TABS } from '../gmail/api';
import { isBulk, around, clip, dateSentences, sentencesOf } from '../gmail/digest';
import { stripAngleBrackets } from '../gmail/mime';
import { type Address, shortSubject, splitSentences, spokenName, spokenTime, toSpeakable } from '../gmail/text';
import { errorTag } from '../lib/errorTag';
import { about, alsoFrom, highlights, nameThem, note, Noted, pointLine } from './briefing';
import { Command, type FileAct, type Whose, isPauseRequest, matchCommand, normalize, parseNumber } from './commands';
import { Memory, welcomeBack } from './memory';
import { easierWay, figureMeant, heardAs, repairAsked } from './repair';
import { eased, temperOf } from './temper';
import type { Doing, Happening, Moment, OrientAsk, Remark, Repair } from './moment';
import { type NamedRequest, namedRequest } from './namedRequest';
import { NOTHING_WRITTEN, orient, orientAsked, setAsideNotSent } from './orient';
import { clocksIn, dayNow, detailsIn, hintsFor, madeUpGap } from './details';
import type { DraftStore } from './draftStore';
import { core, isBareBack, isLeaveDraft, isPlainYes, isRepeatedStop } from './escape';
import { APPLE_VOICE_NAMES, describeVoice, findVoice, type VoiceOption, WHERE_VOICES_ARE } from '../voice/voices';
import { asksForReadback, asSpoken, Composer, DID_IT_GO, sentTo, ContactsDeps, memoryStyle, ReadyDraft, SavedDraft, SendIdentifiers, type StyleMemory, ONCE_MORE } from './compose';
import { asksWhoTo, askedOf, asksFirst, asksWhatsNew, replyIn } from './plain';
import type { PendingSendRecord, PendingSendStore } from './pendingSend';
import { differentSenders, isFrom, nearlyNamed, oneLetterOut, pick, pickByText, pickExactly, plainName, pickDescribed, refersBack, soundsLikeSender } from './references';
import { isAutomated } from '../gmail/contacts';
import { applySwap, bare, eitherOr, isComplaint, isWrong, JUST_ACKNOWLEDGING, lookFor, meantInstead, mentions, pastComplaint, TOO_LONG, understand, WANTS_LESS_TALK } from './speech';
import { closestWord, memorySpellings, type SpellingMemory } from './spelling';
import type { InputMeta, Turn } from './types';
import type { SendEvent, TaskView } from './view';

export interface HomeResult {
  draftSaved: boolean;
  sendingInFlight: boolean;
  say: string;
}

export interface AssistantDeps {
  mail: Pick<Gmail, 'unread' | 'unreadInTab' | 'unreadAnywhere' | 'search' | 'summaries' | 'message' | 'send' | 'markRead' | 'markUnread' | 'star' | 'archive' | 'unarchive' | 'trash' | 'untrash'> & {
    headers?: Gmail['headers'];
    thread?: Gmail['thread'];
    myAddress?: Gmail['myAddress'];
  };
  ai: AiClient;
  contacts: ContactsDeps;
  // The settings screen. Absent in tests and tools that have no screen.
  settings?: { open(): void; close(): void; isOpen(): boolean };
  voice: {
    previous?(): string | undefined; // the voice kept before this one
    faster(): Promise<number | null>;
    slower(): Promise<number | null>;
    nextVoice(): Promise<string | null>;
    // Choosing among installed voices; left out, "change voice" just cycles.
    installed?(): VoiceOption[];
    current?(): string | undefined;
    preview?(id: string | undefined): void;
    choose?(id: string | undefined): Promise<void>;
  };
  account: {
    canModify(): boolean;
    signOut(): Promise<void>;
    deleteEverything(): Promise<void>;
    manageSubscription(): Promise<void>;
    // Left out means whatever this build is set to.
    subscriptionsOn?(): boolean;
    id?: () => Promise<string | null>;
  };
  // "Always read in full", remembered between launches.
  reading?: { inFull(): boolean; setInFull(full: boolean): Promise<void> };
  // Optional processing sound while waiting (off by default).
  cues?: { processingSound(): boolean; setProcessingSound(on: boolean): Promise<void> };
  // Haptics (on by default).
  haptics?: { enabled(): boolean; setEnabled(on: boolean): Promise<void> };
  // How much of the introduction they've had: 0 none, 1 their first request
  // worked, 2 they've been told how to cut in. Kept between launches.
  intro?: { stage(): number; reached(stage: 1 | 2): void };
  pendingSend?: PendingSendStore;
  drafts?: DraftStore;
  // Spellings of names they've given, kept between launches.
  spellings?: SpellingMemory;
  // How they've said they like to write, kept between launches.
  style?: StyleMemory;
  version?: () => string;
  onSendAccepted?: () => void;
  // Facts about each send attempt, for the screen and the haptics. Raised at
  // the same points as the spoken outcome; never from a timer or a guess.
  onSendEvent?: (event: SendEvent) => void;
  now?: () => number;
}

// Few enough to keep in mind, then Tyto stops and asks.
const PAGE_SIZE = 3;
// Roughly two minutes of speech per part, so a long newsletter doesn't trap
// anyone in a ten-minute monologue.
const READ_PART_CHARS = 2600;

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

// Where to pick a text up again: the start of the sentence that was cut off.
function sentenceStart(text: string, word: number): number {
  const words = text.split(/\s+/).filter(Boolean);
  let i = Math.min(word, words.length - 1);
  while (i > 0 && !/[.!?…]["')\]”’]*$/.test(words[i - 1])) i -= 1;
  return Math.max(0, i);
}

// How many of the newest emails a briefing looks inside. Bodies come straight
// from Gmail to the phone and cost no AI requests, only a moment's wait.
const BRIEF_SAMPLE = 8;
const PARALLEL = 4;
// Silence is all a listener gets while emails load, so a briefing goes ahead
// with the ones that have arrived by then and says how many that was.
const BRIEF_PATIENCE_MS = 4000;
// Short enough that the gist of an email is the email.
const SHORT_EMAIL = 110;

// Said once done, for one email and for several.
const FILED: Record<FileAct, string> = { archive: 'Archived', trash: 'Moved to the trash', mark_read: 'Marked as read', mark_unread: 'Marked as unread', star: 'Starred', unstar: 'Star removed' };
const REVERSE: Record<FileAct, string> = { archive: 'back in your inbox', trash: 'out of the trash and back in your inbox', mark_read: 'unread again', mark_unread: 'marked as read again', star: 'no longer starred', unstar: 'starred again' };
// Whether an email isn't that way already, so that undo only puts back what
// was really changed. Unknown counts as a change.
function alters(act: FileAct, m: MailSummary): boolean {
  if (!m.labels) return true;
  const has = (label: string) => m.labels!.includes(label);
  return { archive: has('INBOX'), trash: !has('TRASH'), mark_read: has('UNREAD'), mark_unread: !has('UNREAD'), star: !has('STARRED'), unstar: has('STARRED') }[act];
}
// As many as one search for a sender looks at.
const MANY = 50;

type Expectation = 'read_first' | 'read_full' | 'reply_open' | 'sign_out' | 'archive' | 'trash' | 'many' | 'read_tabs' | 'keep_reading' | 'delete_data' | 'check_inbox' | 'whose' | 'topic' | 'offer_help' | 'leave_draft' | null;
// Offers they can pass over by simply asking for something else.
const JUST_OFFERED = new Set<Expectation>(['read_first', 'read_full', 'reply_open', 'read_tabs', 'keep_reading', 'check_inbox', 'offer_help']);

interface TabUnread {
  tab: Tab;
  refs: MessageRef[];
  hasMore: boolean;
}

const TAB_NAME: Record<Tab, string> = { updates: 'Updates', forums: 'Forums', social: 'Social', promotions: 'Promotions' };

// Past the first page the exact number isn't known, and "more than 48" sounds
// like it is.
const countOf = (n: number, hasMore: boolean) => (hasMore ? `more than ${n > 10 ? Math.floor(n / 10) * 10 : n}` : String(n));

// "2 in Updates, 1 in Social and more than 50 in Promotions"
function describeTabs(tabs: TabUnread[], noun = ''): string {
  const items = tabs.map(({ tab, refs, hasMore }, i) => {
    const label = i === 0 && noun ? ` ${noun}${refs.length === 1 ? '' : 's'}` : '';
    return `${countOf(refs.length, hasMore)}${label} in ${TAB_NAME[tab]}`;
  });
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];
}

function describeTabNames(tabs: Tab[]): string {
  const names = tabs.map((t) => TAB_NAME[t]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

const isSingle = (tabs: TabUnread[]) => tabs.length === 1 && tabs[0].refs.length === 1 && !tabs[0].hasMore;

// Which local matches are trusted outright. Anything carrying free-form
// content (a message to send, a person described in words) goes to the AI.
function isConfident(cmd: Command): boolean {
  switch (cmd.kind) {
    case 'compose':
      return !cmd.body || !!cmd.subject;
    // "Tell him three's fine" is complete as it stands: the reply is drafted
    // from those words and read back, so there's nothing for the AI to work out.
    case 'reply':
      return !cmd.body || !cmd.to;
    case 'find':
      return !cmd.sender || cmd.sender.split(' ').length <= 3;
    default:
      return true;
  }
}

// Things only a person may trigger. If the AI proposes one, their own words
// have to ask for it too; otherwise Tyto checks first.
const ASKED_FOR: Partial<Record<Command['kind'], RegExp>> = {
  archive: /\b(?:archive|file|put (?:it |this |that )?away|clear)\b/,
  trash: /\b(?:delete|trash|bin|junk|toss|throw|get rid|remove|dump)\b/,
  sign_out: /\b(?:sign|log|logged|signed) (?:me )?out\b|\bdisconnect\b/,
};

// The AI can't see the inbox or do anything, so it must never sound as though it did.
// "Sent email isn't affected" is a fact about Gmail; "it's sent" is a claim.
const DONE_WORDS = '(?:sent|archived|deleted|trashed|binned|moved|forwarded|replied|scheduled|saved|marked)';
const CLAIMS = new RegExp(`^(?:(?:ok|okay|done|right|sure|yes|all) ?[,.]? )*${DONE_WORDS}\\b(?! (?:e-?mails?|mail|messages?|items)\\b)|\\b(?:i|i've|i have|we|we've|it|that|this|they|draft|e-?mail|message|reply)(?:'s| is| was| has| has been| were| have been|'ve been)?(?: (?:now|just|been|already|all))* ${DONE_WORDS}\\b|\\bi(?:'ve| have) (?:just )?\\w+ed\\b|\\byou(?:'ve| have) (?:got )?(?:\\d+|an?|one|two|three|no|new|unread)\\b|\\b(?:your|the) (?:e-?mail|message|inbox) (?:says|is from|has)\\b`, 'i');

const THEIR_WORDS = /\b(?:he|she|they|\w+) (?:actually|exactly|really) (?:say|said|write|wrote|ask|asked)\b|\bexact words\b|\bword for word\b/;
// "Does it say Friday?" after a draft is about the draft. "Did she say Friday?" isn't.
const THEIRS = /\b(?:he|she|they|his|her|their|original|e-?mail)\b/;
const READ_ORIGINAL = /^(?:read|hear|play)(?: me)? (?:his|her|their|the|that|the original|\S+'s|\S+ \S+'s) (?:original )?(?:e-?mail|message)(?: again| back)?(?: to me)?$/;
const CORRECTING = /^(?:(?:no|nope|oh|sorry|wait|actually|um|uh|i said|i meant|i mean|it's|its|make it|make that|that's) )+/;
const ASK_AGAIN = /^(?:wait |sorry |hang on |hold on )?(?:what did .+ (?:say|ask|want)(?: for)? again|what was the question(?: again)?|remind me what .+ (?:said|asked|wanted))$/;
const INSTEAD = /^(?:(?:no|wait|actually|sorry|oh) )*(?:(?:reply|respond|answer)(?: to)?|(send|e-?mail|address)(?: (?:it|this|that))?(?: to)?) (.+?) instead$/;

const KEEPS_PACE = new Set<Command['kind']>(['louder', 'quieter', 'settings', 'close_settings', 'what_can_i_change', 'processing_sound', 'haptics', 'haptics_status', 'how_sign_out', 'use_voice', 'previous_voice', 'continue', 'read_all', 'resume', 'pause', 'volume', 'version', 'repeat', 'faster', 'slower', 'change_voice', 'ask', 'meaning', 'reply', 'reply_all', 'archive', 'trash', 'mark_unread', 'star', 'unstar', 'undo', 'yes', 'no', 'thanks', 'unknown', 'help']);

// Never carried across a pause: "yes" has to answer a question just asked.
// Asked while "whose email?" is still open, these can't be answered yet.
// "Who is this going to?", with words waiting for "which Sarah?". Nothing to
// answer it from yet, and following it would drop the words.
const asksWithoutSaying = (c: Command): boolean => ['ask', 'meaning', 'look', 'which', 'shorter', 'repeat', 'included'].includes(c.kind) ? !('of' in c && c.of) : c.kind === 'gist' && !c.sender;
const ABOUT_CHOICES = new Set<Command['kind']>(['other', 'open_current', 'reread', 'resume_draft']);
// "…and send it first thing tomorrow."
const SEND_LATER = /\band send (?:it|that|this)(?: off| out)? (?:first thing|later|tomorrow|tonight|next week|in the |on (?:mon|tues|wednes|thurs|fri|satur|sun)day|at \w+|when )/;
const THE_OTHER = /^(?:the )?other(?: one| guy| person| man| woman| email)?$/;
// Someone described rather than named.
// "That girl", "my manager": a person, so not a surgery or a streaming service.
const NO_CLUE = new Set('the that this those these people person place company folk folks lot guys one ones thing from about with and for my our his her their other'.split(' '));
const PEOPLE_WORDS = /\bfrom (?:the|my|that|this|his|her|their) (?:\w+ )?(?:girl|boy|guy|man|woman|lady|lad|lassie|bloke|kid|friend|boss|manager|doctor|teacher|neighbou?r|colleague|landlord|landlady|brother|sister|son|daughter|cousin|uncle|aunt|auntie)\b/i;
const ORGANISATION = /\b(?:team|support|surgery|clinic|hospital|school|college|university|council|club|bank|insurance|services?|office|group|ltd|inc|llc|co|company|shop|store|mart|market|supermarket|deals|foods|pharmacy|opticians?|dentist|point|desk|council|school|centre|center|society|church|library|agency|department|payroll|hr|billing|plus|online|water|energy|gas|electric)\b/i;
// A shop's address has the shop's name after the @; a person's has it before.
const soundsHuman = (from: NonNullable<MailSummary['from']>) => {
  const first = from.name.trim().toLowerCase().split(/\s+/)[0]?.replace(/[^a-z]/g, '') ?? '';
  return /^\p{L}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,3}$/u.test(from.name.trim()) && !ORGANISATION.test(from.name) && !isAutomated(from)
    && !(first.length > 3 && (from.email.split('@')[1] ?? '').toLowerCase().includes(first));
};
const BY_DESCRIPTION = /^(?:the|my|that|his|her|their) /;
const WHERE_WAS_I = /^(?:(?:ok|okay|so|right|now|wait|sorry) )*(?:where (?:was|were) (?:i|we)|where did (?:i|we) (?:get to|leave off|get up to)|what was i (?:writing|saying|in the middle of))(?: again)?$/;
const TO_EVERYONE = /^(?:(?:ok|okay|actually|no|wait|please|can you|and) )*(?:(?:reply|respond|send (?:it|this|that)|address it)(?: back)?(?: to)? (?:all|everyone|everybody|all of them|the (?:whole )?group)|make it (?:a )?reply(?: to)? all|(?:copy|include|add|cc) (?:in )?(?:everyone|everybody|them all|all of them|the others)(?: (?:in|on it|too|else))?)(?: please| instead)?$/;
const JUST_THEM = /^(?:(?:ok|okay|actually|no|wait|please) )*(?:(?:reply|send it|make it) )?(?:to )?(?:just|only) (?:to |reply to )?((?:the )?\S+(?: \S+)?)$/;
const PLAIN_YES = 'I need a plain yes or no for that.';
// Said as the whole of their turn, before a word of the message: asked of Tyto.
const TO_TYTO = /^(?:what did you (?:just )?say|pardon(?: me)?|come again|say that again|can you repeat(?: that)?|i didn'?t catch that|sorry what|what|huh|start again|start over)$/;
const THEIR_QUESTION = /^(?:(?:wait|sorry|um|uh|oh|hang on|hold on) )*(?:what did (?:she|he|they) (?:say|ask|want)(?: me)?(?: for)?|what was (?:she|he|they) (?:asking|saying)(?: me)?|what(?:'s| does| did) (?:the|her|his|their) e-?mail say|what am i replying to)$/;
// The answer to "if that was for them, say…".
const FOR_THEM = /^(?:(?:yes|yeah|no|oh|sorry|please|ok|okay|actually|um) )*(?:(?:write|put|type|add|include|use) (?:that|it|this)(?: (?:in|down|there))?|(?:that|it)(?: was|'s| is|s) (?:for (?:her|him|them|the (?:e-?mail|message|reply))|(?:part of )?(?:the|my) (?:e-?mail|message|reply)))(?: please)?$/;
const NEEDS_FRESH_YES = new Set<Expectation>(['delete_data', 'sign_out', 'archive', 'trash', 'many']);

// "Change voice": each installed voice introduces itself in its own sound,
// and nothing is kept until they say so.
interface VoiceTour { from: string | undefined; at: number; options: VoiceOption[] }
const KEEP_VOICE = /^(?:(?:yes|yeah|yep|ok|okay|sure|good|great|perfect|nice|lovely)[, ]*)*(?:keep (?:it|this|that|this one|that one|this voice|that voice)|this one|that one|(?:i'?ll )?(?:take|have|use) (?:this|that|it)(?: one)?|i like (?:this|that|it)(?: one)?|that'?s (?:good|great|fine|the one|perfect)|sounds good|(?:yes|yeah|yep|ok|okay|sure|perfect|great|good))(?: one)?(?: please| thanks)?$/;
const NEXT_VOICE = /^(?:(?:no|nah|nope)[, ]*)?(?:next|next one|another|another one|different one|a different one|skip|skip it|no|nah|nope|not (?:this|that)(?: one)?|something else|keep going|more)(?: please)?$/;
const PREVIOUS_VOICE = /^(?:previous|previous one|back|go back|the (?:last|previous) one|one back)(?: please)?$/;
const STOP_VOICES = /^(?:cancel|never ?mind|stop|forget it|none of them|keep (?:the |my )?(?:old|original|first|last|other) (?:one|voice)|go back to (?:the |my )?(?:old|original|first) (?:one|voice)|i'?m done|done|that'?s enough)(?: please| thanks)?$/;

interface Choice {
  options: MailSummary[];
  act: (chosen: MailSummary) => Promise<Turn>;
  asked: number;
}

// All a new person needs to begin: when to talk, and something worth saying.
const FIRST_THING = 'After the tone, say: check my email.';
const WORTH_CUTTING_INTO = 40; // words, about fifteen seconds
const PRONOUN = /\b(?:he|she|they|him|her|them|his|their|it|that|this)\b/;
// Names that are also everyday words prove nothing by turning up in a sentence.
const EVERYDAY = new Set('will may mark bill art grace hope joy faith rose june april august summer dawn may sue rob pat drew chase grant miles rich max page price team info help support service news mail email the and for you your from with not one what when who how much'.split(' '));
const DAY = /^(?:on )?(?:last |this )?(mon|tues|wednes|thurs|fri|satur|sun)day$|^(yesterday|today)$/;

// Done in passing, so a second request can follow in the same breath.
const QUICK = new Set<Command['kind']>(['archive', 'trash', 'undo', 'mark_read', 'mark_unread', 'star', 'unstar', 'at', 'faster', 'slower', 'prefer']);
// Answering these leaves whatever Tyto was asking still open.
const SIDE_QUESTIONS = new Set<Command['kind']>(['repeat', 'faster', 'slower', 'louder', 'quieter', 'settings', 'close_settings', 'what_can_i_change', 'processing_sound', 'haptics', 'haptics_status', 'how_sign_out', 'use_voice', 'previous_voice', 'change_voice', 'volume', 'version', 'help', 'privacy', 'which', 'look', 'orient']);
// About Tyto rather than any email. Answered from anywhere, draft left open.
const ABOUT_TYTO = new Set<Command['kind']>(['faster', 'slower', 'louder', 'quieter', 'volume', 'change_voice', 'use_voice', 'previous_voice', 'list_voices', 'which_voice', 'settings', 'close_settings', 'what_can_i_change', 'processing_sound', 'haptics', 'haptics_status', 'how_sign_out', 'version']);
// Too common to say which sentence "when" is about.
const WHEN_WORDS = new Set('what when time does that this they them again want wants with have said says about date from their would could going will your before'.split(' '));
const LEAVES_DRAFT = new Set<Command['kind']>(['check_inbox', 'list_inbox', 'find', 'gist', 'open_latest', 'next', 'other', 'check_tabs', 'compose']);
const NUMBERS = ['One', 'Two', 'Three', 'Four'];

// Gmail may have done it: the request left and no clear answer came back.
const mayHaveHappened = (e: unknown) => e instanceof GmailError && !e.notSent && ['network', 'server', 'unknown'].includes(e.code);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const BACK_TO_IT = /^(?:(?:no|wait|ok|okay|actually|sorry|oh|well) )*(?:(?:can|could|shall|let) (?:we|you|me|us) |let'?s )?(?:(?:go|get|come|take me) back to (?:it|that|that one)|pick (?:it|that) (?:back )?up(?: again)?|carry on with (?:it|that)|finish (?:it|that)(?: off)?|back to (?:it|that)|open (?:it|that) (?:up )?again)(?: (?:now|please|then|again))*$/;
// "No, four." Only a figure, so it puts one right; it isn't an email's number.
const CARDINAL = 'two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|\\d{1,4}(?::\\d\\d)?';
const FIGURE = new RegExp(`^(?:(?:(?:no|nope|sorry|oh|wait|i said|i meant|it'?s|make (?:it|that)|should be|the number|the figure) )+)(${CARDINAL})$`);
const ABOUT_A_DRAFT = /\b(?:your|the|that|my) (?:draft|reply|words|message|e-?mail)\b[^.?!]*\b(?:kept|keep|saved|safe|still|waiting|unsent|ready|(?:is|was) (?:written|here)|(?:hasn't|isn't|not) (?:been )?(?:sent|gone))\b/i;
const NOT_ALLOWED = 'I don\'t have permission to change your inbox yet. Say "sign out", then sign in again and allow it.';
const signedOut = (e: unknown) => e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth') && !e.renewable;

// "Alex Chen or Alex Rivera?" Subjects only when the names don't settle it.
function whichQuestion(options: MailSummary[]): string {
  const names = options.map((m) => spokenName(m.from));
  const distinct = new Set(names).size === names.length;
  const labels = options.map((m, i) => (distinct || !about(m) ? names[i] : `${names[i]}, about ${about(m)}`));
  if (labels.length === 1) return `${labels[0]}?`;
  return `${labels.slice(0, -1).join(distinct ? ', ' : '; ')}${distinct ? '' : ';'} or ${labels[labels.length - 1]}?`;
}

// Two answers in one breath. Each still learns how much of it was heard.
function both(first: Turn, second: Turn): Turn {
  const lead = first.say;
  if (!lead) return second;
  // "How much, and when?" is often one sentence. It's only read once.
  const quotes = (s: string) => [...s.matchAll(/“([^”]*)”/g)].map((m) => m[1].replace(/[.?!…]+$/, ''));
  const heard = quotes(lead);
  const again = quotes(second.say);
  if (again.length && again.every((q) => heard.some((h) => h.includes(q)))) {
    return { ...second, say: lead, onSpoken: (outcome, words) => {
      first.onSpoken?.(outcome, words);
      second.onSpoken?.(outcome, words);
    } };
  }
  const joined = after(lead, second);
  return { ...joined, onSpoken: (outcome, words) => {
    first.onSpoken?.(outcome === 'done' || (words ?? 0) >= countWords(lead) ? 'done' : outcome, words);
    joined.onSpoken?.(outcome, words);
  } };
}

// "The one from the bank", as the answer to "whose email?".
function whoseIs(c: Command): Whose | null {
  const name = c.kind === 'gist' ? c.sender : c.kind === 'find' ? c.sender ?? c.about : c.kind === 'open_current' ? c.of?.name : undefined;
  const also = c.kind === 'open_current' ? c.of?.also : c.kind === 'gist' || c.kind === 'find' ? c.also : undefined;
  return name ? { name, ...(also ? { also } : {}) } : null;
}

// Something said first. The reading position is counted from the turn's own words.
function after(intro: string, turn: Turn): Turn {
  const { onSpoken } = turn;
  return {
    ...turn,
    say: `${intro} ${turn.say}`.trim(),
    ...(onSpoken ? { onSpoken: (outcome, words) => onSpoken(outcome, words === undefined ? words : Math.max(0, words - countWords(intro))) } : {}),
  };
}

function unreadableBody(m: MailMessage): string {
  const files = m.attachments ?? [];
  if (!files.length) return "This email has no readable text. It may be empty or pictures only. I've left it unread.";
  const count = files.length === 1 ? 'an attachment' : `${files.length} attachments`;
  const names = files.slice(0, 3).map((n) => n.replace(/\./g, ' dot ')).join(', ');
  return `This email has no readable text. It has ${count} (${names}), which I can't read yet. I've left it unread.`;
}

// "the school one", "read me the one from the bank", "what about the permission
// form". A verb or a trailing "one"/"email" is required, so a bare "the
// weather" isn't taken for an email.
const DESCRIBED = /^(?:(read|open|play|hear|check|tell me about|what about|how about|what'?s|what is|and|any news on|anything on)\s+)?(?:me\s+)?(?:the|that|my)\s+(?:one\s+(?:from|about)\s+(?:the\s+)?)?(.{2,40}?)(\s+(?:one|email|e-mail|message))?$/;
const NOT_A_DESCRIPTION = /^(?:first|second|third|fourth|fifth|last|next|previous|other|same|newest|latest|oldest|whole|rest|end|weather|time|news|point|gist)\b/;
function describedIn(plain: string): { what: string; read: boolean } | null {
  const m = plain.match(DESCRIBED);
  if (!m || (!m[1] && !m[3])) return null;
  const what = m[2].trim();
  if (!what || NOT_A_DESCRIPTION.test(what) || /^(?:one|email|message|it|this|that)$/.test(what)) return null;
  return { what, read: !!m[1] && /^(?:read|open|play|hear)$/.test(m[1]) };
}
const SEVERAL = /\b(?:all|every|everything|these|those|them|both|the rest)\b/;
// A request that stops on a word that needs another after it. Only a request:
// "anything I need to deal with" and "who is it for" are finished.
const FINISHES = /^(?:the |a |on the |on |at )?(?:(?:first|second|third|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twentie|thirtie)th|twenty|thirty|\d{1,2}(?:st|nd|rd|th)?)(?: (?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth))?)(?: of \w+| \w+uary| march| april| may| june| july| august| \w+ber)?$/;
const DANGLING = /\s+(?:to|the|a|an|for|with|saying|that says|my|and|of)$/;
const UNFINISHED_REQUEST = /^(?:reply|respond|answer|send|write|e-?mail|message|tell|let|find|read|open|look|search|forward|compose|draft|what about|how about|and|what did)\b/;

// In a name's place, the sign that it's part of a sentence instead.
const NOT_A_NAME = /\b(?:i|i'm|i've|you|it|it's|that's|is|are|was|were|how|what|when|where|which|who|whether|if|thing|stuff|one|please|can|do|did|does|have|has|and|or)\b/;
// What may stand between "which one?" and the answer.
const CHOOSES = new Set<Command['kind']>(['open', 'find', 'gist', 'other', 'yes', 'check_tabs']);
// Fed up, and nothing else. With a request in it, the request matters more.
const isJustComplaint = (heard: ReturnType<typeof understand>) =>
  (heard.upset && !heard.said) || (isComplaint(heard.said) && pastComplaint(heard.said).split(' ').filter(Boolean).length <= 2);

// For the AI, what just happened, in words that say nothing about whose email
// it was or what was in it.
const HAPPENED: Partial<Record<Command['kind'], string>> = {
  check_inbox: 'Asked what was new; Tyto gave a short briefing.',
  list_inbox: 'Asked for the list; Tyto read out unread emails, numbered.',
  gist: 'Asked about an email; Tyto gave its main point.',
  meaning: 'Asked what the writer meant; Tyto quoted the key line.',
  ask: 'Asked a question about the email; Tyto answered from its text.',
  look: 'Asked whether the email mentions something; Tyto looked.',
  which: 'Asked which of two things the email said; Tyto looked.',
  included: 'Asked who else the email went to; Tyto said.',
  shorter: 'Asked for just the point.',
  open: 'Tyto read out an email.', open_current: 'Tyto read out the email.', open_latest: 'Tyto read out the newest email.',
  find: 'Asked to find an email; Tyto searched.',
  next: 'Moved on to the next email.', previous: 'Went back to the email before.', other: 'Went to the other email.',
  reread: 'Heard the email again.', continue: 'Tyto carried on reading.', read_all: 'Tyto is reading emails one after another.',
  wrong: 'Tyto had picked the wrong thing and corrected it.',
  reply: 'Started a reply to the email being discussed.', compose: 'Started a new email.',
  resume_draft: 'Went back to a draft set aside.', back: 'Went back to what they were doing before.',
  at: 'Asked to file one of the listed emails.', many: 'Asked to file several emails at once; Tyto asks them to confirm.',
  star: 'Asked to star the email.', unstar: 'Asked to take the star off the email.', mark_unread: 'Asked to mark the email unread.',
  starred: 'Asked for starred email; Tyto listed it.', reply_all: 'Started a reply to everyone on the email being discussed.',
  archive: 'Asked to archive the email.', trash: 'Asked to bin the email.', undo: 'Asked to undo the last thing.',
  settings: 'Asked for settings.', faster: 'Asked for faster speech.', slower: 'Asked for slower speech.',
  change_voice: 'Asked for a different voice.', use_voice: 'Chose a voice.', previous_voice: 'Went back to the earlier voice.',
  help: 'Asked for help.',
};

export class Assistant {
  readonly composer: Composer;
  private lastSaid = '';
  // The last thing said was that their draft is kept, so "bin it" means it.
  private saidKept = false;
  private expect: Expectation = null;

  // The list from the last "check my email" or search.
  private list: MessageRef[] = [];
  private listKind: 'unread' | 'search' = 'unread';
  private listHasMore = false;
  private listPlace = ''; // " in Updates": where the unread list came from, when it isn't the whole inbox
  private heardTabs = new Set<Tab>(); // tabs already listed since the last "check my email"
  private summaries = new Map<string, MailSummary>();
  private listedUpTo = 0;

  // The email being read.
  private open: MailMessage | null = null;
  private openIndex = -1; // position in `list`, or -1 if opened some other way
  private parts: string[] = [];
  private partIndex = 0;
  private openHasReadableText = false;
  private openMarkedRead = false;
  private openInterrupted = false;
  private openResumePart = 0;
  private openResumeWord = 0;
  // Opened, but Tyto was paused before a word of it was read.
  private openUnheard = false;
  // Cut off by a pause or a call rather than by a tap to say something.
  private openPaused = false;
  // Reading one email after another. Only after "read them all", and over as
  // soon as anything interrupts.
  private nonStop = false;
  // They tapped to ask something in the middle of that; "keep going" picks it
  // up. A pause ends it for good.
  private heldStream = false;
  private leadIn = '';
  // "Sent" was never spoken because Tyto was paused: say it first on return,
  // or the person may send the same thing twice.
  private unheardReceipt = '';
  private savedDraft = ''; // what the draft store holds, as JSON
  private draftWrites: Promise<void> = Promise.resolve();
  private homeEpoch = 0;

  private lastAction: { kind: FileAct; refs: MessageRef[]; whose: string } | null = null;
  // Several emails they've been asked about by name, waiting for a yes.
  private batch: { act: FileAct; refs: MessageRef[]; whose: string } | null = null;
  private keepUnread = new Set<string>(); // marked unread on purpose: hearing it again doesn't undo that
  private toldDraftKept = false; // that the reply is where they left it, once per reply
  // The email "yes" would archive or trash, fixed when Tyto asked.
  private asked: { kind: 'archive' | 'trash'; id: string } | null = null;
  private misses = 0;      // in a row
  private draftMisses = 0; // draft turns in a row that went nowhere
  private lastDraftSay = '';
  private offeredLeave = false;
  private justMissed = false;
  // A question like "move it to the trash?" that was dropped because Tyto said
  // something else since. Kept while they only ask about Tyto itself.
  private lapsed = false;
  private hadLapsed = false;
  private hadChoice = false;
  private heardNow = '';
  // Whose email was just introduced by name, so it isn't announced twice.
  private introduced = { id: '', turn: -1 };
  private turnCount = 0;
  private acted = { turn: -1 }; // when something was last archived or binned
  // For "not that one": who else it could have been, and what they wanted done.
  private rivals: MailSummary[] = [];
  // The people an email could have been to, and who the last one went to.
  private people: { name: string; email: string }[] = [];
  private wroteTo = '';
  private put = { about: '', at: -9, times: 0 };
  // The question a plain "yes" would do something lasting to answer.
  private vital: { expect: Expectation; say: string } = { expect: null, say: '' };
  private parkedAt = -1;
  private setAsideFor: MailSummary | null = null;
  private guessed = '';
  private lastOpen: MailSummary | null = null;
  private fragment = '';               // an unfinished sentence waiting for the rest
  private lastAct: 'tell' | 'open' = 'tell';
  private conversations = 0;
  private sendInFlight = false;
  private unresolvedPendingSend: PendingSendRecord | null = null;
  private checkSentRepeats = 0;
  private pendingSendAnnounced = false;

  // What the conversation is about, so "him", "that one" and "go back" work.
  private cache = new Map<string, MailMessage>(); // emails already fetched, in memory only
  private mentioned: string[] = [];  // emails just singled out, in the order spoken
  private visited: MessageRef[] = []; // emails discussed before the open one
  private gistOf: string | null = null; // told the main point, not yet the rest
  private choice: Choice | null = null;
  private pausedChoice: Choice | null = null; // asked, and cut off by a pause or a call
  private sinceBreak = -1; // the turn that answers it. A name said then never files anything by itself
  private voiceTour: VoiceTour | null = null;
  private replyingTo: MailMessage | null = null;
  private recent: string[] = [];     // their own last few requests, never email text
  private voiceOver = false;         // as of what they last said
  // What to do with the email once they've said whose.
  private wanted: Choice['act'] | null = null;
  private lostAct: Choice['act'] | null = null;
  private calledThat: { name: string; id: string } | null = null; // the last description, and whose email it led to
  // What to write, said before Tyto knew to whom. Kept through any detour.
  private heldBody = '';
  // The same, kept through Home for as long as Tyto stays open.
  private strayWords = '';
  private held: MailSummary[] = []; // the emails Tyto was just asking about
  // A question about the open email that a pause cut short.
  private unanswered: { kind: 'archive' | 'trash'; id: string } | null = null;
  private journal: string[] = [];    // what has happened, in general terms, for the AI

  // What has happened this sitting, and what they said, for when they ask.
  // Names and their own words, so it never leaves the phone.
  private memory = new Memory();
  private remarks: Remark[] = [];
  private spokenToEnd = true;
  private leftAt = 0;
  // Words answered as a question that could have been the message itself.
  private maybeForThem = '';
  private asksAboutReceipt = false;
  // What Tyto misheard, while it asks which bit was wrong.
  private mending = '';

  private inFull: boolean | null = null;

  // Which turn is current. Mail and AI answers meant for an earlier one are
  // never delivered to the code that asked.
  private generation = 0;
  private releaseTurn: (() => void) | null = null;
  private signal: AbortSignal | undefined;
  private sessionEnds = 0;
  // An archive or trash that finished after they had moved on.
  private lateNews = '';
  private deps: AssistantDeps;

  constructor(deps: AssistantDeps) {
    this.deps = this.guarded(deps);
    this.composer = new Composer(deps.contacts, deps.ai, () => this.now, deps.spellings ?? memorySpellings(), deps.style ?? memoryStyle());
    this.composer.context = () => ({ log: this.journal, situation: this.situation() });
    // Stored as soon as they're heard, not once the AI has answered.
    this.composer.onHeld = () => { void this.keepDraft(); };
  }

  // Reads only. A write must always report back, and the composer guards its own.
  private guarded(deps: AssistantDeps): AssistantDeps {
    const { mail, ai, contacts } = deps;
    const reads: Pick<AssistantDeps, 'contacts' | 'ai' | 'mail'> = {
      contacts: { ...contacts, find: (name, hint) => this.live(contacts.find(name, hint)) },
      // A pause lets mail finish loading, to keep their place, but the AI's
      // idea of what to do is dropped.
      ai: { ...ai, interpret: (text, asked, situation, recent, log) => this.live(ai.interpret(text, asked, situation, recent, log), true) },
      mail: {
        unread: (max) => this.live(mail.unread(max)),
        unreadInTab: (tab, max) => this.live(mail.unreadInTab(tab, max)),
        unreadAnywhere: (max) => this.live(mail.unreadAnywhere(max)),
        search: (query, max) => this.live(mail.search(query, max)),
        summaries: (refs) => this.live(mail.summaries(refs)),
        message: (id) => this.live(mail.message(id)),
        headers: mail.headers && ((id, names) => this.live(mail.headers!(id, names))),
        thread: mail.thread && ((id) => this.live(mail.thread!(id))),
        myAddress: mail.myAddress && (() => this.live(mail.myAddress!())),
        send: (msg, threadId) => mail.send(msg, threadId),
        markRead: (id) => mail.markRead(id),
        markUnread: (id) => mail.markUnread(id),
        star: (id, on) => mail.star(id, on),
        archive: (id) => mail.archive(id),
        unarchive: (id) => mail.unarchive(id),
        trash: (id) => mail.trash(id),
        untrash: (id) => mail.untrash(id),
      },
    };
    // Delegates to `deps` for everything else.
    return Object.assign(Object.create(deps) as AssistantDeps, reads);
  }

  // Never settles once a newer turn has begun, so nothing after the `await`
  // can change the open email, the list or the question being asked.
  private async live<T>(work: Promise<T>, unlessStopped = false): Promise<T> {
    const turn = this.generation;
    const release = this.releaseTurn;
    const signal = this.signal;
    const wanted = () => turn === this.generation && !(unlessStopped && signal?.aborted);
    try {
      const value = await work;
      if (wanted()) return value;
    } catch (e) {
      if (wanted()) throw e;
    }
    release?.();
    return new Promise<T>(() => {});
  }

  // A send is never abandoned: its outcome has to be recorded.
  private supersede(): void {
    if (this.sendInFlight || this.composer.sending) return;
    this.generation += 1;
  }

  // Given up on now: nothing more it finds is used, and its caller is let go.
  private abandon(): void {
    const turn = this.generation;
    this.supersede();
    if (turn !== this.generation) this.releaseTurn?.();
  }

  // Runs one turn's work, giving up on it (null) as soon as it is overtaken.
  private async current<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    this.supersede();
    const released = new Promise<null>((done) => { this.releaseTurn = () => done(null); });
    this.signal = signal;
    // Tapping to say something else aborts. So does pausing, which also ends the
    // session straight away and keeps what was on its way.
    const stop = () => {
      const ends = this.sessionEnds;
      queueMicrotask(() => { if (ends === this.sessionEnds) this.abandon(); });
    };
    signal?.addEventListener('abort', stop);
    try {
      return await Promise.race([work(), released]);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  async loadPendingSend(): Promise<PendingSendRecord | null> {
    if (!this.deps.pendingSend) return null;
    const accountId = await this.currentAccountId();
    if (!accountId) return null;
    this.unresolvedPendingSend = await this.deps.pendingSend.get(accountId).catch(() => null);
    this.pendingSendAnnounced = false;
    await this.loadDraft(accountId);
    return this.unresolvedPendingSend;
  }

  // A draft left behind when iOS closed Tyto. If a send was also left hanging,
  // this may already have gone out, so it comes back with that warning.
  private async loadDraft(accountId: string): Promise<void> {
    const saved = await this.deps.drafts?.get(accountId).catch(() => null);
    if (!saved || this.composer.active) return;
    const pending = this.unresolvedPendingSend;
    if (pending) {
      // Only the wording that was stored with this very attempt, just before it
      // went, is what may be in Sent. Anything reworded or readdressed since
      // carries no attempt, however many times Tyto has been closed.
      saved.duplicateRisk = true;
      if (saved.attempt?.sendAttemptId !== pending.sendAttemptId) saved.attempt = null;
    }
    this.composer.load(saved);
    this.savedDraft = JSON.stringify(this.composer.save());
  }

  private keepDraft(): Promise<void> {
    const store = this.deps.drafts;
    if (!store) return Promise.resolve();
    const saved = this.composer.save();
    const json = saved ? JSON.stringify(saved) : '';
    if (json === this.savedDraft) return this.draftWrites;
    this.savedDraft = json;
    this.draftWrites = this.draftWrites.then(async () => {
      const accountId = await this.currentAccountId();
      if (!saved) return store.clear();
      // An expired sign-in is no reason to throw away what they wrote: whatever
      // was stored stays, and this is tried again on the next turn.
      if (!accountId) throw new Error('no account');
      await store.set(accountId, saved);
    }).catch(() => { if (this.savedDraft === json) this.savedDraft = 'unsaved'; });
    return this.draftWrites;
  }

  // Persist a draft right now and report whether persistence actually succeeded,
  // so Home never falsely announces "Draft saved." if storage failed.
  private async persistDraftNow(saved: SavedDraft): Promise<boolean> {
    const store = this.deps.drafts;
    if (!store) return true;
    await this.draftWrites.catch(() => {});
    try {
      const accountId = await this.currentAccountId();
      if (!accountId) return false;
      await store.set(accountId, saved);
      this.savedDraft = JSON.stringify(saved);
      return true;
    } catch {
      return false;
    }
  }

  private async currentAccountId(): Promise<string | null> {
    if (this.deps.account.id) return this.deps.account.id().catch(() => null);
    return this.deps.pendingSend ? 'default' : null;
  }

  private async recordPendingSend(
    state: PendingSendRecord['state'],
    isReply: boolean,
    identifiers?: SendIdentifiers | null,
  ): Promise<void> {
    if (!this.deps.pendingSend) return;
    const accountId = await this.currentAccountId();
    if (!accountId) return;
    const record: PendingSendRecord = {
      accountId,
      startedAt: this.now,
      state,
      isReply,
      ...(identifiers?.clientMessageId ? { clientMessageId: identifiers.clientMessageId } : {}),
      ...(identifiers?.sendAttemptId ? { sendAttemptId: identifiers.sendAttemptId } : {}),
    };
    this.unresolvedPendingSend = record;
    this.checkSentRepeats = 0;
    await this.deps.pendingSend.set(record).catch(() => {});
  }

  private async clearPendingSend(): Promise<void> {
    this.unresolvedPendingSend = null;
    this.checkSentRepeats = 0;
    if (!this.deps.pendingSend) return;
    const accountId = await this.currentAccountId();
    await this.deps.pendingSend.clear(accountId ?? undefined).catch(() => {});
  }

  private get now() {
    return this.deps.now?.() ?? Date.now();
  }

  // What the screen may show about the current task. Read-only.
  view(): TaskView {
    const unresolvedSend = !!this.unresolvedPendingSend || this.composer.hasDuplicateRisk;
    const draft = this.composer.view();
    if (draft) return { kind: 'draft', draft, unresolvedSend };
    if (this.open) {
      return { kind: 'message', from: spokenName(this.open.from), subject: this.open.subject, unresolvedSend };
    }
    return { kind: 'none', unresolvedSend };
  }

  private emitSend(status: SendEvent['status'], draft: ReadyDraft, identifiers: SendIdentifiers): void {
    if (status !== 'pending') this.note(status === 'accepted' ? 'sent' : status === 'rejected' ? 'send_failed' : 'send_unsure', { who: draft.toName });
    try {
      this.deps.onSendEvent?.({
        status,
        attempt: identifiers.sendAttemptId,
        recipient: sentTo(draft),
        draftKept: status === 'pending' || this.composer.active,
      });
    } catch (e) {
      console.warn('[assistant] send event', errorTag(e));
    }
  }

  // ─── Conversation hooks ────────────────────────────────────────────────────

  opener(resumed = false): Turn {
    this.conversations += 1;
    void this.deps.ai.warm?.().catch(() => {});
    const away = resumed && this.leftAt ? this.now - this.leftAt : 0;
    if (away) this.note('came_back');
    if (this.sendInFlight) return this.remember({ say: "I'm still sending your email. Please wait a moment.", then: 'advance' });
    if (this.unheardReceipt) return this.receipt(this.unheardReceipt);
    const resume = this.composer.resumePrompt();
    if (resume) return this.remember(resume);
    if (this.strayWords) {
      const words = this.strayWords;
      this.heldBody = words;
      this.strayWords = '';
      this.wanted = async (m) => {
        this.enter(await this.fetch(m), this.list.findIndex((r) => r.id === m.id));
        this.heldBody = '';
        return this.reply(undefined, words);
      };
      this.expect = 'whose';
      return this.remember(this.unhurried({ say: `You were writing: “${clip(this.heldBody).text.replace(/[.?!]+$/, '')}”. Who's it for?` }));
    }
    if (this.unresolvedPendingSend && !this.pendingSendAnnounced) {
      this.pendingSendAnnounced = true;
      return this.remember({
        say: 'An earlier send was not confirmed by Gmail, so I can\'t tell if it went out. Say "check sent" or "dismiss".',
      });
    }
    // A tap after a pause carries on from where the reading stopped.
    if (resumed && this.open && (this.openPaused || this.openUnheard)) {
      this.leadIn = this.openUnheard ? '' : `Back to the email from ${spokenName(this.open.from)}. `;
      return this.remember(this.readOpen(this.openResumePart, this.openResumeWord));
    }
    const which = this.pausedChoice;
    this.pausedChoice = null;
    if (resumed && which) {
      this.choice = which;
      this.sinceBreak = this.turnCount + 1;
      return this.remember(this.unhurried({ say: `I'd asked: ${whichQuestion(which.options)}` }));
    }
    // They never got to answer. Asked again in full, and only a new yes counts.
    const again = this.unanswered;
    this.unanswered = null;
    if (resumed && again && again.id === this.open?.id) return this.remember(this.unhurried(this.confirmFirst(again.kind)));
    if (this.open && this.openInterrupted) {
      this.expect = 'keep_reading';
      return this.remember({
        say: `You were partway through ${spokenName(this.open.from)}'s email. Shall I carry on?`,
      });
    }
    if (resumed) {
      const place = this.place();
      if (place) return this.remember(this.unhurried({ say: `${place} ${this.nextStep()}` }));
      const back = welcomeBack(this.moment(), away);
      if (back) return this.remember({ say: back });
    }
    if (this.isNew) return this.remember({ say: FIRST_THING });
    if (this.conversations === 1) return this.remember({ say: `${this.greeting()}.` });
    // After the first time, the chime alone says "go ahead".
    return { say: '' };
  }

  onSessionEnd(): void {
    this.sessionEnds += 1;
    this.leftAt = this.now;
    this.note('paused');
    this.composer.invalidateReview();
    this.nonStop = false;
    this.heldStream = false;
    this.pausedChoice = this.choice;
    this.choice = null;
    this.unanswered = (this.expect === 'trash' || this.expect === 'archive') && this.asked && this.asked.id === this.open?.id ? { ...this.asked } : null;
    // "Yes" after a break must never be the answer to "erase everything?".
    if (this.expect && NEEDS_FRESH_YES.has(this.expect)) this.expect = null;
  }

  // Words dictated before a pause or a call.
  onPartial(text: string): void {
    if (isPauseRequest(text)) return;
    this.composer.hold(text);
    this.keepDraft();
  }

  private resetToNeutralHome(): void {
    this.abandon();
    this.saidKept = false;
    this.open = null;
    this.openIndex = -1;
    this.parts = [];
    this.partIndex = 0;
    this.openHasReadableText = false;
    this.openMarkedRead = false;
    this.openInterrupted = false;
    this.openResumePart = 0;
    this.openResumeWord = 0;
    this.openUnheard = false;
    this.openPaused = false;
    this.list = [];
    this.listHasMore = false;
    this.listedUpTo = 0;
    this.mentioned = [];
    this.visited = [];
    this.gistOf = null;
    this.rivals = [];
    this.people = [];
    this.setAsideFor = null;
    this.lastOpen = null;
    this.expect = null;
    this.choice = null;
    this.pausedChoice = null;
    this.wanted = null;
    this.heldBody = '';
    this.replyingTo = null;
    this.fragment = '';
    this.nonStop = false;
    this.heldStream = false;
    this.leadIn = '';
    this.misses = 0;
    this.justMissed = false;
    this.hadChoice = false;
    this.heardNow = '';
  }

  // Return immediately to a neutral Home state from any conversation, draft,
  // reading, confirmation, or error state. Never sends or discards a draft,
  // never falsely claims a draft was saved, and never implies an already
  // submitted Gmail send was cancelled.
  async goHome(partial = ''): Promise<HomeResult> {
    this.homeEpoch += 1;
    this.note('home');
    // Words for an email with no one to send it to can't be kept as a draft.
    const lost = !this.composer.active ? [this.heldBody || this.strayWords, this.heldBody ? partial.trim() : ''].filter(Boolean).join('. ') : '';
    this.resetToNeutralHome();
    this.strayWords = lost;

    if (this.sendInFlight || this.composer.sending) {
      return {
        draftSaved: false,
        sendingInFlight: true,
        say: 'Home. Your email is still sending.',
      };
    }

    let draftSaved = false;
    let notStored = false;
    if (this.composer.active) {
      const trimmed = partial.trim();
      if (trimmed && !isPauseRequest(trimmed)) {
        this.composer.hold(trimmed);
      }
      const toSave = this.composer.hasUnsavedContent() ? this.composer.save() : null;
      if (toSave) {
        this.composer.park();
        draftSaved = await this.persistDraftNow(toSave);
        notStored = !draftSaved;
      } else {
        this.composer.cancel();
      }
    } else {
      this.composer.invalidateReview();
    }

    return {
      draftSaved,
      sendingInFlight: false,
      say: draftSaved ? 'Home. Draft saved.'
        : notStored ? "Home. I couldn't save your draft to the phone, but I'll have it as long as Tyto stays open."
          : lost ? "Home. I'll keep what you said while Tyto's open, but I still need to know who it's for." : 'Home.',
    };
  }

  private get isNew(): boolean {
    return this.deps.intro?.stage() === 0;
  }

  private greeting(): string {
    const hour = new Date(this.now).getHours();
    return hour < 5 ? 'Hello' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  }

  // Never the same line twice running.
  private vary(...lines: string[]): string {
    return lines.find((l) => l !== this.lastSaid) ?? lines[0];
  }

  private place(): string {
    if (this.open) {
      const about = shortSubject(this.open.subject).replace(/[.?!,;:\s]+$/, '');
      return `You're on ${spokenName(this.open.from)}'s email${about ? `, ${about}` : ''}.`;
    }
    if (this.list.length) {
      const what = this.listKind === 'unread' ? 'unread emails' : 'search results';
      return `You're in your ${what}.`;
    }
    return '';
  }

  // The likeliest thing they'd want from here, as one question.
  private nextStep(): string {
    if (this.open && !this.openMarkedRead) {
      this.expect = 'read_full';
      return 'Shall I read it?';
    }
    if (this.open && !(this.openIndex >= 0 && this.openIndex < this.list.length - 1)) {
      this.expect = 'reply_open';
      return 'Want to answer it?';
    }
    this.expect = 'read_first';
    return this.open ? 'Shall I read the next one?' : 'Shall I read you the first?';
  }

  // Once there is mail or a draft to decide about, leave time to think.
  private unhurried(turn: Turn): Turn {
    if (turn.listen || turn.then === 'end' || turn.then === 'pause') return turn;
    return this.open || this.list.length || this.composer.active ? { ...turn, listen: 'decision' } : turn;
  }

  private receipt(say: string): Turn {
    this.unheardReceipt = say;
    return this.remember({
      say,
      onSpoken: (outcome) => {
        // A tap over it means it was heard starting; a pause or a call doesn't.
        if (outcome === 'done' || outcome === 'stopped') this.unheardReceipt = '';
      },
    });
  }

  // Someone thinking is not someone who needs prompting. The end chime says the
  // microphone is off; a tap picks up exactly here.
  onSilence(count: number): Turn {
    if (count === 1 && this.isNew && !this.open && !this.list.length) return this.remember({ say: "Whenever you're ready, say: check my email." });
    // Mid-email, Tyto's own voice would cover the words they've just found. The
    // microphone opens again and its tone says so.
    if (count === 1 && this.composer.stage === 'dictating') return { say: '', listen: 'dictation' };
    if (count === 1) {
      // Give the user room to think instead of silently dropping out.
      return this.remember({
        say: this.vary(
          "Take your time. I'm listening.",
          "No rush. I'm still here.",
        ),
        listen: 'decision',
      });
    }
    this.composer.invalidateReview();
    // Someone who has done nothing yet doesn't know a tap brings it back.
    const paused = this.isNew ? 'Paused. Tap the screen when you want to talk.' : 'Paused.';
    return this.remember({ say: this.composer.draftName ? `Paused. Your draft to ${this.composer.draftName} is kept.` : paused, then: 'pause' });
  }

  // What the AI needs to know to make sense of a follow-up. Deliberately
  // generic: no senders, subjects or email text ever leave the phone.
  situation(): string {
    const parts: string[] = [];
    if (this.list.length) {
      const what = this.listKind === 'unread' ? 'unread emails' : 'search results';
      parts.push(`Tyto has read out a list of ${what} (1 to ${this.listedUpTo} of ${this.list.length}${this.listHasMore ? '+' : ''}).`);
    }
    if (this.open) {
      const where = this.openIndex >= 0 ? `Email number ${this.openIndex + 1} in the list` : 'An email';
      parts.push(`${where} is open${this.parts.length > 1 ? ` (part ${this.partIndex + 1} of ${this.parts.length})` : ''}.`);
    }
    if (!this.open && this.mentioned.length) parts.push(`Tyto has just mentioned ${this.mentioned.length === 1 ? 'one email' : `${this.mentioned.length} emails`} but not read ${this.mentioned.length === 1 ? 'it' : 'them'}.`);
    // Its kinds of detail and the shape of what it asks, never what it says.
    const hints = this.open ? hintsFor(this.open, this.now) : '';
    if (hints) parts.push(`About the open email: ${hints}`);
    if (this.open && this.gistOf === this.open.id) parts.push('Only its main point has been given so far.');
    if (this.composer.parkedName) parts.push('A draft email is set aside.');
    const draft = this.composer.describe();
    if (draft) parts.push(draft);
    if (this.choice) parts.push(`Tyto asked which of ${this.choice.options.length} emails they mean.`);
    if (this.misses) parts.push('Tyto did not understand the last thing they said.');
    return parts.join(' ') || 'Nothing is open.';
  }

  private static ASKED: Record<Exclude<Expectation, null>, string> = {
    read_full: 'Tyto gave the main point of an email and asked whether to read all of it.',
    reply_open: 'Tyto asked whether they want to reply to the open email.',
    sign_out: 'Tyto asked the user to confirm signing out.',
    archive: 'Tyto asked the user to confirm archiving the open email.',
    many: 'Tyto asked the user to confirm filing several emails at once.',
    trash: 'Tyto asked the user to confirm moving the open email to the trash.',
    read_first: 'Tyto asked whether to read the first email in the list (or the next one).',
    read_tabs: 'Tyto asked whether to read the unread emails in the other inbox tabs.',
    keep_reading: 'Tyto asked whether to keep reading the rest of a long email.',
    delete_data: 'Tyto asked the user to confirm erasing all of their Tyto data.',
    check_inbox: 'Tyto asked whether to check their email.',
    whose: 'Tyto asked whose email they mean.',
    topic: 'Tyto asked what the email is about.',
    offer_help: 'Tyto asked whether they want to hear what it can do.',
    leave_draft: 'Tyto asked whether to set the draft email aside and leave it.',
  };

  // What they last asked for, if Gmail failed it, so "try again" can mean it.
  private again: { text: string; expect: Expectation } | null = null;
  private gmailFailed = false;

  async handle(text: string, meta?: InputMeta): Promise<Turn> {
    if (meta?.signal?.aborted) return { say: '', quiet: true };
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    const startHomeEpoch = this.homeEpoch;
    if (this.nonStop) this.heldStream = true;
    this.nonStop = false;
    // Keeps the place, and any question Tyto was asking.
    if (isPauseRequest(text)) {
      this.supersede();
      return this.pauseTurn();
    }
    // Words from before the current question can't answer it or act on mail.
    if (meta?.stale && !this.composer.active) return { say: '' };
    this.voiceOver = !!meta?.voiceOverRunning;
    this.turnCount += 1;
    this.justMissed = false;
    const news = this.lateNews;
    const before = this.standing();
    let asked = text;
    if (this.again && !this.composer.active && ONCE_MORE.test(normalize(text))) {
      asked = this.again.text;
      this.expect = this.again.expect;
    }
    const expecting = this.expect;
    this.gmailFailed = false;
    const turn = await this.current(() => this.guard(() => this.route(asked, meta)), meta?.signal);
    // Never a "yes" that files, bins or signs out: that is asked afresh.
    this.again = this.gmailFailed && !(expecting && NEEDS_FRESH_YES.has(expecting)) ? { text: asked, expect: expecting } : null;
    this.keepDraft();
    this.noteWhatChanged(before, text);
    this.remarks = [...this.remarks, { said: normalize(text), at: this.now, understood: !this.justMissed, interrupted: !!meta?.interruptedSpeech }].slice(-8);
    if (!turn || meta?.signal?.aborted || this.homeEpoch !== startHomeEpoch) return { say: '', quiet: true };
    if (!this.justMissed) this.misses = 0;
    if (this.isNew && !this.justMissed && (this.list.length || this.open || this.composer.active)) this.deps.intro!.reached(1);
    const gentle = this.gently(turn);
    if (!news) return gentle;
    if (this.lateNews === news) this.lateNews = '';
    return after(news, gentle);
  }

  // The next email in non-stop reading, or the end of it. Null, with nothing
  // changed, if they tapped while it was loading.
  async advance(wanted: () => boolean = () => true): Promise<Turn | null> {
    // Back while a send was still going: what became of it, as soon as it's known.
    if (this.sendInFlight) await this.sendDone;
    if (!this.nonStop) return this.unheardReceipt && wanted() ? this.receipt(this.unheardReceipt) : null;
    let dropped = false;
    this.gmailFailed = false;
    const turn = await this.current(() => this.guard(async () => {
      if (this.open && this.partIndex < this.parts.length - 1) return this.readOpen(this.partIndex + 1);
      const gone = await this.skipGone(this.openIndex + 1);
      const told = (t: Turn) => (gone ? after(gone, t) : t);
      const ref = this.list[this.openIndex + 1];
      if (ref) {
        await this.fetch(ref);
        if (wanted()) return told(await this.openAt(this.openIndex + 1));
      } else {
        const expected = this.expect;
        const done = this.listKind === 'unread' ? await this.endOfList() : { say: 'That was the last one I found.' };
        if (wanted()) {
          this.nonStop = false;
          return told(done);
        }
        this.expect = expected;
      }
      dropped = true;
      return { say: '' };
    }));
    if (this.gmailFailed) this.again = { text: 'continue', expect: null };
    return dropped ? null : turn;
  }

  private pauseTurn(): Turn {
    this.composer.invalidateReview();
    return { say: '', then: 'pause', quiet: true };
  }

  private async guard(work: () => Promise<Turn>): Promise<Turn> {
    try {
      return this.remember(await work());
    } catch (e) {
      // Stopped by a failure, not by them: "continue" carries on reading.
      if (this.nonStop) this.heldStream = true;
      this.nonStop = false;
      this.leadIn = '';
      if (e instanceof GmailError && e.code === 'network') this.note('no_connection');
      if (e instanceof GmailError) {
        this.gmailFailed = ['network', 'server', 'rate', 'unknown'].includes(e.code);
        return this.remember({ say: this.voiceOver ? e.spoken.replace('Tap the screen', 'Double-tap') : e.spoken, then: e.code === 'signed_out' || e.code === 'auth' ? 'end' : 'listen' });
      }
      console.warn('[assistant]', errorTag(e));
      return this.remember({ say: 'Sorry, something went wrong on my end. Try that again.' });
    }
  }

  private remember(turn: Turn): Turn {
    if (turn.say && turn.then !== 'pause') this.lastSaid = turn.say;
    if (turn.say) this.saidKept = !!turn.keptDraft && turn.then !== 'pause';
    if (!this.expect || !NEEDS_FRESH_YES.has(this.expect)) this.vital = { expect: null, say: '' };
    else if (this.vital.expect !== this.expect && turn.say) this.vital = { expect: this.expect, say: turn.say };
    return this.unhurried(turn);
  }

  // ─── Routing ───────────────────────────────────────────────────────────────

  private async route(text: string, meta?: InputMeta): Promise<Turn> {
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    const said = normalize(text);
    this.heardNow = said;
    if (this.voiceTour) {
      const toured = await this.continueVoiceTour(said, text, meta);
      if (toured) return toured;
    }
    const oriented = meta?.stale ? null : await this.whatsGoingOn(text, said, meta);
    if (oriented) return oriented;
    const left = this.composer.active || this.heldBody ? null : this.leftUndone(said);
    if (left) return left;
    const mended = meta?.stale || meta?.forThem || meta?.mended ? null : await this.mended(text, said, meta);
    if (mended) return mended;
    // "The eighteenth", finishing "I'll be back on the": not the eighteenth email.
    if (this.composer.trailsOff && FINISHES.test(said)) return this.noteDraftTurn(this.composer.carryOn(text), false);
    if (this.composer.active) {
      // "Stop" and "wait" stop Tyto. They never cost anyone their email.
      if (matchCommand(text)?.kind === 'pause' || isRepeatedStop(text)) return this.pauseTurn();
      // Account, privacy and the way out work from anywhere in a draft.
      const global = await this.globalInDraft(text);
      if (global) return this.noteDraftTurn(global, false);
      const aside = await this.aside(text, said, !!meta?.forThem);
      if (aside) return aside;
      if (this.composer.choices.length > 1) this.people = [...this.composer.choices];
      // Thinking, not talking to Tyto.
      if (this.composer.stage === 'review' && /^(?:h+m+|u+m+|u+h+|e+r+m*)$/.test(said)) {
        return { say: '' };
      }
      const parkedBefore = this.composer.parkedName;
      const hadDuplicateRisk = this.composer.hasDuplicateRisk;
      const started = this.generation;
      const outcome = await this.composer.handle(text, meta?.doubt ? { ...meta, known: this.hints() } : meta);
      // Overtaken while it was writing: the composer's answer stands, and
      // nothing else is looked up or done with it.
      if (started !== this.generation && !('send' in outcome)) return 'turn' in outcome ? outcome.turn : { say: '' };
      if ('checkSent' in outcome) return this.checkSent(outcome.checkSent.draft, outcome.checkSent.identifiers);
      // Not about the draft as far as anyone can tell: perhaps it's about
      // something else. The draft waits where it is unless it clearly is.
      if ('unclear' in outcome) {
        // The AI has already read this remark with the draft in front of it.
        const person = await this.personByTheirEmail(said);
        if (person) return this.noteDraftTurn(person, false);
        const other = outcome.wants || !outcome.asked ? await this.elsewhere(text, said, outcome.wants) : null;
        if (other) return this.noteDraftTurn(other, false);
        const stuck = this.stuckInDraft();
        if (stuck) return stuck;
        // Venting isn't a request to change anything. Say only what matters.
        const vent = understand(text);
        if (isComplaint(vent.said) || (vent.upset && !bare(vent.said))) return this.noteDraftTurn({ say: this.composer.hasDuplicateRisk ? 'I still can\'t tell if that sent. Say "check sent" and I\'ll look.' : 'Not sent.' }, true);
        return this.noteDraftTurn(outcome.turn, true);
      }
      // The same answer twice running is no answer at all.
      const repeated = 'turn' in outcome && this.composer.active && !!outcome.turn.say && outcome.turn.say === this.lastDraftSay
        // Asking to hear it again is getting exactly what they want.
        && !asksForReadback(text)
        // So is asking who it's for, however often they need to.
        && !asksWhoTo(said);
      if (repeated) {
        const stuck = this.stuckInDraft();
        if (stuck) return stuck;
      }
      if ('turn' in outcome) this.noteDraftTurn(outcome.turn, repeated);
      const turn = 'send' in outcome ? await this.send(outcome.send, outcome.identifiers) : outcome.turn;
      if (this.composer.active) return turn;
      const kept = this.composer.parkedName !== parkedBefore;
      if (hadDuplicateRisk && !('send' in outcome) && !kept) await this.clearPendingSend();
      return kept || turn.then === 'end' || turn.then === 'pause' ? turn : this.mentionParked(turn);
    }

    // The rest of a sentence they started last turn.
    const fragment = this.fragment;
    this.fragment = '';
    if (fragment) {
      const joined = `${fragment} ${text}`;
      const plainJoined = bare(understand(joined).said);
      if (this.match(joined) || describedIn(plainJoined)) return this.route(joined, meta);
    }

    // "Yes" only erases, bins or signs out as the answer to that question, not
    // to whatever Tyto has said since.
    if (this.expect && this.vital.expect === this.expect && !this.lastSaid.includes(this.vital.say) && this.lastSaid !== PLAIN_YES) {
      this.expect = null;
      this.lapsed = true;
    }
    const expected = this.expect;
    const choice = this.choice;
    this.expect = null;
    this.choice = null;
    this.hadChoice = !!choice;
    this.hadLapsed = this.lapsed;
    this.lapsed = false;
    // Not understanding, or answering something else, must not lose the question.
    const wanted = this.wanted;
    const heldBody = this.heldBody;
    this.wanted = null;
    this.heldBody = '';
    this.unanswered = null;
    const keep = () => {
      this.expect = expected;
      this.choice = choice;
      this.wanted = wanted;
      this.heldBody = heldBody;
      this.lapsed = this.hadLapsed;
    };
    const heard = understand(text);
    const plain = bare(heard.said);
    const local = this.match(text);
    if (local?.kind === 'pause') {
      keep();
      return this.pauseTurn();
    }
    if (!local && isJustComplaint(heard)) {
      keep();
      return this.soothe(heard.said);
    }
    if (local && SIDE_QUESTIONS.has(local.kind)) keep();
    this.held = choice?.options ?? [];

    // ── What the phone can be certain of ──
    // An answer to "which one?" and nothing more.
    if (choice) {
      if (local?.kind === 'yes' && choice.options.length === 1) return choice.act(choice.options[0]);
      // "Yes" can't answer "this one or that one?": asked again, not dead air.
      if (local?.kind === 'yes') {
        keep();
        return { say: this.which(choice.options) };
      }
      const i = !local || CHOOSES.has(local.kind) ? pickExactly(choice.options, plain) : -1;
      if (i >= 0) return choice.act(choice.options[i]);
    }
    // A draft that was set aside is read out again before it can be sent.
    if (this.composer.isSend(said)) {
      const back = this.composer.unpark();
      if (back) return back;
      // They think it's written, but Tyto still doesn't know who it's for.
      if (wanted && choice) {
        keep();
        return { say: `Not yet. ${this.which(choice.options)}` };
      }
      return { say: "There's no draft to send." };
    }
    // One email Tyto knows about, named and nothing else: "the school one".
    if (!local && !choice) {
      const known = this.known();
      const i = pickExactly(known, plain);
      if (i >= 0) return wanted ? wanted(known[i]) : expected === 'whose' ? this.redo(known[i]) : this.openMessage(known[i], this.list.findIndex((r) => r.id === known[i].id));
    }
    // A plain command. One that names somebody only counts if they're found.
    let lost: Turn | null = null;
    if (local?.kind === 'reply' && !local.to && heldBody) this.heldBody = heldBody;
    // "Reply saying the kettle's fine." "Whose email?" "Email Sam."
    if (local?.kind === 'compose' && local.to && !local.body && heldBody) local.body = heldBody;
    if (local && wanted && choice && (ABOUT_CHOICES.has(local.kind) || (heldBody && asksWithoutSaying(local))) && !(local.kind === 'resume_draft' && this.composer.parkedName)) {
      keep();
      return this.stillWhich(choice, heldBody);
    }
    const who = wanted && heldBody && local && whoseIs(local);
    if (who) {
      const turn = await this.withThe(who, wanted);
      if (!turn.notFound) return turn;
      lost = turn;
    } else if (local && isConfident(local) && !this.wordy(local)) {
      const turn = await this.run(this.inTheirWords(local, text), expected);
      if (!turn.notFound) return turn;
      lost = turn;
    }
    if (!local && JUST_ACKNOWLEDGING.test(heard.said)) {
      keep();
      return { say: '' };
    }
    // "Tell Alex I'm not coming": who and what are plain, so it stays here.
    if (!local && !heard.restarted) {
      const told = await this.tellByName(text, said) ?? (choice || wanted || (expected && !JUST_OFFERED.has(expected)) ? null : await this.aboutSomeone(text, heard.said));
      if (told) return told;
      const settled = choice || wanted || expected === 'whose' || expected === 'topic' ? null : this.settled(text, heard.said);
      if (settled) return settled;
    }
    // "Reply to…", "read me the one from…": the rest is on its way.
    if (!local && UNFINISHED_REQUEST.test(plain) && plain.split(' ').length <= 6) {
      const half = /\b(from|about)$/.exec(plain);
      if (half) {
        this.expect = half[1] === 'from' ? 'whose' : 'topic';
        return { say: half[1] === 'from' ? 'From who?' : 'About what?' };
      }
      if (DANGLING.test(plain)) return this.waitForRest(plain, expected, keep);
    }

    // ── Everything else is for someone who understands sentences ──
    const asked = choice ? 'Tyto asked which of a few emails they mean.' : expected ? Assistant.ASKED[expected] : '';
    // Only requests that already went to the AI are repeated as context. What
    // was understood on the phone ("email Sarah") stays on the phone.
    const recent = this.recent;
    this.recent = [...recent, text].slice(-6);
    keep();
    const ai = await this.deps.ai.interpret(text, asked, this.situation(), recent, this.journal);
    if (ai) {
      const turn = await this.act(this.nameHeard(ai, heard.said || said), expected, heard.said || said, wanted);
      // Neither of them could find it. Say who there is email from instead.
      return turn.notFound ? this.offerOthers(turn, wanted) : turn;
    }
    // ── No answer from it: the phone's own best guess ──
    if (lost) return this.offerOthers(lost, wanted);
    this.expect = null;
    this.choice = null;
    return this.guess({ text, said, heard, plain, local, expected, choice, keep });
  }

  // "Rico, what time?" is about Rico, whoever was being discussed. The AI is
  // told so too, but a missed name here ends in an answer about, and then a
  // reply to, the wrong person.
  private nameHeard(ai: Interpreted, said: string): Interpreted {
    const c = ai.command;
    const asks = (['ask', 'look', 'meaning', 'shorter', 'included', 'open_current', 'mark_read', 'archive', 'trash'].includes(c.kind) && !('of' in c && c.of))
      || (c.kind === 'gist' && !c.sender);
    if (!asks || PRONOUN.test(said)) return ai;
    const spoken = new Set(said.replace(/'s\b/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !EVERYDAY.has(w)));
    // Whose it is, not merely who's in it: "Rico, what time?", "Rico's", "from
    // Rico". "Is Sam mentioned?" and "I told Sam" leave the email where it is.
    const whose = bare(said).replace(/,/g, '');
    const looked = c.kind === 'look' ? new Set(c.text.toLowerCase().split(' ')) : new Set<string>();
    const names = (w: string) => spoken.has(w) && !looked.has(w)
      && new RegExp(`(?:^(?:(?:and|so|what about|how about) )?|\\b(?:from|did|has|archive|bin|delete) )${w}(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])${w}'s(?![\\p{L}\\p{N}])`, 'u').test(whose);
    const named = this.known().filter((m) => normalize(spokenName(m.from)).split(' ').some(names));
    if (!named.length || named.some((m) => m.id === this.open?.id || differentSenders(m, named[0], ''))) return ai;
    const name = spokenName(named[0].from);
    return { ...ai, command: (c.kind === 'gist' ? { ...c, sender: name } : { ...c, of: { name, inferred: true } }) as Command };
  }

  // The words in it aren't a name or a topic but the rest of a sentence:
  // "the thing about the sublet", "her when it's due".
  private wordy(cmd: Command): boolean {
    const given = cmd.kind === 'gist' ? [cmd.sender] : cmd.kind === 'find' ? [cmd.sender, cmd.about] : cmd.kind === 'reply' || cmd.kind === 'compose' ? [cmd.to] : [];
    return given.some((w) => !!w && (w.split(' ').length > 4 || NOT_A_NAME.test(w)));
  }

  private async waitForRest(plain: string, expected: Expectation, keep: () => void): Promise<Turn> {
    const trimmed = plain.replace(DANGLING, '');
    const whole = trimmed && matchCommand(trimmed);
    if (whole && isConfident(whole)) return this.run(whole, expected);
    keep();
    this.fragment = plain;
    return { say: '' };
  }

  // Without the AI: match what can be matched. Only ever used when it gave no
  // answer, because words taken out of a sentence are easily the wrong ones.
  private async guess({ text, said, heard, plain, local, expected, choice, keep }: {
    text: string; said: string; heard: ReturnType<typeof understand>; plain: string; local: Command | null;
    expected: Expectation; choice: Choice | null; keep: () => void;
  }): Promise<Turn> {
    if (!local && (isComplaint(heard.said) || (heard.upset && !heard.said))) {
      const rest = pastComplaint(heard.said);
      const i = choice && rest ? pick(choice.options, rest) : -1;
      if (choice && i >= 0) return choice.act(choice.options[i]);
      keep();
      return this.soothe(heard.said);
    }
    const about = local ?? this.questionOf(heard.said);
    if (about && SIDE_QUESTIONS.has(about.kind)) keep();
    if (choice) {
      const answered = await this.answerChoice(choice, heard.said, local);
      if (answered) return answered;
    }
    if (about && !local) return this.run(about, expected);
    if (!local && expected === 'whose') return this.tellAbout(plain.replace(/^(?:the one )?from /, ''));
    if (!local && expected === 'topic') return this.find(undefined, plain);
    const half = !local && /\b(from|about)$/.exec(heard.said);
    if (half) {
      this.expect = half[1] === 'from' ? 'whose' : 'topic';
      return { say: half[1] === 'from' ? 'From who?' : 'About what?' };
    }

    // "Want to hear either of those?" — "David", or "the school one".
    if (!local && this.list.length && plain.split(' ').length <= 5) {
      const known = this.known();
      const named = pick(known, plain, true);
      if (named >= 0) return this.openMessage(known[named], this.list.findIndex((r) => r.id === known[named].id));
    }

    // "No, I meant the school", "…no wait, the school one", or just "the school one".
    const instead = !local && (meantInstead(heard.said) ?? (heard.restarted ? plain : plain.match(/^(?:the|that) \S.{0,30} one$/)?.[0]));
    if (instead) {
      const fixed = await this.correct(instead);
      if (fixed) return fixed;
    }

    // "Read the school one", "what about the permission form", "the rent one".
    const described = !local && describedIn(plain);
    if (described) {
      const found = await this.byDescription(described.what, described.read);
      if (found) return found;
    }

    const told = await this.tellByName(text, said);
    if (told) return told;
    if (!local && DANGLING.test(plain) && UNFINISHED_REQUEST.test(plain)) return this.waitForRest(plain, expected, keep);

    const two = !local && this.bothOf(plain);
    if (two) {
      const first = await this.run(two[0], expected);
      return this.choice || this.composer.active ? first : both(first, await this.run(two[1], this.expect));
    }
    if (local) return this.run(this.inTheirWords(local, text), expected);
    keep();
    return this.noAnswer();
  }

  // What they asked for, with the ums, the swearing and the abandoned first
  // half taken off. If they changed their mind, only the second half counts.
  private match(text: string): Command | null {
    const { said, restarted } = understand(text);
    // The "uh" in "uh huh" isn't a filler.
    const whole = matchCommand(text);
    if (whole?.kind === 'yes') return whole;
    const tidied = () => matchCommand(said) ?? matchCommand(bare(said, true)) ?? matchCommand(bare(said));
    // "um so did uh did my mom write": the ums and the stutter aren't part of a name.
    if (restarted || said !== normalize(text)) return tidied() ?? (restarted ? null : matchCommand(text));
    return matchCommand(text) ?? tidied();
  }

  // Questions and remarks that aren't commands but need no AI either.
  private questionOf(said: string): Command | null {
    if (isWrong(said)) return { kind: 'wrong' };
    if (!this.open && this.mentioned.length !== 1) return null;
    const options = eitherOr(said);
    if (options) return { kind: 'which', a: options[0], b: options[1] };
    if (TOO_LONG.test(said)) return { kind: 'shorter' };
    const text = lookFor(said);
    return text ? { kind: 'look', text } : null;
  }

  // "Archive that and read the next one." Only when both halves are plain.
  private bothOf(plain: string): [Command, Command] | null {
    const m = plain.match(/^(.+?)(?:,| and then| then| and) (.+)$/);
    const first = m && matchCommand(m[1]);
    const second = m && matchCommand(bare(m[2]));
    return first && second && QUICK.has(first.kind) && isConfident(second) && second.kind !== 'yes' && second.kind !== 'no' ? [first, second] : null;
  }

  private async act(ai: Interpreted, expected: Expectation, said: string, wanted: Choice['act'] | null = null): Promise<Turn> {
    if (ai.command.kind === 'unknown') {
      if (!ai.say || CLAIMS.test(ai.say) || ai.say === this.lastSaid) return this.miss();
      // It can't see whether there is a draft. The phone can.
      if (ABOUT_A_DRAFT.test(ai.say) && !this.composer.active && !this.composer.parkedName && !this.heldBody) return this.orientation({ kind: 'happened', sure: true, rest: '' }, this.moment()) ?? this.miss();
      if (!ai.chat) this.noteMiss();
      // Tyto has now said something else, so a later "yes" isn't about this.
      if (this.expect && NEEDS_FRESH_YES.has(this.expect)) this.expect = null;
      this.happened(`Tyto said: "${ai.say}"`);
      return { say: ai.say };
    }
    const heldBody = this.heldBody;
    // Never a gap the AI made up as something they said.
    if ('body' in ai.command && ai.command.body && madeUpGap(ai.command.body) && !madeUpGap(said)) delete ai.command.body;
    if (ai.command.kind === 'compose' && ai.command.to && !ai.command.body && heldBody) ai.command.body = heldBody;
    if (wanted && this.choice && (ABOUT_CHOICES.has(ai.command.kind) || (heldBody && asksWithoutSaying(ai.command))) && !('of' in ai.command && ai.command.of)
      && !(ai.command.kind === 'resume_draft' && this.composer.parkedName)) return this.stillWhich(this.choice, heldBody);
    const described = this.choice && await this.describedAmong(this.choice.options, ai.command);
    if (described && this.choice) {
      const { act } = this.choice;
      this.expect = null;
      this.choice = null;
      this.wanted = null;
      this.heldBody = '';
      const turn = this.describedLoosely ? after('This might be it.', await act(described)) : await act(described);
      // "Not rooster. Booster." chose the vet's, and also puts their words right.
      const not = said.match(/^(?:no )?not (?:the )?(\w{3,}) \w/)?.[1];
      if (!not || !this.composer.active || !normalize(heldBody).split(' ').includes(not)) return turn;
      const fixed = await this.composer.handle(said);
      return 'turn' in fixed ? fixed.turn : turn;
    }
    // "Go back to it", "add that I'll bring the cake", with words held for nobody
    // yet: those are what they mean.
    const goesOn = heldBody && !this.composer.parkedName && (ai.command.kind === 'resume_draft' || ai.command.kind === 'back') ? ai.command : null;
    if (goesOn && 'change' in goesOn && goesOn.change) {
      this.expect = null;
      this.choice = null;
      this.wanted = null;
      return this.reply(undefined, goesOn.change);
    }
    if (goesOn && !this.choice) {
      this.wanted = wanted;
      return (this.expect = 'whose', { say: `So far you've said: ${heldBody.replace(/[.?!]+$/, '')}. Who is it for?` });
    }
    if (!SIDE_QUESTIONS.has(ai.command.kind)) {
      this.expect = null;
      this.choice = null;
      this.wanted = null;
      this.heldBody = ai.command.kind === 'reply' ? heldBody : '';
    }
    const who = wanted && whoseIs(ai.command);
    if (who) return this.withThe(who, wanted);
    // "Archive all of these" must not quietly become the one that's open.
    const c = ai.command;
    if (SEVERAL.test(said)) {
      // Named and asked about first, so a misreading files nothing.
      if (c.kind === 'archive' || c.kind === 'trash' || c.kind === 'mark_read' || c.kind === 'mark_unread' || c.kind === 'star' || c.kind === 'unstar') return this.confirmMany(c.kind, c.of ? { from: c.of.name } : {});
    }
    let turn = await this.run(ai.command, expected, said);
    const [then] = ai.more ?? [];
    // "Archive the other one." Which one that is was worked out, so it's asked
    // about by name; and if it couldn't be, nothing happens to this one instead.
    if (then && (this.expect === 'whose' || turn.notFound)) {
      const file = then.kind === 'archive' || then.kind === 'trash' ? then.kind : null;
      this.wanted = async (m) => {
        this.enter(await this.fetch(m), this.list.findIndex((r) => r.id === m.id));
        return file ? this.confirmFirst(file) : this.run(then, null, said);
      };
      return turn;
    }
    if (ai.command.kind === 'other' && (then?.kind === 'archive' || then?.kind === 'trash') && !this.choice) return this.confirmFirst(then.kind);
    if ((ai.command.kind === 'reply' || ai.command.kind === 'compose') && SEND_LATER.test(said) && !/\bsend (?:it|that|this)\b/.test(normalize(ai.command.body ?? ''))) {
      turn = after("I can't send it later on my own. It'll wait for you.", turn);
    }
    for (const next of ai.more ?? []) {
      const evidence = ASKED_FOR[next.kind];
      // A second thing is only done if it was plainly asked for, and never
      // while a question or a draft is waiting.
      if (this.choice || this.composer.active || turn.then || (evidence && !evidence.test(said))) break;
      turn = both(turn, await this.run(next, null, said));
    }
    return turn;
  }

  // "The work one about opening up", when asked which. One of those on offer, by
  // what it says; null unless exactly one fits.
  private justSent = ''; // the last email sent, in words, until Tyto closes
  private describedLoosely = false; // chosen by words they didn't use themselves
  private async describedAmong(options: MailSummary[], cmd: Command): Promise<MailSummary | null> {
    if (options.length < 2 || (cmd.kind !== 'find' && cmd.kind !== 'gist' && cmd.kind !== 'wrong')) return null;
    const full = await Promise.all(options.map(async (m) => ({ m, body: (await this.fetch(m).catch(() => null))?.body ?? '' })));
    const { i, sure } = pickDescribed(full, cmd.kind !== 'wrong' && cmd.sender ? plainName(cmd.sender) : '', (cmd.kind === 'find' && cmd.about) || (cmd.kind === 'wrong' && cmd.instead) || '', (cmd.kind !== 'wrong' && cmd.also) || []);
    this.describedLoosely = i >= 0 && !sure;
    return i >= 0 ? options[i] : null;
  }

  // ─── What's going on ───────────────────────────────────────────────────────

  private note(kind: Happening['kind'], extra: Pick<Happening, 'who' | 'what'> = {}): void {
    this.memory.note({ kind, at: this.now, turn: this.turnCount, ...extra });
  }

  // What a remark changed is read off the state before and after it, so nothing
  // can happen without being known about, and nothing is claimed that didn't.
  // Cross, or failing again and again: one short sorry, once, and less to sit
  // through. Never in front of a draft being read back, or over silence.
  private gently(turn: Turn): Turn {
    const temper = temperOf(this.remarks, this.now);
    if (temper.mood !== 'strained' || !turn.say || turn.onSpoken || this.composer.active) return turn;
    const say = eased(turn.say, temper);
    return say === turn.say && !temper.owed ? turn : { ...turn, say: temper.owed && !/\b(?:sorry|my fault|on me)\b/i.test(say) ? `Sorry about that. ${say}` : say };
  }

  private standing() {
    return {
      open: this.open?.id ?? '', list: this.list, action: this.lastAction,
      drafting: this.composer.active, to: this.composer.draftName, words: this.composer.words, parked: this.composer.parkedCount, parkedName: this.composer.parkedName ?? '',
    };
  }

  private noteWhatChanged(before: ReturnType<Assistant['standing']>, text: string): void {
    const after = this.standing();
    if (this.justMissed) this.note('not_understood');
    if (after.list !== before.list) this.note(after.list.length ? 'listed' : 'found_none');
    if (after.open && after.open !== before.open && this.open) this.note('opened', { who: spokenName(this.open.from) });
    if (after.action && after.action !== before.action && !(before.action && after.action.kind === before.action.kind && after.action.refs.length < before.action.refs.length)) {
      const { kind, whose } = after.action;
      this.note(kind === 'archive' ? 'archived' : kind === 'trash' ? 'trashed' : 'marked', { who: whose });
    }
    if (after.parked > before.parked) this.note('draft_kept', { who: after.parkedName });
    if (after.drafting && !before.drafting) this.note(after.parked < before.parked || (after.words && this.composer.wasThrown) ? 'draft_back' : 'draft_started', { who: after.to });
    else if (after.drafting && before.words && after.words !== before.words) this.note('draft_changed', { who: after.to, what: normalize(text) });
    else if (after.drafting && before.to && after.to && after.to !== before.to) this.note('draft_changed', { who: after.to, what: normalize(text) });
    else if (after.drafting && this.justMissed && before.words) this.note('draft_unchanged', { who: after.to });
    else if (before.drafting && !after.drafting && !before.words && after.parked <= before.parked) this.note('draft_dropped', { who: before.to, what: NOTHING_WRITTEN });
    else if (before.drafting && !after.drafting && before.words && after.parked <= before.parked && !this.memory.history.some((h) => h.kind === 'sent' && h.turn === this.turnCount)) this.note('draft_dropped', { who: before.to });
  }

  // Everything Tyto truthfully knows about where they are.
  moment(): Moment {
    const draft = this.composer.view();
    const sure = !!this.expect && NEEDS_FRESH_YES.has(this.expect);
    const one = !this.open && this.mentioned.length === 1 ? this.summaryOf(this.mentioned[0]) : null;
    const about = this.open ?? one;
    const doing: Doing = this.sendInFlight || this.composer.sending ? 'sending'
      : draft ? draft.stage
        : this.choice ? 'choosing'
          : sure ? 'confirming'
            : about ? 'message'
              : this.list.length || this.mentioned.length ? 'list' : 'nothing';
    const asked = /[^.?!]*\?\s*$/.exec(this.lastSaid)?.[0].trim() ?? '';
    const pending = this.unresolvedPendingSend;
    return {
      now: this.now,
      turn: this.turnCount,
      doing,
      message: about ? {
        who: spokenName(about.from),
        subject: shortSubject(about.subject),
        moreToHear: !!this.open && (this.openUnheard || this.openInterrupted || this.gistOf === this.open.id || this.partIndex < this.parts.length - 1),
      } : null,
      draft: draft ? { to: this.composer.draftName, isReply: draft.isReply, words: this.composer.words, mayHaveGone: draft.duplicateRisk }
        : this.heldBody ? { to: '', isReply: true, words: this.heldBody, mayHaveGone: false } : null,
      parked: this.composer.parkedName ?? '',
      question: this.choice ? whichQuestion(this.choice.options) : sure ? this.vital.say : draft?.stage === 'recipient' ? 'Who should it go to?' : this.expect ? asked : '',
      options: this.choice ? this.choice.options.map((m) => spokenName(m.from)) : this.composer.choices.map((p) => p.name || p.email),
      last: this.memory.last,
      history: this.memory.history,
      send: this.memory.send ?? (pending ? { kind: 'send_unsure', at: pending.startedAt, turn: -1 } : null),
      lastSaid: this.lastSaid,
      heardAll: this.spokenToEnd,
      lastAsked: [...this.remarks].reverse().find((r) => r.understood)?.said ?? '',
      misses: Math.max(this.misses, this.draftMisses),
      voiceOver: this.voiceOver,
      isNew: this.isNew,
    };
  }

  // "Where am I?", "did that work?", "are you listening?": answered from what
  // Tyto knows, with the draft, the question and the place all left as they were.
  private async whatsGoingOn(text: string, said: string, meta?: InputMeta): Promise<Turn | null> {
    const before = this.maybeForThem;
    this.maybeForThem = '';
    if (before && this.composer.stage === 'dictating' && FOR_THEM.test(said)) return this.route(before, { ...meta, forThem: true });
    if (meta?.forThem) return null;
    const m = this.moment();
    const ask = orientAsked(said, m.doing);
    if (!ask) return this.didYou(said, m);
    // "Did he get it?" may be about their email's own news, not about sending.
    this.asksAboutReceipt = ask.kind === 'sent' && /\b(?:get|got|received?|has) (?:it|that|this|my)\b/.test(said);
    if (this.asksAboutReceipt && !this.composer.active && !m.send && !this.heldBody) return null;
    const known = this.checkable(ask, m);
    if (known) return known;
    const answer = this.orientation(ask, m);
    if (!answer) return null;
    if (ask.rest) {
      const turn = await this.route(ask.rest, meta);
      // Doing what they asked is the best proof of having listened.
      return ask.kind === 'listening' || !turn.say ? turn : after(answer.say, turn);
    }
    if (!ask.sure && m.doing === 'dictating') {
      this.maybeForThem = text;
      return { ...answer, say: `${answer.say} If that was for ${m.draft?.to || 'them'}, say "write that".` };
    }
    return answer;
  }

  // "Have I left anything half done?": every draft there is, and nothing opened.
  private leftUndone(said: string): Turn | null {
    if (!/\b(?:half (?:done|finished|written)|unfinished|still (?:hanging|unsent|to send))\b|\b(?:any|my) (?:\w+ )?drafts (?:left|waiting|open|still)\b/.test(said)
      || !/^(?:(?:um|uh|so|and|ok|okay|wait|right|now|oh) )*(?:have|did|do|is|are|was|were|any|anything|what|what's)\b/.test(said)) return null;
    const { parkedName, thrownName } = this.composer;
    if (parkedName) return { say: `Your draft to ${parkedName}. It's kept, not sent.`, keptDraft: true };
    return { say: thrownName ? `No. You threw away the one to ${thrownName}. Undo if you want it back.` : 'No, nothing half written.' };
  }

  // "Did you delete it?" gets a yes or no about that, not about the last thing.
  private didYou(said: string, m: Moment): Turn | null {
    const asked = said.match(/^(?:(?:wait|so|um|uh|er|sorry|oh|hang on|and) )*(?:(?:did|have) you|(?:is|has|was) (?:it|that)(?: been)?|did (?:it|that) get) (?:just |already |actually )?(delete|deleted|bin|binned|trash|trashed|throw away|thrown away|archive|archived)(?: (?:it|that|this|(?:the|that|my) (?:e-?mail|message|one)))?(?: (?:then|now|yet|or not))?$/);
    if (!asked || (m.doing === 'dictating' && !/\byou\b/.test(said))) return null;
    const kind = /^arch/.test(asked[1]) ? 'archived' : 'trashed';
    const done = [...m.history].reverse().find((h) => h.kind === kind || h.kind === 'undone');
    if (done?.kind === kind) return { say: `Yes. ${kind === 'archived' ? 'I archived' : 'I moved'} ${done.who || 'it'}${kind === 'archived' ? '' : ' to the trash'}. Say "undo" to bring it back.` };
    this.composer.questionAnswered();
    if (m.doing === 'confirming') return { say: `Not yet. ${this.vital.say || m.question}` };
    return { say: done ? "No, it's back where it was." : `No, I haven't ${kind === 'archived' ? 'archived' : 'deleted'} anything.` };
  }

  // Whether something went can be looked up when it isn't known, and a draft is
  // read back rather than described.
  private checkable(ask: OrientAsk, m: Moment): Promise<Turn> | Turn | null {
    const unsure = m.draft?.mayHaveGone || m.send?.kind === 'send_unsure';
    if (ask.kind === 'sent' && !this.composer.active && (this.heldBody || (this.asksAboutReceipt && !m.send))) return null;
    if (ask.kind === 'sent' || (ask.kind === 'worked' && unsure && (!m.last || m.last.kind === 'send_unsure'))) {
      if (this.composer.active) return unsure ? this.checkSent(this.composer.unconfirmed?.draft, this.composer.unconfirmed?.identifiers) : null;
      // With a draft set aside and nothing sent since opening, "did it go?" means
      // that one. An older email in Sent would be heard as yes.
      if (unsure || (!m.send && !(m.parked && !this.justSent))) return this.checkSent();
    }
    return ask.kind === 'saying' && (m.doing === 'review' || m.doing === 'ready') ? this.composer.resumePrompt() : null;
  }

  private orientation(ask: OrientAsk, m: Moment): Turn | null {
    const say = orient(ask.kind, m, ask.lost);
    if (!say) return null;
    this.composer.questionAnswered();
    // A question that would do something lasting has to be the last thing heard.
    const vital = m.doing === 'confirming' && this.vital.say && !say.includes(this.vital.say) ? ` ${this.vital.say}` : '';
    return { say: `${say}${vital}`, ...(!vital && m.parked && say === setAsideNotSent(m.parked) ? { keptDraft: true } : {}), ...(m.doing === 'dictating' ? { listen: 'dictation' as const } : m.doing === 'nothing' ? {} : { listen: 'decision' as const }) };
  }

  // Tyto got one thing wrong. Only that thing is put right; the draft, the
  // question and everything they've already said stay as they are.
  private async mended(text: string, said: string, meta?: InputMeta): Promise<Turn | null> {
    const wrong = this.mending;
    this.mending = '';
    // "I heard: call dawn about supper. Which bit is wrong?" "Don."
    if (wrong && !this.composer.active && said.split(' ').length <= 2 && !this.match(text)) {
      const old = closestWord(wrong, said);
      if (old) return this.route(wrong.replace(old, said), { ...meta, mended: true });
    }
    const m = this.moment();
    if (!this.composer.active && m.parked && m.history.some((h) => h.kind === 'draft_kept' && m.turn - h.turn <= 3) && BACK_TO_IT.test(said)) return this.composer.unpark();
    const figure = m.doing === 'review' || m.doing === 'ready' ? said.match(FIGURE)?.[1] : null;
    if (figure) {
      const old = figureMeant(m.draft?.words ?? '', figure);
      if (old === null) return this.composer.askWhichBit(`Okay, ${figure}. Which part should that be?`);
      if (old) {
        const outcome = await this.composer.handle(`change ${old} to ${figure}`, meta);
        if ('turn' in outcome) return outcome.turn;
      }
    }
    // Not email number one.
    if ((m.doing === 'review' || m.doing === 'ready') && /^(?:no|nope) one$/.test(said)) return this.composer.askWhichBit('Okay. Which part should change?');
    const asked = repairAsked(text, m);
    return asked ? this.repair(asked, m, meta) : null;
  }

  private async repair(asked: Repair, m: Moment, meta?: InputMeta): Promise<Turn | null> {
    const before = this.remarks[this.remarks.length - 1]?.said ?? '';
    const drafting = this.composer.active;
    const justChanged = m.last?.kind === 'draft_changed' && m.last.turn === this.turnCount - 1;
    const undone = async () => {
      const outcome = await this.composer.handle('undo', meta);
      return 'turn' in outcome ? outcome.turn : null;
    };
    switch (asked.kind) {
      case 'not_for_you':
      case 'for_you': {
        const forTyto = asked.kind === 'for_you';
        // "Yes", said to somebody else, must not answer this.
        if (!drafting) return { say: m.doing === 'confirming' ? this.vital.say || m.question : '' };
        if (this.composer.stage === 'recipient') return { say: forTyto ? 'Okay. Who should it go to?' : '' };
        if (justChanged) return undone();
        const out = this.composer.takeBack(before, forTyto);
        if (out) return out;
        return forTyto ? this.composer.askWhichBit('Okay. Which words should come out?') : this.composer.interrupted();
      }
      case 'heard_wrong': {
        // A question is waiting: that is what to go back to.
        if (this.choice || (this.expect && NEEDS_FRESH_YES.has(this.expect))) return null;
        if (drafting) return this.composer.stage === 'recipient' ? null : justChanged || this.composer.stage === 'review' ? this.composer.askWhichBit(heardAs(m)) : { say: heardAs(m), listen: 'dictation' };
        if (!before) return null;
        this.mending = before;
        return { say: heardAs({ ...m, last: null, lastAsked: before }) };
      }
      case 'did_wrong':
        if (!drafting) return this.composer.parkedName || this.acted.turn === this.turnCount - 1 || this.open || this.mentioned.length ? this.wrong() : null;
        if (this.composer.stage !== 'review' || /\b(?:one|person|e-?mail)\b/.test(this.heardNow)) return null;
        return justChanged ? undone() : this.composer.askWhichBit('Okay. Which part should change?');
      case 'swap': {
        // In a draft the editor does this already. Outside one, it's their last
        // request that had the wrong word in it.
        if (drafting || this.choice) return null;
        const again = applySwap(before, asked);
        return again && again !== before && this.acted.turn !== this.turnCount - 1 ? this.route(again, { ...meta, mended: true }) : null;
      }
      case 'instead':
        return drafting || this.choice || this.expect === 'whose' || this.expect === 'topic' ? null : this.correct(asked.words);
    }
  }

  // A line the loop said for itself, so "what did you say?" repeats that one.
  onOwnLine(say: string): void {
    this.lastSaid = say;
    this.saidKept = false;
  }

  // The last line was spoken to its end, or it wasn't.
  onSpoken(outcome: 'done' | string): void {
    this.spokenToEnd = outcome === 'done';
  }

  // ─── Getting it wrong ──────────────────────────────────────────────────────

  // "Read it to me" while Tyto is still asking who it's for: what they've said
  // so far, and the question with more to go on. Nothing they dictated is lost.
  private stillWhich(choice: Choice, dictated: string): Turn {
    const which = this.which(choice.options);
    return { say: dictated ? `So far you've said: ${dictated.replace(/[.?!]+$/, '')}. ${which}` : which };
  }

  private noteMiss(): void {
    this.misses += 1;
    this.justMissed = true;
  }

  private happened(what: string | undefined): void {
    if (what) this.journal = [...this.journal, what].slice(-10);
  }

  // They were heard; it's Tyto that couldn't work it out. Never "I missed that",
  // which sends people back to repeating themselves louder.
  private noAnswer(): Turn {
    if (this.choice) return this.miss();
    this.noteMiss();
    return { say: this.misses > 1
      ? "Still can't. It may be the connection. \"What's new\" works without it."
      : "I heard you, but I couldn't work that out. Nothing's changed. Once more?" };
  }

  // Asks only about what's missing, and differently each time.
  private miss(): Turn {
    this.noteMiss();
    const n = (this.misses - 1) % 3;
    if (this.choice) {
      const { options } = this.choice;
      const label = (m: MailSummary) => `${spokenName(m.from)}${about(m) ? `, about ${about(m)}` : ''}`;
      return { say: [
        `Sorry, I missed that. ${whichQuestion(options)}`,
        `Still not getting it. ${options.map((m, i) => `${NUMBERS[i]} is ${label(m)}`).join('. ')}. Which number?`,
        `Sorry, missed it again. One word from the subject will do: ${options.map((m) => about(m) || spokenName(m.from)).join(', or ')}?`,
      ][n] };
    }
    if (this.expect && this.vital.expect === this.expect) return { say: `Sorry, I missed that. ${this.vital.say}` };
    // Less to do each time, never a list of what Tyto can do.
    return { say: n === 0 ? 'Sorry, I missed that.' : n === 1 ? `Still not following. ${easierWay(2, this.moment())}` : easierWay(3, this.moment()) };
  }

  private soothe(said: string): Turn {
    if (WANTS_LESS_TALK.test(said)) return { say: this.vary('Fair. Less talk.', 'Okay.') };
    if (this.choice) return { say: `Sorry, my fault. ${whichQuestion(this.choice.options)}` };
    return { say: this.vary("Sorry, that's on me. Go ahead.", "You're right, sorry. I'm listening.") };
  }

  // "Not that one." Puts back what was just done, or moves to the other
  // candidate; asks only if there's a real choice.
  private async wrong(): Promise<Turn> {
    if (this.acted.turn === this.turnCount - 1 && this.lastAction) {
      const turn = await this.undo();
      return this.lastAction ? after('Sorry.', turn) : { say: "Sorry. It's back in your inbox." };
    }
    const current = this.open?.id;
    const pool = this.rivals.length ? this.rivals : this.mentioned.map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
    const others = pool.filter((m) => m.id !== current);
    if (others.length === 1) return this.redo(others[0]);
    if (others.length > 1) return this.askWhich(others, (m) => this.redo(m));
    this.expect = 'whose';
    return { say: 'Sorry. Whose email did you want?' };
  }

  // The same request, for a different email.
  private async redo(m: MailSummary): Promise<Turn> {
    const index = this.list.findIndex((r) => r.id === m.id);
    if (this.lastAct === 'open') return this.openMessage(m, index);
    const message = await this.fetch(m);
    this.enter(message, index);
    return this.tellGist(note(message));
  }

  // An email picked out by what it is rather than who sent it: someone in the
  // list, a sender's name, or else words in it. Null when nothing fits, so the
  // sentence can still go elsewhere.
  private async byDescription(what: string, read: boolean): Promise<Turn | null> {
    const act = async (m: MailSummary): Promise<Turn> => {
      const index = this.list.findIndex((r) => r.id === m.id);
      if (read) return this.openMessage(m, index);
      const message = await this.fetch(m);
      this.enter(message, index);
      return this.tellGist(note(message));
    };
    const known = this.known();
    const i = pick(known, what);
    if (i >= 0) return act(known[i]);
    if (what.split(' ').length <= 3) {
      const bySender = await this.bySender(what, act, true);
      if (bySender) return bySender;
    }
    const refs = await this.deps.mail.search(`${what} {in:inbox -in:sent} -in:chats`, 5);
    if (!refs.length) return null;
    const found = await this.deps.mail.summaries(refs);
    return found.length ? act(found[0]) : null;
  }

  // "No, I meant the school." Only the part they corrected changes.
  private async correct(instead: string): Promise<Turn | null> {
    const cmd = matchCommand(instead);
    if (cmd && isConfident(cmd) && !['yes', 'no', 'thanks', 'repeat'].includes(cmd.kind)) return this.run(cmd, null);
    const topic = instead.match(/^(?:the )?(?:one|email|message) (?:about|with) (?:the |my )?(.+)$/)?.[1];
    if (topic) {
      const found = await this.byDescription(topic, true);
      if (found) return found;
    }
    if (!this.open && !this.mentioned.length && !this.list.length) return null;
    const known = this.known();
    const i = pick(known, instead);
    if (i >= 0) return this.redo(known[i]);
    return instead.split(' ').length <= 3 ? this.bySender(instead.replace(/^the /, '').replace(/ (?:one|email)$/, ''), (m) => this.redo(m)) : null;
  }

  private async tellAbout(who: string): Promise<Turn> {
    const known = this.known();
    const i = pick(known, who, true);
    return i >= 0 ? this.redo(known[i]) : this.gist(who.replace(/^the /, ''));
  }

  // ─── Answers from the email itself, worked out on the phone ────────────────

  // The conversation it belongs to, newest first.
  private async conversationOf(m: MailMessage): Promise<MailMessage[]> {
    const all = await this.deps.mail.thread?.(m.threadId).catch(() => []) ?? [];
    return all.length ? all : [m];
  }

  // "Was it three or four?" The newest message that says one and not the other
  // wins, and the change is mentioned. If one message says both, quote it.
  private async between({ message }: Noted, a: string, b: string): Promise<Turn> {
    const thread = await this.conversationOf(message);
    for (const [i, m] of thread.entries()) {
      const lines = sentencesOf(m.body);
      const hits = [a, b].map((w) => lines.filter((s) => mentions(s, w)));
      if (!hits[0].length && !hits[1].length) continue;
      if (hits[0].length && hits[1].length) return { say: `${spokenName(m.from)} wrote: “${clip([...new Set([...hits[0], ...hits[1]])].join(' ')).text}”` };
      const [is, was] = hits[0].length ? [a, b] : [b, a];
      const before = thread.slice(i + 1).some((old) => sentencesOf(old.body).some((s) => mentions(s, was)));
      const quote = clip((hits[0].length ? hits[0] : hits[1])[0]).text;
      return { say: `${is.charAt(0).toUpperCase()}${is.slice(1)}. ${before ? `It was ${was} in the earlier email.` : `“${quote}”`}` };
    }
    return { say: `${spokenName(message.from)} doesn't mention either.` };
  }

  // What the email says about something. Quoted, never worked out.
  private lookUp({ message }: Noted, text: string, also: string[] = []): Turn {
    const words = text.split(' ').filter((w) => w.length > 2);
    const all = sentencesOf(message.body);
    const lines = all.filter((s) => words.length > 0 && words.every((w) => mentions(s, w)));
    const quote = (found: string[]) => `“${clip(found.slice(0, 2).join(' ')).text}”`;
    // "How much?" wants the line with the figure, not a yes.
    const open = /\b(?:how|what|where|which|who|when|why)\b/.test(this.heardNow);
    if (lines.length) return { say: open ? quote(lines) : `Yes. ${quote(lines)}` };
    const hints = [...words, ...also];
    // "Which was the morning one?", when the email says "9am".
    const part = this.heardNow.match(/\b(morning|afternoon|evening)\b/)?.[1];
    const hours = part && (part === 'morning' ? /\b\d{1,2}(?:[:.]\d\d)?\s?a\.?m\b/i : part === 'afternoon' ? /\b(?:12|[1-5])(?:[:.]\d\d)?\s?p\.?m\b/i : /\b(?:[5-9]|1[01])(?:[:.]\d\d)?\s?p\.?m\b/i);
    const then = hours ? all.filter((s) => hours.test(s)) : [];
    if (then.length) return { say: quote(then) };
    const money = /\b(?:how much(?! (?:time|longer|notice))|price|cost|fee|total)\b/.test(this.heardNow);
    const sums = new Set(detailsIn(message, this.now).filter((d) => d.kind === 'amount').map((d) => d.sentence));
    const near = all.map((s) => ({ s, hits: hints.filter((w) => mentions(s, w)).length + ((money ? sums.has(s) : /\bhow (?:many|long|late)\b/.test(this.heardNow) && /\d/.test(s)) ? 1 : 0) }));
    const best = Math.max(0, ...near.map((x) => x.hits));
    // "Where exactly is it?": the line with the address, not one that merely
    // shares a word with the question.
    if (/^(?:(?:and|so|but|ok|okay|before that|wait|hang on) )*(?:where|what(?:'s| is) the address)\b/.test(this.heardNow)) {
      const places = [...new Set(detailsIn(message, this.now).filter((d) => d.kind === 'place').map((d) => d.sentence))];
      if (places.length === 1 && !near.some((x) => x.hits === best && x.s === places[0])) return { say: quote(places) };
    }
    if (best && (also.length || open)) return { say: quote(near.filter((x) => x.hits === best).map((x) => x.s)) };
    // "What time?", "how much?": the one sentence that has such a thing in it.
    const kind = /\bwhat time\b/.test(this.heardNow) ? 'time' : /\b(?:how much|price|cost)\b/.test(this.heardNow) ? 'amount' : /\b(?:where|address)\b/.test(this.heardNow) ? 'place' : /\b(?:phone |his |her |their )number\b/.test(this.heardNow) ? 'number' : null;
    const having = kind ? [...new Set(detailsIn(message, this.now).filter((d) => d.kind === kind).map((d) => d.sentence))] : [];
    if (having.length && having.length <= 2) return { say: quote(having) };
    // The answer can be there in other words ("with me, Jess and a greyhound"
    // for who lives there), so don't say it isn't.
    if (/\b(?:who|why|how)\b/.test(this.heardNow)) return { say: `I don't see that in ${spokenName(message.from)}'s email, but I could be missing it. Say "read it" to hear it all.` };
    return { say: `I don't see ${open ? 'that' : text} in ${spokenName(message.from)}'s email.` };
  }

  // Asked about something the email being discussed doesn't mention, while one
  // other they've heard does: that is the one they mean, and it is named.
  // Only when exactly one fits. A likely answer from the wrong email is worse
  // than none.
  private async lookInTheRightOne(text: string, also?: string[]): Promise<Turn> {
    // "What address did the parcel one come from?" is about who sent it.
    if (/\b(?:what|which|whose) (?:e-?mail )?address\b.*\b(?:from|sen[dt])\b/.test(this.heardNow)) {
      const which = this.heardNow.match(/\b(?:the|that) (.+?) (?:one|e-?mail|message)\b/)?.[1];
      const said = which ? pick(this.known(), which) : -1;
      return said >= 0 ? this.sayWho(await this.fetch(this.known()[said])) : this.withFocus(async (n) => this.sayWho(n.message));
    }
    const words = text.toLowerCase().split(' ').filter((w) => w.length > 3 && !/^(?:what|when|where|time|much|many|that|this|they|said|have|does)$/.test(w));
    if (!words.length) return this.withFocus(async (n) => this.lookUp(n, text, also));
    const says = (m: MailMessage) => sentencesOf(m.body).filter((s) => words.every((w) => mentions(s, w)));
    const heard = [this.open, ...this.known().map((m) => this.cache.get(m.id))].filter((m): m is MailMessage => !!m);
    const having = heard.filter((m, i) => heard.findIndex((o) => o.id === m.id) === i && says(m).length);
    const [only] = having;
    if (having.length !== 1 || only.id === this.open?.id || (this.composer.active && this.replyingTo?.id !== only.id)) {
      return this.withFocus(async (n) => this.lookUp(n, text, also));
    }
    this.enter(only, this.list.findIndex((r) => r.id === only.id));
    return { say: `${spokenName(only.from)} wrote: “${clip(says(only).slice(0, 2).join(' ')).text}”` };
  }

  private sayWho(m: MailMessage): Turn {
    return { say: this.answerAbout(note(m), 'who') };
  }

  private inBrief(n: Noted): Turn {
    const [top] = n.digest.points;
    if (top) return { say: pointLine(n, top, this.now, false) };
    const point = n.digest.sentences[0];
    return point ? { say: `“${clip(point).text}”` } : { say: "There's nothing in it to read." };
  }

  // Keep the capitals and punctuation of a message they spoke.
  private inTheirWords(cmd: Command, text: string): Command {
    return (cmd.kind === 'reply' || cmd.kind === 'reply_all' || cmd.kind === 'compose') && cmd.body ? { ...cmd, body: asSpoken(text, cmd.body) } : cmd;
  }

  // "Tell David three's fine", when David is someone whose email is being
  // discussed: a reply to that email. Any other name is left to the AI.
  private async tellByName(text: string, said: string): Promise<Turn | null> {
    const m = said.match(/^(?:(?:ok|okay|please|can you|could you|just) )*(?:tell|let) (\S+) (?:know )?(?:that )?(.+)$/);
    if (!m || /^(?:him|her|them|me|you|it|everyone)$/.test(m[1])) return null;
    // "Tell Sarah Jones I'm coming": the surname is part of who, not of what.
    const [surname, ...after] = m[2].split(' ');
    const isTheirs = (full: string) => normalize(full).split(' ').slice(1).includes(surname) && normalize(full).split(' ')[0] === m[1];
    const contacts = await this.deps.contacts.find(m[1]).catch(() => []);
    if (after.length && (this.known().some((x) => isTheirs(spokenName(x.from))) || contacts.some((c) => isTheirs(c.name)))) {
      const body = after.join(' ').replace(/^(?:know )?(?:that )?/, '');
      return this.reply(`${m[1]} ${surname}`, asSpoken(text, body));
    }
    const known = this.known().filter((x) => isFrom(x, m[1]));
    // Not heard about yet, but someone they write to: "tell Alex I'm not
    // coming" works before the inbox has been read. reply() finds Alex's
    // latest email, or starts a new one if there is none.
    if (!known.length && !contacts.length) return null;
    return this.reply(m[1], asSpoken(text, m[2]));
  }

  // "Read Owen", "what's Alfie said", "bin the gym one": done here once the
  // name turns out to be somebody's who has written. Null leaves it to the AI.
  private async aboutSomeone(text: string, said: string): Promise<Turn | null> {
    const asked = namedRequest(bare(said, true)) ?? namedRequest(bare(said));
    if (!asked) return null;
    // "Read Toms": a recognizer leaves out the apostrophe. Their name as it was
    // said is tried first, so James stays James.
    const whole = await this.aboutNamed(text, asked);
    return whole || asked.act === 'reply' || !/[a-z]{3}s$/.test(asked.name) ? whole : this.aboutNamed(text, { ...asked, name: asked.name.slice(0, -1) });
  }

  private async aboutNamed(text: string, asked: NamedRequest): Promise<Turn | null> {
    const { act, name } = asked;
    // Their name, not a word in an address: "read gmail" isn't somebody.
    const theirs = (m: MailSummary) => !!m.from && isFrom({ ...m, from: { ...m.from, email: '' } }, name);
    const written = async () => {
      const refs = await this.deps.mail.search(`from:${/\s/.test(name) ? `"${name}"` : name} in:inbox -in:sent`, 5);
      return refs.length > 0 && (await this.deps.mail.summaries(refs)).some(theirs);
    };
    const known = this.known();
    const one = pickExactly(known, name);
    if (!known.some(theirs)) {
      const filing = act === 'archive' || act === 'trash';
      // Filing something Tyto hasn't mentioned isn't for a guess at a word.
      if (one < 0 && (filing || !(await written().catch(() => false)))) return null;
      // "Owen's party" is from Sue. If Owen has written as well, it's not certain.
      if (one >= 0 && !filing && (await written().catch(() => true))) return null;
    }
    // Several emails or people fit, or it's what the email is called.
    if ((act === 'archive' || act === 'trash') && one < 0) return null;
    if (act === 'reply') return known.some(theirs) || one < 0 ? this.run({ kind: 'reply', to: name, body: asSpoken(text, asked.body) }, null) : null;
    if (act === 'archive' || act === 'trash') return this.run({ kind: act, of: { name } }, null);
    if (act === 'tell') return this.run({ kind: 'gist', sender: name }, null);
    if (one >= 0) {
      this.happened(HAPPENED.find);
      this.lastAct = 'open';
      return this.openMessage(known[one], this.list.findIndex((r) => r.id === known[one].id));
    }
    return this.run({ kind: 'find', sender: name }, null);
  }

  // The rest of what needs no AI: answering the open email, asking when, where
  // or how much of it when it plainly says, what's new, and whether it went.
  private settled(text: string, said: string): Promise<Turn> | null {
    if (asksWhatsNew(said)) return this.run({ kind: 'check_inbox' }, null);
    if (DID_IT_GO.test(said) && this.justSent) return this.run({ kind: 'check_sent' }, null);
    const open = this.open;
    if (!open) return null;
    const body = replyIn(said);
    if (body) return this.run({ kind: 'reply', body: asSpoken(text, body) }, null);
    // Somebody else they've heard about, by name, is another email's question.
    const asked = askedOf(said, open, this.now);
    if (!asked || this.known().some((m) => m.id !== open.id && said.split(' ').some((w) => w.length > 2 && !EVERYDAY.has(w) && isFrom(m, w)))) return null;
    if (asked.kind === 'when') return this.run({ kind: 'ask', aspect: 'when', ...(asked.about ? { about: asked.about } : {}) }, null);
    const also = asked.kind === 'amount' ? ['price', 'cost', 'total', 'amount', '£', '$'] : ['address', 'at'];
    return Promise.resolve(this.lookUp(note(open), asked.about || (asked.kind === 'amount' ? 'price' : 'address'), also));
  }

  // ─── Never trapped in a draft ──────────────────────────────────────────────

  // Remembers what the draft last said, and how many turns in a row went nowhere.
  private noteDraftTurn(turn: Turn, missed: boolean): Turn {
    this.draftMisses = missed ? this.draftMisses + 1 : 0;
    if (!missed) this.offeredLeave = false;
    this.lastDraftSay = turn.say;
    return turn;
  }

  // "Which David?" "The site one": the one whose email is about the site.
  private async personByTheirEmail(said: string): Promise<Turn | null> {
    const people = this.composer.choices;
    const words = bare(said).split(' ').filter((w) => !/^(?:the|one|a|an|from|about|who|that|with|email|emailed|wrote|guy|man|woman|person|it's|its|he|she|him|her|is|of|in|on|my|other|another|no|not|neither|either|both|any|yes|please)$/.test(w));
    if (people.length < 2 || !words.length || words.length > 3) return null;
    const hits = await Promise.all(people.map((p) => this.deps.mail.search(`from:${p.email} ${words.join(' ')}`, 1).then((r) => r.length > 0).catch(() => false)));
    return hits.filter(Boolean).length === 1 ? this.composer.choose(people[hits.indexOf(true)]) : null;
  }

  // Set the draft aside for what they asked about instead.
  private setAside(turn: () => Promise<Turn>): Promise<Turn> {
    const name = this.composer.draftName;
    this.setAsideFor = this.composer.isReply ? this.replyingTo : null;
    this.composer.park();
    this.parkedAt = this.turnCount;
    // Tapped over before that was said: said with the next answer instead.
    if (name) this.signal?.addEventListener('abort', () => { this.lateNews = `I've kept your draft to ${name}.`; }, { once: true });
    return turn().then((t) => this.composer.dropTwin() ? after("That's who it's going to.", t) : after(name ? `I'll keep your draft to ${name}.` : "I'll keep that email for later.", t));
  }

  // Two misses: offer the way out. More: set the draft aside and give them
  // back control. Null while it's still worth another try.
  private stuckInDraft(): Turn | null {
    const misses = this.draftMisses + 1;
    if (misses < 2) return null;
    if (!this.offeredLeave) {
      this.offeredLeave = true;
      this.draftMisses = misses;
      this.expect = 'leave_draft';
      this.lastDraftSay = '';
      const unsent = this.composer.stage === 'review' && !this.composer.hasDuplicateRisk ? 'Not sent. ' : '';
      return { say: `${unsent}Shall we leave this one for now? I'll keep your draft.` };
    }
    this.expect = null;
    return this.leaveDraft("I'm not following, so I've stepped out of the draft.");
  }

  // Sets the draft aside, kept, and hands control back.
  private leaveDraft(lead = 'Okay.'): Turn {
    const worth = !!this.composer.draftName;
    const name = this.composer.draftName;
    this.composer.invalidateReview();
    this.draftMisses = 0;
    this.offeredLeave = false;
    this.lastDraftSay = '';
    if (!worth) {
      this.composer.cancel();
      return { say: lead === 'Okay.' ? "Okay, I've stepped out of that email." : lead };
    }
    this.composer.park();
    return { say: `${lead} I've kept your draft to ${name || 'them'}. Say "my draft" to go back to it.`, keptDraft: true };
  }

  private draftStillHere(): string {
    const name = this.composer.draftName;
    return this.composer.active ? ` Your draft${name ? ` to ${name}` : ''} is still here.` : '';
  }

  // What has to work in every state of a draft: data deletion, signing out,
  // privacy, subscription, leaving, and answers to those questions.
  private async globalInDraft(text: string): Promise<Turn | null> {
    const expected = this.expect;
    if (expected === 'delete_data' || expected === 'sign_out' || expected === 'leave_draft') {
      this.expect = null;
      const yes = isPlainYes(text) || (expected !== 'delete_data' && matchCommand(text)?.kind === 'yes');
      if (expected === 'delete_data') {
        if (yes) return this.yes('delete_data');
        if (this.globalKind(text) === 'delete_data') {
          // Asked again: they want it, so say plainly how to confirm.
          this.expect = 'delete_data';
          const a = "I'm ready to erase it all. To confirm, say yes. Anything else keeps everything.";
          const b = 'Nothing is erased until you say yes. Say yes to erase it, or anything else to keep it.';
          return { say: this.lastDraftSay === a ? b : a };
        }
        if (!isLeaveDraft(text) && !this.globalKind(text)) {
          return { say: `Okay, nothing was deleted.${this.draftStillHere()}` };
        }
      } else if (expected === 'sign_out') {
        if (yes) return this.run({ kind: 'sign_out' }, 'sign_out');
        if (!isLeaveDraft(text) && !this.globalKind(text)) return { say: `Okay, you're still signed in.${this.draftStillHere()}` };
      } else {
        if (yes || isLeaveDraft(text)) return this.leaveDraft();
        if (matchCommand(text)?.kind === 'no') {
          this.draftMisses = 0;
          return this.composer.resumePrompt() ?? { say: 'Okay.' };
        }
      }
    }
    if (isLeaveDraft(text) && !(isBareBack(text) && this.composer.canGoBack)) {
      const toInbox = /\b(?:inbox|e-?mails?|mail)\b/.test(core(text));
      const left = this.leaveDraft();
      if (!toInbox) return left;
      const inbox = await this.checkInbox();
      return { ...inbox, say: `${left.say} ${inbox.say}` };
    }
    // "A bit slower" could be part of an email being dictated; not otherwise.
    const own = this.composer.stage !== 'dictating' && !this.composer.owns(normalize(text)) ? this.match(text) : null;
    if (own && ABOUT_TYTO.has(own.kind)) return this.run(own, null);
    const kind = this.globalKind(text);
    if (!kind) return null;
    const turn = await this.run({ kind } as Command, null);
    if (kind === 'delete_data' || kind === 'sign_out') return turn;
    return turn.then === 'end' ? turn : { ...turn, say: `${turn.say}${this.draftStillHere()}` };
  }

  private globalKind(text: string): 'delete_data' | 'sign_out' | 'privacy' | 'subscription' | null {
    const kind = matchCommand(text)?.kind;
    return kind === 'delete_data' || kind === 'sign_out' || kind === 'privacy' || kind === 'subscription' ? kind : null;
  }

  // ─── While a draft is open ─────────────────────────────────────────────────

  // Some remarks aren't about the draft's wording: a question about the email
  // being answered, a different email to answer, or something else entirely.
  // Null means it belongs to the draft. While they're dictating, only phrases
  // nobody would put in an email count.
  private async aside(text: string, said: string, forThem: boolean): Promise<Turn | null> {
    if (!this.composer.isSend(said)) await this.followDraft();
    const stage = this.composer.stage;
    if (stage === 'dictating' && !forThem && !this.composer.heldTail) {
      const theirs = this.composer.isReply && this.replyingTo && THEIR_QUESTION.test(said);
      if (theirs || TO_TYTO.test(said)) {
        const name = this.composer.draftName;
        const answer = theirs ? (await this.aboutOriginal({ kind: 'gist' })).say : `I'm waiting for your message to ${name}. Go ahead.`;
        // In case it was the message after all.
        this.maybeForThem = text;
        return { say: `${answer} If that was for ${name}, say "write that".`, listen: 'dictation' };
      }
    }
    if (stage !== 'recipient' && WHERE_WAS_I.test(said)) return this.composer.resumePrompt();
    const audience = await this.audience(said);
    if (audience) return audience;
    const instead = said.match(INSTEAD);
    if (instead && stage !== 'recipient') {
      const toPerson = !!instead[1];
      const who = instead[2];
      const position = /^(?:the |that )?(?:first|second|third|fourth|fifth|\d{1,2}|number \w+|last)(?: one| email| message)?$/.test(who) || /^(?:that|this|that one|this one|that email|the other(?: one| email)?|him|her|them)$/.test(who);
      if (!toPerson || position) {
        const found = await this.emailFor(who);
        if (found) return this.switchReply(found);
        return after("I'm not sure which email you mean.", this.composer.resumePrompt() ?? { say: '' });
      }
      return this.composer.redirectToPerson(who);
    }

    // "First, what did she charge for stitching?" It's their turn to dictate,
    // but that is asked of Tyto, about the person they're writing to.
    const first = stage === 'dictating' && !this.composer.heldTail ? asksFirst(said) : null;
    if (first) {
      const them = this.composer.isReply ? this.replyingTo : await this.latestFrom(this.composer.draftTo);
      if (!them) return { say: `I don't have an email from ${this.composer.draftName} to check. Go ahead.`, listen: 'dictation' };
      const about = first.split(' ').filter((w) => w.length > 2 && !WHEN_WORDS.has(w) && !/^(?:she|he|they|how|did|was|has|for|the|you|which|where|charge|cost)$/.test(w)).join(' ');
      const exact = askedOf(first, them, this.now);
      const answer = exact?.kind === 'when' ? this.answerAbout(note(them), 'when', exact.about) : this.lookUp(note(them), exact?.about || about || 'price').say;
      return { say: `${answer} ${this.whereDraftWas()}`.trim(), listen: 'dictation' };
    }

    // "No, hang on, don't reply to Keith yet": not something to write to Keith.
    const off = stage === 'dictating' && !this.composer.heldTail
      ? said.match(/^(?:(?:no|oh|wait|hang on|hold on|actually|sorry|stop) )+(?:don't|dont|do not) (?:reply|write|answer|respond|e-?mail)(?: back)?(?: to)?(?: (?!yet\b|now\b|after\b)(\S+))?(?: (?:yet|just yet|now|after all))?(?: (?:i (?:want|need) to|i wanna|i'd rather|let me|let's) (.+))?$/) : null;
    if (off && (!off[1] || PRONOUN.test(off[1]) || (this.replyingTo && isFrom(this.replyingTo, off[1])) || normalize(this.composer.draftName).split(' ').includes(off[1]))) {
      const turn = this.composer.callOff();
      return off[2] ? this.route(off[2]) : turn;
    }
    const detail = stage === 'review' ? this.theirDetail(said) : null;
    if (detail) return detail;
    const theirs = stage === 'review' && this.composer.isReply && this.replyingTo && !this.composer.owns(said) ? askedOf(said, this.replyingTo, this.now) : null;
    // A thing named that is in their email and not in the reply: "what time do
    // you close again?" Anything the reply mentions too could mean either.
    if (theirs?.about && !theirs.about.split(' ').some((w) => mentions(this.composer.view()?.body ?? '', w))) {
      if (theirs.kind === 'when') return this.aboutOriginal({ kind: 'ask', aspect: 'when', about: theirs.about });
      this.composer.invalidateReview();
      return { say: `${this.lookUp(note(this.replyingTo!), theirs.about).say} ${this.whereDraftWas()}`.trim() };
    }
    const heard = stage === 'dictating' ? said : bare(understand(text).said);
    const asks = stage === 'review' && this.replyingTo && !this.composer.owns(said) && !this.composer.isEdit(said) && (THEIRS.test(said) || !this.deps.ai.canReview?.()) ? this.questionOf(heard) : null;
    if (asks && (asks.kind === 'which' || asks.kind === 'look')) {
      this.composer.invalidateReview();
      const n = note(this.replyingTo!);
      return asks.kind === 'which' ? this.between(n, asks.a, asks.b) : this.lookUp(n, asks.text);
    }
    if (this.replyingTo && this.composer.isReply && stage !== 'recipient' && !this.composer.owns(said)) {
      const cmd = stage === 'dictating' ? matchCommand(text) : this.match(text);
      // "What did she actually say?", "her exact words": the email, not the draft.
      const wholeThing = READ_ORIGINAL.test(said) || (cmd?.kind === 'reread' && THEIR_WORDS.test(said));
      const askedWho = said.match(/^(?:wait |sorry |hang on |hold on )?(?:what did|remind me what) (.+?) (?:say|ask|want|said|asked|wanted)\b/)?.[1];
      const theirsAgain = ASK_AGAIN.test(said) && (!askedWho || PRONOUN.test(askedWho) || isFrom(this.replyingTo, askedWho));
      const about = cmd && (cmd.kind === 'meaning' || cmd.kind === 'ask' || (cmd.kind === 'gist' && (!cmd.sender || isFrom(this.replyingTo, cmd.sender))));
      if (cmd?.kind === 'included') return this.included(this.replyingTo);
      if (wholeThing || theirsAgain || (stage === 'review' && about && !/\bit (?:say|says|read)\b/.test(said))) return this.aboutOriginal(wholeThing ? { kind: 'reread' } : cmd ?? { kind: 'gist' });
    }

    // "Is Ben on it?"
    const on = stage === 'review' && this.replyingTo && said.match(/^(?:(?:and|wait|so|um|oh) )*(?:is|was) (\S+) (?:on|in|copied(?: in| on)?|included(?: in| on)?) (?:it|this|that|the e-?mail)(?: (?:too|as well))?$/)?.[1];
    if (on && !PRONOUN.test(on) && [...(this.replyingTo!.to ?? []), ...(this.replyingTo!.cc ?? [])].some((p) => normalize(`${p.name} ${p.email}`).split(/[ @.]/).includes(on))) {
      const their = await this.included(this.replyingTo!);
      return { say: `${their.say} ${this.composer.copiesTo ? '' : `Your reply goes only to ${this.composer.draftName}.`}`.trim() };
    }
    if (stage !== 'review' || this.composer.owns(said)) return null;
    // "…on the tenth, no sorry, the eleventh" is a date in the draft, not the
    // eleventh email.
    const cmd = understand(text).restarted ? matchCommand(text) : this.match(text);
    if (!cmd) return null;
    if (cmd.kind === 'resume_draft') return this.composer.resumePrompt();
    // "I said fifteen", "no, 2": a number put right, not the fifteenth email.
    if (cmd.kind === 'open' && parseNumber(said.replace(CORRECTING, '')) !== undefined) return null;
    const elsewhere = ['check_inbox', 'list_inbox', 'next', 'open', 'open_latest', 'find', 'other', 'read_all'].includes(cmd.kind)
      || (cmd.kind === 'gist' && !!cmd.sender) || ((cmd.kind === 'compose' || cmd.kind === 'reply') && !!cmd.to);
    if (!elsewhere) return null;
    // Words that aren't simply a name are for the AI, which reads them next.
    if (this.wordy(cmd) && this.deps.ai.canReview?.()) return null;
    this.expect = null;
    return this.setAside(async () => {
      const turn = await this.run(this.inTheirWords(cmd, text), null);
      if (!turn.notFound) return turn;
      const ai = await this.deps.ai.interpret(text, '', this.situation(), this.recent, this.journal);
      const again = ai ? await this.act(ai, null, understand(text).said || said) : turn;
      return again.notFound ? this.offerOthers(again, null) : again;
    });
  }

  // The email being answered is the open draft's, which is not always the last
  // one replied to: another draft was brought back, or iOS closed Tyto. If it
  // can't be found it is nobody's, never somebody else's.
  private async followDraft(): Promise<void> {
    const id = this.composer.replyingToId;
    if (!id || this.replyingTo?.messageId === id) return;
    this.replyingTo = [...this.cache.values()].find((m) => m.messageId === id) ?? null;
    if (this.replyingTo) return;
    try {
      const [ref] = await this.deps.mail.search(`rfc822msgid:${stripAngleBrackets(id)}`, 1);
      this.replyingTo = ref ? await this.fetch(ref) : null;
    } catch {}
  }

  // The AI's reading of a remark that made no sense as an answer about a draft.
  private async elsewhere(text: string, said: string, wants?: Interpreted): Promise<Turn | null> {
    const ai = wants ?? await this.deps.ai.interpret(text, this.composer.stage === 'recipient' ? 'Tyto asked who a new email should go to.' : 'Tyto read a draft back and asked whether to send or change it.', this.situation(), this.recent, this.journal);
    if (!ai) return null;
    if (ai.command.kind === 'unknown') return ai.say && ai.chat && !CLAIMS.test(ai.say) ? { say: ai.say } : null;
    // Account and privacy requests are answered with the draft left open; the
    // AI's reading can only ever lead to a question, never to the act.
    if (ai.command.kind === 'delete_data' || ai.command.kind === 'privacy' || ai.command.kind === 'subscription') {
      const turn = await this.run(ai.command, null, text);
      return ai.command.kind === 'delete_data' ? turn : { ...turn, say: `${turn.say}${this.draftStillHere()}` };
    }
    if (ai.command.kind === 'orient' || ai.command.kind === 'repair') return this.run(ai.command, null, text);
    if (ai.command.kind === 'pause') return this.pauseTurn();
    if (ai.command.kind === 'sign_out') return this.confirmFirst('sign_out');
    if (ABOUT_TYTO.has(ai.command.kind)) return this.run(ai.command, null, text);
    if (ai.command.kind === 'back') return this.composer.resumePrompt();
    if (ai.command.kind === 'repeat' && this.composer.stage === 'recipient' && this.lastSaid) return { say: this.lastSaid };
    if (ai.command.kind === 'resume_draft' || ai.command.kind === 'check_sent') return this.run(ai.command, null, text);
    // "What was the original time?", "what did she actually say?", "who else
    // was on it?": about the email being answered. Answered, draft kept.
    const c = ai.command;
    // Unless they named somebody else.
    const theirs = !('of' in c && c.of) || isFrom(this.replyingTo ?? ({} as MailSummary), c.of.name);
    if (this.replyingTo && this.composer.isReply && theirs) {
      if (c.kind === 'included') return this.included(this.replyingTo);
      if (c.kind === 'ask' || c.kind === 'meaning' || c.kind === 'open_current' || c.kind === 'reread' || (c.kind === 'gist' && (!c.sender || isFrom(this.replyingTo, c.sender)))) {
        return this.aboutOriginal(c.kind === 'open_current' ? { kind: 'reread' } : c);
      }
      if (c.kind === 'which' || c.kind === 'look') {
        this.composer.invalidateReview();
        const n = note(this.replyingTo);
        return c.kind === 'which' ? this.between(n, c.a, c.b) : this.lookUp(n, c.text, c.also);
      }
    }
    const act = async () => {
      const turn = await this.act(ai, null, understand(text).said || said);
      return turn.notFound ? this.offerOthers(turn, null) : turn;
    };
    if (c.kind === 'previous' || LEAVES_DRAFT.has(c.kind) || ('of' in c && c.of) || (c.kind === 'reply' && c.to)) return this.setAside(act);
    return null;
  }

  // "What time did she suggest?", "where is it?", with their reply open. The
  // sentence that says so, from the email being answered; needs no connection.
  // Null when that isn't plain, or they mean their own words.
  private theirDetail(said: string): Turn | null {
    const m = this.composer.isReply ? this.replyingTo : null;
    const asked = m && said.match(/^(?:(?:wait|sorry|um|uh|ok|okay|so|and|but|hang on|hold on|remind me|oh) )*(what time|what day|what date|where|how much)(?:'s| is| was| did| does| do| would| has)? (.+)$/);
    // "What day does it say now?" is asked of what they're writing.
    if (!asked || /\b(?:i|my|we|me|mine|draft|reply)\b|^it (?:say|says|read)\b/.test(asked[2])) return null;
    const about = /^(?:it|that|this)(?: again)?$/.test(asked[2]);
    if (!about && !/\b(?:she|he|they|it|that|this)\b/.test(asked[2]) && !asked[2].split(' ').some((w) => isFrom(m!, w))) return null;
    const kind = ({ 'what time': 'time', 'what day': 'day', 'what date': 'day', where: 'place', 'how much': 'amount' } as const)[asked[1] as 'where'];
    // "What day's that?" with a day in their own reply means theirs.
    if (about && detailsIn({ ...m!, body: this.composer.view()?.body ?? '' }, this.now).some((d) => d.kind === kind)) return null;
    // Anything more particular ("what time does the party end") is for someone who understands it.
    if (!about && asked[2].replace(/\b(?:again|for|say|said|suggest(?:ed)?|want(?:ed)?|ask(?:ed)?|mention(?:ed)?|give|gave|put|they|she|he|it|is|was|that|this|to meet|me|to come|to)\b/g, '').split(' ').some((w) => w && !isFrom(m!, w))) return null;
    const lines = [...new Set(detailsIn(m!, this.now).filter((d) => d.kind === kind).map((d) => d.sentence))];
    if (!lines.length || lines.length > 2) return null;
    this.composer.invalidateReview();
    return { say: `${spokenName(m!.from)} wrote, ${spokenTime(m!.date, this.now)}: “${clip(lines.join(' ')).text}” ${this.whereDraftWas()}`.trim() };
  }

  private async latestFrom(email: string): Promise<MailMessage | null> {
    try {
      const [ref] = email ? await this.deps.mail.search(`from:${email}`, 1) : [];
      const [m] = ref ? await this.deps.mail.summaries([ref]) : [];
      return m ? await this.fetch(m) : null;
    } catch {
      return null;
    }
  }

  private async emailFor(who: string): Promise<MailSummary | null> {
    const current = this.replyingTo?.id;
    const others = this.known().filter((m) => m.id !== current);
    const i = this.list.length ? pick(this.list.slice(0, 4).map((r) => this.summaryOf(r.id)).filter((m): m is MailSummary => !!m), who) : -1;
    if (/\b(?:first|second|third|fourth|number|\d)\b/.test(who)) return i >= 0 ? this.summaryOf(this.list[i].id) : null;
    if (/^(?:that|this|him|her|them|that one|this one|that email|the other(?: one| email)?)$/.test(who)) {
      const candidates = this.mentioned.filter((id) => id !== current);
      const last = this.visited[this.visited.length - 1]?.id;
      const id = candidates.length === 1 ? candidates[0] : last !== current ? last : undefined;
      return id ? this.summaryOf(id) : null;
    }
    const named = others.filter((m) => isFrom(m, who));
    if (named.length && named.every((m) => !differentSenders(m, named[0], who))) return named[0];
    const chosen = pick(others, who);
    return chosen >= 0 ? others[chosen] : null;
  }

  private async switchReply(to: MailSummary): Promise<Turn> {
    const message = await this.fetch(to);
    this.enter(message, this.list.findIndex((r) => r.id === to.id));
    this.replyingTo = message;
    return this.composer.redirectTo(message);
  }

  private aboutOriginal(cmd: Command): Turn {
    const original = note(this.replyingTo!);
    const answer = cmd.kind === 'reread' ? `${this.headerOf(original.message)}${toSpeakable(original.message.body)}`
      : cmd.kind === 'ask' ? this.answerAbout(original, cmd.aspect, cmd.about)
      : cmd.kind === 'meaning' ? this.meaningOf(original)
      : this.mainPoint(original).say.replace(/ That's (?:one line from a longer email|the whole message)\.$/, '');
    const dictating = this.composer.stage === 'dictating';
    // Other words have been spoken since the draft was: read it again first.
    this.composer.invalidateReview();
    return { say: `${answer} ${this.whereDraftWas()}`.trim(), listen: dictating ? 'dictation' : 'command' };
  }

  // After a look at something else, where their own email was left. Said once
  // for a finished draft; while dictating, always, since it's their turn.
  private whereDraftWas(): string {
    if (this.composer.stage === 'dictating') {
      const tail = this.composer.heldTail;
      return tail ? `So far you have: “${tail}”. Carry on.` : 'Go ahead.';
    }
    if (this.toldDraftKept) return '';
    this.toldDraftKept = true;
    return `Your reply is still here${this.composer.hasDuplicateRisk ? '' : ', not sent'}.`;
  }

  // Everyone on the email being answered, besides them and whoever gets the reply.
  private async everyoneElse(m: MailMessage): Promise<Address[]> {
    const me = (await this.deps.mail.myAddress?.() ?? '').toLowerCase();
    const seen = new Set([me, (m.replyTo ?? m.from)?.email.toLowerCase(), m.from?.email.toLowerCase()]);
    return [...m.to, ...(m.cc ?? [])].filter((a) => {
      const email = a.email.toLowerCase();
      return !seen.has(email) && seen.add(email);
    });
  }

  private async replyAll(body?: string): Promise<Turn> {
    return this.withFocus(async ({ message }) => {
      const cc = await this.everyoneElse(message);
      this.replyingTo = message;
      this.toldDraftKept = false;
      const turn = await this.composer.start({ replyTo: message, message: body, cc });
      return cc.length ? turn : after('It only went to you.', turn);
    });
  }

  // "Reply to everyone", "just Sarah": who an open reply goes to.
  private async audience(said: string): Promise<Turn | null> {
    if (!this.replyingTo || !this.composer.isReply || this.composer.stage === 'recipient') return null;
    if (TO_EVERYONE.test(said)) {
      // What they heard was to one person. If this fails, "send" mustn't act on that.
      this.composer.invalidateReview();
      const cc = await this.everyoneElse(this.replyingTo);
      return cc.length ? this.composer.copyIn(cc) : after('It only went to you, so there is nobody else to add.', this.composer.resumePrompt() ?? { say: '' });
    }
    const only = this.composer.copying && said.match(JUST_THEM)?.[1];
    return only && (/^(?:him|her|them|the sender)$/.test(only) || isFrom(this.replyingTo, only)) ? this.composer.copyIn([]) : null;
  }

  // "Who else was on it?" Names from the To and Cc lines, without the person
  // themselves. Read from the email on the phone; nothing is guessed.
  private async included(m: MailMessage): Promise<Turn> {
    const me = (await this.deps.mail.myAddress?.().catch(() => '') ?? '').toLowerCase();
    const mine = (a: { email: string }) => !!me && a.email.toLowerCase() === me;
    const sender = m.from?.email.toLowerCase();
    const others = (xs: { name: string; email: string }[]) => xs.filter((a) => !mine(a) && a.email.toLowerCase() !== sender);
    const to = others(m.to);
    const cc = others(m.cc ?? []);
    const list = (xs: { name: string; email: string }[]) => {
      const names = xs.map((a) => spokenName(a));
      const shown = names.length > 5 ? [...names.slice(0, 4), `${names.length - 4} others`] : names;
      return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0];
    };
    if (this.composer.active) this.composer.invalidateReview();
    if (!to.length && !cc.length) return { say: 'Just you.' };
    const toPart = to.length ? `It went to you and ${list(to)}` : 'It went to you';
    const ccPart = cc.length ? `, with ${list(cc)} copied` : '';
    return { say: `${toPart}${ccPart}.` };
  }

  private mentionParked(turn: Turn): Turn {
    const name = this.composer.parkedName;
    return name ? { ...turn, say: `${turn.say} You still have a draft to ${name}.` } : turn;
  }

  // `fromAi` holds their words when the AI chose the command.
  private async run(cmd: Command, expected: Expectation, fromAi?: string): Promise<Turn> {
    this.happened(HAPPENED[cmd.kind]);
    if (fromAi !== undefined) {
      if (cmd.kind === 'sign_out') return this.confirmFirst('sign_out');
      const evidence = ASKED_FOR[cmd.kind];
      if (evidence && !evidence.test(fromAi)) return this.confirmFirst(cmd.kind as 'archive' | 'trash' | 'sign_out');
      // Erasing data takes a plain yes, not the AI's reading of one.
      if (cmd.kind === 'yes' && expected && NEEDS_FRESH_YES.has(expected)) {
        this.expect = expected;
        return { say: PLAIN_YES };
      }
    }
    // Somebody else's email than the one being discussed.
    if ('of' in cmd && cmd.of) {
      const { of, ...rest } = cmd;
      if (this.open && isFrom(this.open, of.name)) return this.run(rest as Command, expected, fromAi);
      const here = this.open;
      const turn = await this.withThe(of, async (m) => {
        this.enter(await this.fetch(m), this.list.findIndex((r) => r.id === m.id));
        // Filing an email they aren't in the middle of: only if it's plainly
        // the one they named. A guess or an offer gets asked about by name.
        if (cmd.kind === 'archive' || cmd.kind === 'trash') {
          const plainly = !of.inferred && (isFrom(m, of.name) || pickExactly([m], of.name) === 0);
          if (!plainly) return this.confirmFirst(cmd.kind);
          return this.named(m, await this.run(rest as Command, null, fromAi));
        }
        return this.named(m, await this.run(rest as Command, null, fromAi));
      });
      // "When is the twenty kilo coming": no such person, but the email that's
      // open talks about it.
      const thing = plainName(of.name);
      if (turn.notFound && here && cmd.kind === 'ask' && this.isAThing(of.name) && thing.split(' ').some((w) => w.length > 2 && !NO_CLUE.has(w) && sentencesOf(here.body).some((s) => mentions(s, w)))) {
        return this.run({ kind: 'ask', aspect: cmd.aspect, about: thing }, expected, fromAi);
      }
      return turn;
    }
    // With nothing open, or somebody of that name, it does say whose.
    if (cmd.kind === 'ask' && cmd.about) {
      const other = pickExactly(this.known(), cmd.about);
      if (!this.open || (other >= 0 && this.known()[other].id !== this.open.id)) {
        return this.run({ kind: 'ask', aspect: cmd.aspect, of: { name: cmd.about, ...(cmd.also ? { also: cmd.also } : {}) } }, expected, fromAi);
      }
    }
    // Choosing a particular email ends straight-through reading. A question, a
    // reply or a change of speed doesn't: "keep going" picks it up again.
    if (!KEEPS_PACE.has(cmd.kind)) this.heldStream = false;
    if (cmd.kind === 'gist') this.lastAct = 'tell';
    else if (['find', 'open', 'next', 'previous', 'open_latest', 'other'].includes(cmd.kind)) this.lastAct = 'open';
    // "Want the whole email?" — "more", "read it" and "go on" all mean yes.
    if (this.gistOf && this.gistOf === this.open?.id && ['continue', 'open_current', 'reread'].includes(cmd.kind)) return this.readOpen(0);
    // "Want me to read them?" — "next", "more" and "read them" all mean yes.
    if (expected === 'read_tabs' && ['next', 'continue', 'open_current'].includes(cmd.kind)) return this.checkTabs();
    switch (cmd.kind) {
      case 'check_inbox': return this.checkInbox();
      case 'list_inbox': return this.listInbox();
      case 'gist': return this.gist(cmd.sender, cmd.newest, cmd.also);
      case 'meaning': return this.withFocus(async (n) => ({ say: this.meaningOf(n) }));
      case 'ask': return this.withFocus(async (n) => ({ say: this.answerAbout(n, cmd.aspect, cmd.about) }));
      case 'other': return this.other();
      case 'which': return this.withFocus((n) => this.between(n, cmd.a, cmd.b));
      case 'look': return this.lookInTheRightOne(cmd.text, cmd.also);
      case 'shorter': return this.withFocus(async (n) => this.inBrief(n));
      case 'orient': {
        const m = this.moment();
        const ask = { kind: cmd.ask, sure: true, rest: '' };
        return (await this.checkable(ask, m)) ?? this.orientation(ask, m) ?? this.miss();
      }
      case 'repair':
        // The AI heard them talking to somebody else just now: nothing to say, and
        // nothing to undo, unless it's the last thing they said that wasn't for Tyto.
        if (fromAi !== undefined && cmd.repair.kind === 'not_for_you' && !/\b(?:was ?n'?t|was not|were ?n'?t|did ?n'?t mean|(?:that|the) (?:last )?(?:bit|part|thing|one)|ignore (?:that|it))\b/.test(this.heardNow)) {
          this.composer.questionAnswered();
          return { say: '' };
        }
        return (await this.repair(cmd.repair, this.moment())) ?? this.wrong();
      case 'wrong': {
        this.calledThat = null;
        const instead = cmd.instead ?? (fromAi ? meantInstead(normalize(fromAi)) : null);
        return instead ? (await this.correct(instead)) ?? this.wrong() : this.wrong();
      }
      case 'one_at_a_time':
        return { say: "Okay, I'll stop after each one." };
      case 'prefer':
        this.inFull = cmd.full;
        await this.deps.reading?.setInFull(cmd.full).catch(() => {});
        return { say: cmd.full ? 'Okay, in full, word for word.' : 'Okay, just the main point first.' };
      case 'back':
        if (this.composer.active || this.composer.parkedName) return this.composer.unpark()!;
        return this.resume();
      case 'settings': return this.openSettings();
      case 'close_settings':
        this.deps.settings?.close();
        return this.composer.active ? this.composer.resumePrompt() ?? { say: 'Okay.' } : { say: 'Okay.' };
      case 'what_can_i_change':
        return { say: 'You can change my voice, speaking speed, whether I read emails in full or the main point first, whether to play a processing sound while I work, and whether haptics are on. Just ask, or open Settings.' };
      case 'processing_sound':
        await this.deps.cues?.setProcessingSound(cmd.on).catch(() => {});
        return { say: cmd.on ? "Okay, I'll play a processing sound while I work." : 'Okay, processing sound is off.' };
      case 'haptics':
        await this.deps.haptics?.setEnabled(cmd.on).catch(() => {});
        return { say: cmd.on ? 'Okay, haptics are on.' : 'Okay, haptics are off.' };
      case 'haptics_status':
        return { say: this.deps.haptics?.enabled() === false ? 'Haptics are off. Say turn haptics on to feel them.' : 'Haptics are on. Say turn haptics off to stop them.' };
      case 'how_sign_out': return { say: 'Just say "sign me out". It\'s in Settings too.' };
      case 'previous_voice': return this.previousVoice();
      // iOS gives an app no say in how loud its speech is.
      case 'louder': case 'quieter': case 'volume':
        return { say: "Your iPhone's volume buttons do that, while I'm talking." };
      case 'resume_draft': {
        // Asked for Nisha's, a draft to Owen must not be read out, changed and
        // sent instead.
        const others = cmd.to && !BY_DESCRIPTION.test(normalize(cmd.to)) ? this.composer.noneTo(plainName(cmd.to)) : null;
        if (others) return { say: `I don't have a draft to ${cmd.to}. The one I've kept is to ${others.join(', and another to ')}.` };
        // "Have I left anything half done?" is a question. It brings nothing back.
        const thrown = this.composer.thrownName;
        if (thrown && !this.composer.parkedName && /^(?:(?:um|uh|so|and|ok|okay|wait|right|now) )*(?:have|did|do|is|are|was) (?:i|we|there|you|anything|any)\b/.test(this.heardNow)) {
          return { say: `No. You threw away the one to ${thrown}. Undo if you want it back.` };
        }
        const back = this.composer.unpark(cmd.to) ?? this.composer.recover();
        // "What did I just tell her?", with it gone.
        if (!back && this.justSent && !cmd.change && /\b(?:what|which) (?:did|have) (?:i|we)\b/.test(this.heardNow)) return { say: `${this.justSent} It's been sent.` };
        if (!back) return { say: "You don't have a draft open." };
        if (!cmd.change || !this.composer.active) return back;
        const changed = await this.composer.handle(cmd.change);
        return 'turn' in changed ? changed.turn : back;
      }
      case 'check_sent': return this.checkSent(undefined, undefined, cmd.to);
      case 'dismiss_pending_send': return this.dismissPendingSend();
      case 'check_tabs': return this.checkTabs(cmd.tab);
      case 'continue': return this.continue();
      case 'open': return this.openAt(cmd.index);
      case 'find': return this.find(cmd.sender, cmd.about, cmd.also);
      case 'open_latest': return this.openLatest();
      case 'open_current':
        if (this.open) return this.readOpen(0);
        if (this.mentioned.length || this.held.length) return this.withFocus(async () => this.readOpen(0));
        return this.list.length ? this.openAt(0) : this.checkInbox();
      case 'read_all': return this.readAll();
      case 'resume': return this.resume();
      case 'pause': return this.pauseTurn();
      case 'version': return { say: this.deps.version?.() ?? "I can't tell which version this is." };
      case 'next': return this.next();
      case 'previous': return this.previous();
      case 'reread':
        return this.open ? this.readOpen(0) : { say: 'Which email?' };
      case 'mark_read': return this.markOpenRead();
      case 'mark_unread': case 'star': case 'unstar': return this.flag(cmd.kind);
      case 'at': return this.fileAt(cmd.act, cmd.index, fromAi);
      case 'many': return this.confirmMany(cmd.act, cmd);
      case 'starred': return this.starred();
      case 'reply_all': return this.replyAll(cmd.body);
      case 'forward': return { say: "I can't forward email yet. I can write to someone for you, if you tell me who and what to say." };
      case 'reply': {
        if (cmd.at === undefined || !this.list.length) return this.reply(cmd.to, cmd.body, cmd.also);
        const index = cmd.at < 0 ? this.list.length - 1 : cmd.at;
        if (index >= this.list.length) return this.openAt(index); // says how many there are
        this.enter(await this.fetch(this.list[index]), index);
        return this.reply(undefined, cmd.body);
      }
      case 'compose':
        if (cmd.to && !cmd.subject && (THE_OTHER.test(normalize(cmd.to)) || BY_DESCRIPTION.test(normalize(cmd.to)))) return this.reply(cmd.to, cmd.body, cmd.also);
        return this.composer.start({ to: cmd.to, subject: cmd.subject, message: cmd.body, about: this.open });
      case 'archive': return this.archiveOrTrash('archive');
      // "Delete it" in answer to "Move it to the trash?" is their yes.
      case 'trash': return this.archiveOrTrash('trash', expected === 'trash' && fromAi === undefined);
      case 'undo': return this.undo();
      case 'repeat': return { say: this.lastSaid || "I haven't said anything yet." };
      case 'help': return this.help();
      case 'included': return this.replyingTo && this.composer.active ? this.included(this.replyingTo) : this.withFocus((n) => this.included(n.message));
      case 'intro': return { say: `I read your email out and write your replies. ${FIRST_THING}` };
      case 'identity': return { say: "I'm Tyto. I look after your Gmail with you." };
      case 'faster': {
        const speed = await this.deps.voice.faster();
        return { say: speed === null ? "That's as fast as I go." : 'Okay, is this better?' };
      }
      case 'slower': {
        const speed = await this.deps.voice.slower();
        return { say: speed === null ? "That's as slow as I go." : 'Okay, is this better?' };
      }
      case 'use_voice': return this.useVoice(cmd.name);
      case 'list_voices': return this.listVoices();
      case 'which_voice': return this.whichVoice();
      case 'trash_many': return { say: "I won't move your whole inbox to the trash at once. Tell me which numbers or whose emails you want to delete." };
      case 'delete_forever': return { say: "I can't delete email for good. Anything in the trash stays there for 30 days, then Gmail removes it, so it can always be brought back until then." };
      case 'change_voice': {
        if (this.deps.voice.installed && this.deps.voice.preview) return this.startVoiceTour();
        const name = await this.deps.voice.nextVoice();
        return {
          say: name
            ? `Hi, I'm ${name}. Say "change voice" again to hear another one.`
            : 'This iPhone only has one English voice installed. You can download better ones in Settings, under Accessibility, Spoken Content, Voices.',
        };
      }
      case 'sign_out':
        // Signing out takes an unsent draft with it, so that much is asked.
        if (expected !== 'sign_out' && (this.composer.active || this.composer.parkedName)) return this.confirmFirst('sign_out');
        return {
          say: "Okay, I've signed you out of Gmail. Your email isn't affected. You can sign back in from the next screen.",
          then: 'end',
          after: () => this.deps.account.signOut(),
        };
      case 'delete_data':
        this.expect = 'delete_data';
        return { say: `This signs you out and erases everything Tyto keeps on this phone: your sign-in, your settings, and the names it remembers.${this.composer.active || this.composer.parkedName ? ' Your unsent draft would be erased too.' : ''} Your emails aren't touched. Should I go ahead?` };
      case 'subscription':
        if (!(this.deps.account.subscriptionsOn?.() ?? PAYWALL_ENABLED)) {
          return { say: "Tyto is currently free, so there's nothing to pay or cancel. If you subscribed before, you'll find it in iPhone Settings, under your name, in Subscriptions." };
        }
        return {
          say: "I'll open your subscription settings. You can cancel or change your plan there.",
          then: 'end',
          after: () => this.deps.account.manageSubscription(),
        };
      case 'privacy':
        return { say: "The email you receive stays between your iPhone and Gmail. What you say to me, and the emails you write, go through Tyto's service to Anthropic's Claude so I can understand you. Apple turns your speech into text, sometimes on its servers. Nothing is sold or used for ads. Say \"delete my data\" and I'll erase what's on this phone. The full policy is at tyto dot celyct dot com slash privacy." };
      case 'yes': return this.yes(expected);
      case 'no':
        if (expected === 'delete_data') return { say: 'Okay, nothing was deleted.' };
        return { say: expected || this.hadChoice || this.hadLapsed ? 'Okay.' : '' };
      case 'thanks': return { say: this.vary('Anytime.', '') };
      case 'goodbye': {
        const draft = this.composer.parkedName;
        return { say: draft ? `Bye for now. I've kept your draft to ${draft}.` : 'Bye for now.', then: 'end', keptDraft: !!draft };
      }
      case 'greeting':
        this.expect = 'check_inbox';
        // Their word for it, whatever the clock says.
        return { say: /\bmorning\b/.test(this.heardNow) ? 'Morning.' : /\b(?:evening|afternoon)\b/.test(this.heardNow) ? `Good ${/evening/.test(this.heardNow) ? 'evening' : 'afternoon'}.` : 'Hello.' };
      case 'unknown':
      default:
        return this.miss();
    }
  }

  private yes(expected: Expectation): Promise<Turn> | Turn {
    switch (expected) {
      case 'read_full': return this.open ? this.readOpen(0) : this.checkInbox();
      case 'reply_open': return this.reply();
      case 'archive': return this.archiveOrTrash('archive', true);
      case 'trash': return this.archiveOrTrash('trash', true);
      case 'many': return this.fileMany();
      case 'sign_out': return this.run({ kind: 'sign_out' }, 'sign_out');
      case 'read_first': return this.openAt(this.openIndex >= 0 ? this.openIndex + 1 : 0);
      case 'read_tabs': return this.checkTabs();
      case 'keep_reading': return this.continue();
      case 'check_inbox': return this.checkInbox();
      case 'delete_data':
        this.composer.forgetAll();
        this.memory.forget();
        this.strayWords = '';
        this.remarks = [];
        return {
          say: "Done. I've signed you out and erased everything Tyto stored on this phone.",
          then: 'end',
          after: () => this.deps.account.deleteEverything(),
        };
      case 'offer_help': return this.help();
      default:
        // Nothing is done, and it's said rather than left silent.
        return { say: this.hadLapsed ? "I haven't done that. Ask me again if you still want to." : '' };
    }
  }

  // ─── Voices ────────────────────────────────────────────────────────────────

  private voices(): VoiceOption[] {
    return this.deps.voice.installed?.() ?? [];
  }

  private introduce(v: VoiceOption, lead = ''): string {
    const kind = v.quality === 'standard' ? '' : ` ${v.quality}`;
    return `${lead}This is ${v.name},${kind} ${v.accent}. Keep this voice, or next?`;
  }

  private startVoiceTour(): Turn {
    const options = this.voices();
    if (options.length < 2) {
      return { say: `This iPhone has only one English voice installed. ${WHERE_VOICES_ARE}` };
    }
    const from = this.deps.voice.current?.();
    if (this.composer.active) this.composer.invalidateReview();
    const here = options.findIndex((v) => v.id === from);
    const at = (here + 1) % options.length;
    this.voiceTour = { from, at, options };
    this.deps.voice.preview!(options[at].id);
    return { say: this.introduce(options[at], options.length > 3 ? `There are ${options.length}. ` : '') };
  }

  // One answer while choosing. Null: not about voices, so the old voice comes
  // back and the request goes on as usual.
  private async continueVoiceTour(said: string, text: string, meta?: InputMeta): Promise<Turn | null> {
    const tour = this.voiceTour!;
    const here = tour.options[tour.at];
    const step = (by: number, lead = ''): Turn => {
      tour.at = (tour.at + by + tour.options.length) % tour.options.length;
      const wrapped = by > 0 && tour.at === 0 ? "That's all of them. Back to the first. " : '';
      this.deps.voice.preview!(tour.options[tour.at].id);
      return { say: this.introduce(tour.options[tour.at], `${lead}${wrapped}`) };
    };
    if (KEEP_VOICE.test(said)) {
      this.voiceTour = null;
      await this.keepVoice(here.id);
      return { say: `Okay, I'll use ${here.name} from now on.` };
    }
    if (NEXT_VOICE.test(said)) return step(1);
    if (PREVIOUS_VOICE.test(said)) return step(-1);
    if (STOP_VOICES.test(said)) return this.endVoiceTour(true);
    const cmd = matchCommand(text);
    if (cmd?.kind === 'change_voice') return step(1);
    if (cmd?.kind === 'use_voice') {
      const named = findVoice(tour.options, cmd.name);
      if (named) {
        tour.at = tour.options.indexOf(named);
        this.deps.voice.preview!(named.id);
        return { say: this.introduce(named) };
      }
    }
    if (cmd?.kind === 'faster' || cmd?.kind === 'slower' || cmd?.kind === 'repeat' || cmd?.kind === 'which_voice') return null;
    // Anything else: the voice they had, and on with what they asked.
    this.endVoiceTour(false);
    void meta;
    return null;
  }

  private endVoiceTour(say: boolean): Turn {
    const tour = this.voiceTour;
    this.voiceTour = null;
    if (!tour) return { say: '' };
    this.deps.voice.preview?.(tour.from);
    const before = tour.options.find((v) => v.id === tour.from);
    return say ? { say: before ? `Okay, back to ${before.name}.` : 'Okay, back to the voice you had.' } : { say: '' };
  }

  private async useVoice(name: string): Promise<Turn> {
    const options = this.voices();
    if (!this.deps.voice.choose) return this.miss();
    const found = findVoice(options, name);
    if (found) {
      await this.keepVoice(found.id);
      return { say: `Okay, this is ${found.name}. I'll use this voice from now on.` };
    }
    if (!APPLE_VOICE_NAMES.has(name.toLowerCase())) return this.miss();
    const title = name[0].toUpperCase() + name.slice(1).toLowerCase();
    return { say: `${title} isn't installed on this iPhone. ${WHERE_VOICES_ARE} Not every iPhone offers every voice. Once it's there, say "use ${title}".` };
  }

  private listVoices(): Turn {
    const options = this.voices();
    if (!options.length) return { say: `I'm using your iPhone's default voice. ${WHERE_VOICES_ARE}` };
    const names = options.slice(0, 6).map((v) => v.name);
    const more = options.length > 6 ? `, and ${options.length - 6} more` : '';
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')}${more ? '' : ' and'} ${names[names.length - 1]}${more}` : names[0];
    return { say: `You have ${options.length === 1 ? 'one English voice' : `${options.length} English voices`}: ${list}. Say "change voice" to hear them, or "use" and a name.` };
  }

  private whichVoice(): Turn {
    const id = this.deps.voice.current?.();
    const v = this.voices().find((o) => o.id === id);
    return { say: v ? `This is ${describeVoice(v)}.` : "This is your iPhone's default voice." };
  }

  private confirmFirst(kind: 'archive' | 'trash' | 'sign_out'): Turn {
    if (kind !== 'sign_out' && !this.open) return this.miss();
    this.expect = kind;
    if (kind === 'sign_out') {
      const draft = this.composer.draftName || this.composer.parkedName;
      return { say: draft ? `Sign out of Gmail? Your unsent draft to ${draft} would be lost.` : 'Sign you out of Gmail?' };
    }
    const whose = `${spokenName(this.open!.from)}'s email`;
    this.asked = { kind, id: this.open!.id };
    if (kind === 'trash') {
      const about = shortSubject(this.open!.subject);
      return { say: `Move ${whose}${about ? `, ${about},` : ''} to the trash?` };
    }
    return { say: `Do you want me to archive ${whose}?` };
  }

  // Only ever on request. Short, about where they are, and no list to memorise.
  private help(): Turn {
    // A question is waiting: help is how to answer it, ending with it, so that
    // the next "yes" or name still counts.
    if (this.choice) return { say: `Say a name, or never mind. ${this.which(this.choice.options)}` };
    if (this.expect && this.vital.expect === this.expect) return { say: `Say yes, or no to leave things as they are. ${this.vital.say}` };
    if (this.open) return { say: `You're on ${spokenName(this.open.from)}'s email. Ask me about it, tell me what to write back, or say next.` };
    if (this.list.length) return { say: 'Give me a name or a number and I\'ll tell you what it says. Or ask for all of them, or your other tabs.' };
    return { say: `Ask what's new, or tell me who to write to and what to say. Nothing goes until I've read it back and you say send. ${this.voiceOver ? 'Double-tap' : 'Tap'} to interrupt me.` };
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  // What a person would tell you about your inbox: how many, then whichever
  // emails ask for something, in the sender's own words.
  private async checkInbox(): Promise<Turn> {
    const found = await this.findUnread();
    if ('say' in found) return found;
    const turn = await this.brief(found.refs, found.count);
    return { ...turn, say: `${turn.say}${found.missed}` };
  }

  private async brief(refs: MessageRef[], count: string): Promise<Turn> {
    const sample = refs.slice(0, BRIEF_SAMPLE);
    const { messages, looked: seen } = await this.newest(sample);
    const notes = messages.map(note);
    if (!notes.length) return this.listPage(count);
    const top = highlights(notes);
    const named = top.length ? top : refs.length <= 3 ? notes : notes.slice(0, 1);
    const first = new Set(named.map((n) => n.message.id));
    // Put what's mentioned first, so "the second one" is the second one spoken.
    this.list = [...named.map((n) => ({ id: n.message.id, threadId: n.message.threadId })), ...refs.filter((r) => !first.has(r.id))];
    this.listedUpTo = named.length;
    this.mentioned = named.map((n) => n.message.id);
    this.expect = 'read_first';

    if (refs.length === 1) {
      this.expect = null;
      const turn = await this.gist();
      return after(count, turn);
    }
    const rest = refs.length - named.length;
    const looked = refs.length > seen || this.listHasMore ? `the newest ${seen === 1 ? 'one' : seen}` : '';
    const others = notes.filter((n) => !first.has(n.message.id));
    if (!top.length) {
      const quick = `I didn't spot a question or a deadline${looked ? ` in ${looked}` : ''}.`;
      if (!rest) return { say: `${count} ${nameThem(named.map((n) => n.message))}. ${quick}` };
      return { say: `${count} ${quick} The newest is from ${nameThem([named[0].message])}.${alsoFrom(others)}` };
    }
    const lines = top.map((n) => pointLine(n, n.digest.points[0], this.now)).join(' ');
    const also = !rest ? '' : rest <= 2 && others.length === rest ? ` There's also ${nameThem(others.map((n) => n.message))}.` : `${alsoFrom(others)}${looked ? ` That's from ${looked}.` : ''}`;
    return { say: `${count} ${lines}${also}` };
  }

  private async listInbox(): Promise<Turn> {
    // Already told them about these: keep the same order and numbers.
    if (this.listKind === 'unread' && this.mentioned.length) {
      this.listedUpTo = 0;
      return this.listPage('');
    }
    const found = await this.findUnread();
    if ('say' in found) return found;
    const turn = await this.listPage(found.count);
    return { ...turn, say: `${turn.say}${found.missed}` };
  }

  // Main inbox first, but never "all caught up" while any inbox mail is
  // unread or any category failed to load. `missed` says which weren't checked.
  private async findUnread(): Promise<{ refs: MessageRef[]; count: string; missed: string } | Turn> {
    this.heardTabs.clear();
    const [main, tabCheck] = await Promise.all([
      this.deps.mail.unread(50),
      this.unreadTabs(),
    ]);
    const { tabs, failed, authError, firstError } = tabCheck;
    if (authError) throw authError;
    if (main.refs.length) {
      const split = tabs.length > 0 || failed.length > 0;
      const where = split ? ' in your main inbox' : '';
      this.setList('unread', main.refs, main.hasMore, where);
      const missed = failed.length > 0 && failed.length < TABS.length ? ` I couldn't check ${describeTabNames(failed)} right now.` : '';
      return { refs: main.refs, count: this.countLine(main, `${where}${tabs.length ? `, plus ${describeTabs(tabs)}` : ''}`), missed };
    }
    this.setList('unread', [], false);
    if (tabs.length) {
      this.expect = 'read_tabs';
      const unavailable = failed.length ? ` I couldn't check ${describeTabNames(failed)} right now.` : '';
      return { say: `Nothing new in your main inbox, but you have ${describeTabs(tabs, 'unread email')}.${unavailable}` };
    }
    if (failed.length === TABS.length && firstError) throw firstError;
    if (failed.length > 0) {
      this.gmailFailed = true;
      return { say: `Nothing new in your main inbox, but I couldn't check ${describeTabNames(failed)} right now, so the check isn't complete. Try again in a moment.` };
    }
    // Last look, in case something is unread that Gmail filed under no tab.
    const rest = await this.deps.mail.unreadAnywhere(50);
    if (!rest.refs.length) return { say: "You're all caught up. No unread email." };
    this.setList('unread', rest.refs, rest.hasMore);
    return { refs: rest.refs, count: this.countLine(rest, ''), missed: '' };
  }

  private countLine({ refs, hasMore }: { refs: MessageRef[]; hasMore: boolean }, where: string): string {
    if (refs.length === 1 && !hasMore) return `You have one unread email${where}.`;
    return `You have ${countOf(refs.length, hasMore)} unread emails${where}.`;
  }

  private setList(kind: 'unread' | 'search', refs: MessageRef[], hasMore: boolean, place = '') {
    this.list = refs;
    this.listKind = kind;
    this.listHasMore = hasMore;
    this.listPlace = place;
    this.summaries.clear();
    this.listedUpTo = 0;
    // "Reply" after hearing a new list must not go to the email from before it.
    this.leave();
    this.mentioned = [];
  }

  // ─── What we're talking about ──────────────────────────────────────────────

  private leave(): void {
    if (this.open) this.visited.push({ id: this.open.id, threadId: this.open.threadId });
    this.visited = this.visited.slice(-20);
    this.open = null;
    this.openIndex = -1;
    this.gistOf = null;
  }

  // Make an email the subject of the conversation, read or not.
  private enter(message: MailMessage, index: number, goingBack = false): void {
    if (this.open?.id !== message.id) {
      if (goingBack) this.open = null;
      this.leave();
    }
    this.open = message;
    this.saidKept = false;
    this.lastOpen = message;
    this.openIndex = index;
    const speakable = toSpeakable(message.body);
    const count = message.attachments?.length ?? 0;
    this.openHasReadableText = Boolean(speakable);
    this.parts = speakable
      ? this.splitParts(count ? `${speakable} This email also has ${count === 1 ? 'an attachment' : `${count} attachments`}, which I can't read yet.` : speakable)
      : [unreadableBody(message)];
    this.partIndex = 0;
    this.openMarkedRead = !message.unread;
    this.openInterrupted = false;
    this.openResumePart = 0;
    this.openResumeWord = 0;
    this.openPaused = false;
    this.openUnheard = false;
  }

  private summaryOf(id: string): MailSummary | null {
    return this.cache.get(id) ?? this.summaries.get(id) ?? null;
  }

  // Every email whose sender Tyto has already loaded, mentioned ones first.
  private known(): MailSummary[] {
    const ids = [...(this.open ? [this.open.id] : []), ...this.mentioned, ...this.list.map((r) => r.id), ...this.visited.map((r) => r.id)];
    return Array.from(new Set(ids)).map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
  }

  private async fetch(ref: MessageRef): Promise<MailMessage> {
    const message = this.cache.get(ref.id) ?? (await this.deps.mail.message(ref.id));
    this.cache.set(message.id, message);
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value!);
    return message;
  }

  // A few at a time. One that has since been deleted is skipped.
  private async fetchAll(refs: MessageRef[], out: (MailMessage | null | undefined)[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < refs.length) {
        const i = next++;
        try {
          out[i] = await this.fetch(refs[i]);
        } catch (e) {
          if (!(e instanceof GmailError && e.code === 'not_found')) throw e;
          out[i] = null;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, refs.length) }, worker));
  }

  // The newest emails that arrive in time, with no gaps, so "the newest five"
  // is true. One that fails to load shortens the briefing; it doesn't end it.
  private async newest(refs: MessageRef[]): Promise<{ messages: MailMessage[]; looked: number }> {
    const turn = this.generation;
    const release = this.releaseTurn;
    const out: (MailMessage | null | undefined)[] = refs.map(() => undefined);
    let failure: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.fetchAll(refs, out).catch((e) => { failure = e; }),
      new Promise<void>((done) => { timer = setTimeout(done, BRIEF_PATIENCE_MS); }),
    ]);
    clearTimeout(timer);
    if (turn !== this.generation) {
      release?.();
      await new Promise(() => {});
    }
    if (failure instanceof GmailError && (failure.code === 'signed_out' || failure.code === 'auth')) throw failure;
    const gap = out.indexOf(undefined);
    const loaded = gap < 0 ? out : out.slice(0, gap);
    return { messages: loaded.filter((m): m is MailMessage => !!m), looked: loaded.length };
  }

  // Do something with the email under discussion; if it isn't clear which that
  // is, ask rather than guess.
  private async withFocus(act: (n: Noted) => Promise<Turn>): Promise<Turn> {
    if (this.open) return act(note(this.open));
    const options = this.mentioned.map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
    const go = async (m: MailSummary) => {
      const message = await this.fetch(m);
      this.enter(message, this.list.findIndex((r) => r.id === m.id));
      return act(note(message));
    };
    if (!options.length) options.push(...this.held);
    if (options.length === 1) return go(options[0]);
    if (options.length > 1) return this.askWhich(options, go);
    return (this.expect = 'whose', { say: 'Whose email?' });
  }

  private askWhich(options: MailSummary[], act: Choice['act'], asked = 0): Turn {
    this.choice = { options, act, asked };
    this.rivals = options;
    return { say: this.which(options) };
  }

  // How many times running this same question has been put to them.
  private timesAsked(options: MailSummary[]): number {
    const about = options.map((m) => m.id).join();
    const again = this.put.about === about && this.turnCount - this.put.at <= 2;
    this.put = { about, at: this.turnCount, times: again ? this.put.times + 1 : 0 };
    return this.put.times;
  }

  // The same question again means they couldn't answer it from the names, so
  // say what each email is, then number them.
  private which(options: MailSummary[]): string {
    const times = this.timesAsked(options);
    if (!times || options.length < 2) return whichQuestion(options);
    const labels = options.map((m) => `${spokenName(m.from)}${about(m) ? `, about ${about(m)}` : ''}`);
    return times === 1
      ? `Which one: ${labels.slice(0, -1).join('; ')}; or ${labels[labels.length - 1]}?`
      : `${labels.map((l, i) => `${capital(NUMBERS[i])} is ${l}`).join('. ')}. Which number?`;
  }

  private async answerChoice(choice: Choice, said: string, local: Command | null): Promise<Turn | null> {
    if (local && !['open', 'find', 'gist', 'other', 'yes', 'check_tabs'].includes(local.kind)) return null;
    const i = pick(choice.options, said);
    if (i >= 0) return choice.act(choice.options[i]);
    if (local?.kind === 'yes') return choice.asked ? null : this.askWhich(choice.options, choice.act, 1);
    // Neither of those, but one Tyto knows about.
    const known = this.known();
    const j = pick(known, said);
    if (j >= 0) return choice.act(known[j]);
    // Somebody else's name is somebody else, not a word in one of these.
    const name = bare(said).replace(/^(?:the )?(?:one |email )?from /, '');
    if (name !== bare(said) || !/\s/.test(name)) return await this.bySender(name, choice.act, false, true) ?? null;
    // "The one about Friday", when only the email itself says Friday.
    const bodies = await Promise.all(choice.options.map((m) => this.fetch(m).catch(() => null)));
    const k = bodies.every(Boolean) ? pickByText(bodies as MailMessage[], said) : -1;
    return k >= 0 ? choice.act(choice.options[k]) : null;
  }

  // "The gas one" for Gus: one letter out, and only one person it could be.
  // For hearing an email only; whose it is gets said before anything else.
  private soundsLike(name: string, act: Choice['act']): Promise<Turn> | null {
    const near = this.known().filter((m) => oneLetterOut(spokenName(m.from), plainName(name)));
    return near.length && near.every((m) => !differentSenders(m, near[0], '')) ? act(near[0]) : null;
  }

  // Do something with the email they mean, whoever's it is.
  private async withThe(who: Whose, act: Choice['act']): Promise<Turn> {
    const known = this.known();
    const i = pickExactly(known, who.name);
    if (i >= 0) return act(known[i]);
    const from = await this.bySender(who.name, act);
    if (from) return from;
    const described = await this.findDescribed(undefined, plainName(who.name), who.also ?? [], act);
    return described ?? this.nowhere(`from ${who.name}`, who.name);
  }

  private nowhere(describe: string, who: string): Turn {
    return { say: `I couldn't find any email ${describe}.`, notFound: who };
  }

  // A name misheard is the commonest reason for finding nothing, and saying it
  // again rarely helps. Hearing the names there are does. And whoever was being
  // discussed before, "him" isn't them any more.
  private async offerOthers(lost: Turn, wanted: Choice['act'] | null): Promise<Turn> {
    const heard = this.known();
    this.leave();
    this.mentioned = [];
    const waiting = await this.whoWrote();
    if (!/ from /.test(lost.say)) { // a topic, not a person
      const fits = waiting.filter((m) => soundsLikeSender(m, lost.notFound ?? ''));
      if (fits.length > 1) return this.askWhich(fits, wanted ?? this.lostAct ?? ((m: MailSummary) => this.tell(m)));
      if (!fits.length) return lost;
      this.guessed = fits[0].id;
      this.rivals = fits;
      return this.mightBe(fits[0], wanted);
    }
    // "My daughter" may well be someone they've already heard from.
    const described = PEOPLE_WORDS.test(lost.say);
    const everyone = described
      ? [...waiting, ...heard].filter((m, i, all) => all.findIndex((o) => !differentSenders(o, m, '')) === i)
      : waiting;
    // "That girl" isn't a streaming service.
    const real = everyone.filter((m) => !m.from || !isAutomated(m.from));
    const human = described ? real.filter((m) => m.from && soundsHuman(m.from)).slice(0, 3) : [];
    // "The eye people", and one of them is Larkfield Eye Clinic.
    const clues = (lost.say.match(/ from (.+?)\.(?: |$)/)?.[1] ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !NO_CLUE.has(w));
    const exact = everyone.filter((m) => clues.some((w) => (m.from?.name ?? '').toLowerCase().split(/[^a-z]+/).includes(w)));
    // Or whoever it sounds like: "Kaz" for Caz, "the foodbank" for Mei there.
    const named = exact.length ? exact : everyone.filter((m) => soundsLikeSender(m, clues.join(' ')));
    if (!described && named.length === 1) {
      this.guessed = named[0].id;
      this.rivals = named;
      return this.mightBe(named[0], wanted);
    }
    // A shop is never offered as somebody's daughter: the next thing they say
    // could be a message to her.
    if (described && !human.length) return (this.expect = 'whose', { say: `${lost.say} What's their name?` });
    const near = described ? [] : real.filter((m) => nearlyNamed(m, clues.join(' ')));
    const people = human.length ? human : near.length === 1 ? near : real.length ? real : everyone;
    if (!people.length) return lost;
    const act = wanted ?? this.lostAct ?? ((m: MailSummary) => this.tell(m));
    this.choice = { options: people, act, asked: 0 };
    this.rivals = people;
    this.timesAsked(people);
    return { say: `${lost.say} There's email from ${this.names(people)}.${people.length > 1 ? ' One of those?' : ' That one?'}` };
  }

  // Said to be a guess once. Asked more about the same one, they've accepted it.
  private lastGuess = '';
  private async mightBe(m: MailSummary, wanted: Choice['act'] | null): Promise<Turn> {
    const again = this.lastGuess === m.id;
    this.lastGuess = m.id;
    const turn = await (wanted ?? this.lostAct ?? ((x: MailSummary) => this.tell(x)))(m);
    return again ? turn : after('This might be it.', turn);
  }

  // Up to three different people with email waiting.
  private async whoWrote(): Promise<MailSummary[]> {
    const refs = this.list.length ? this.list : (await this.deps.mail.unread(4)).refs;
    const recent = refs.length ? await this.deps.mail.summaries(refs.slice(0, 4)) : [];
    return recent.filter((m, i) => recent.findIndex((o) => !differentSenders(o, m, '')) === i).slice(0, 3);
  }

  private names(people: MailSummary[]): string {
    const names = people.map((m) => spokenName(m.from));
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  }

  private async tell(m: MailSummary): Promise<Turn> {
    const message = await this.fetch(m);
    this.enter(message, this.list.findIndex((r) => r.id === m.id));
    return this.tellGist(note(message));
  }

  // The newest email from someone, or a question if two people fit the name.
  // `newest`: take the latest from anyone of that name instead of asking
  // which; the others stay one "no, the other one" away.
  private async bySender(asked: string, act: Choice['act'], newest = false, strict = false): Promise<Turn | null> {
    const name = plainName(asked);
    this.lostAct = act;
    // "The other Sarah."
    const another = name.match(/^(?:the )?other (.+)$/);
    if (another) {
      const notThis = (m: MailSummary) => isFrom(m, another[1]) && (!this.lastOpen || differentSenders(m, this.lastOpen, ''));
      const known = this.known().filter(notThis);
      const rest = known.length ? known : (await this.deps.mail.summaries(await this.deps.mail.search(`from:${another[1]} -in:sent`, 8))).filter(notThis);
      if (rest.length && rest.every((m) => !differentSenders(m, rest[0], ''))) return act(rest[0]);
      return this.bySender(another[1], act, newest, strict);
    }
    const among = (found: MailSummary[]): Promise<Turn> | Turn => {
      const people = found.filter((m, i) => found.findIndex((o) => !differentSenders(o, m, name)) === i);
      this.rivals = people;
      if (newest && people.length > 1) return act([...found].sort((x, y) => y.date - x.date)[0]);
      return people.length > 1 ? this.askWhich(people.slice(0, 4), act) : act(found[0]);
    };
    const known = this.known().filter((m) => isFrom(m, name));
    const talkedAbout = known.filter((m) => m.id === this.open?.id || this.mentioned.includes(m.id));
    if (talkedAbout.length) return among(talkedAbout);
    if (known.length) return among(known);
    const refs = await this.deps.mail.search(`from:${/\s/.test(name) ? `"${name}"` : name} -in:sent`, 5);
    if (!refs.length) return null;
    const loose = await this.deps.mail.summaries(refs);
    // Gmail also finds Adriana for "Adrian".
    const whole = loose.filter((m) => isFrom(m, name));
    const found = whole.length || strict ? whole : loose;
    return found.length ? among(found) : null;
  }

  // ─── Saying what an email is about ─────────────────────────────────────────

  private async gist(sender?: string, newest = false, also: string[] = []): Promise<Turn> {
    if (!sender) return this.withFocus((n) => this.tellGist(n));
    const tell = async (m: MailSummary) => {
      const message = await this.fetch(m);
      this.enter(message, this.list.findIndex((r) => r.id === m.id));
      return this.tellGist(note(message));
    };
    if (DAY.test(sender)) return this.find(sender);
    // "The rota one": what it's about rather than who it's from.
    const i = pickExactly(this.known(), sender);
    if (i >= 0) return tell(this.known()[i]);
    const turn = await this.bySender(sender, tell, newest) ?? (also.length ? await this.findDescribed(undefined, plainName(sender), also, tell) : null);
    return turn ?? this.soundsLike(sender, tell) ?? this.nowhere(`from ${sender}`, sender);
  }

  private async tellGist(n: Noted): Promise<Turn> {
    if (this.readsInFull || this.gistOf === n.message.id) return this.readOpen(0);
    const { say, whole } = this.mainPoint(n);
    this.introduced = { id: n.message.id, turn: this.turnCount };
    if (whole) {
      // Hearing all of it counts as reading it; being cut off doesn't.
      const id = n.message.id;
      const readable = this.openHasReadableText;
      return { say, onSpoken: (outcome) => { if (outcome === 'done' && readable && this.open?.id === id) this.markHeard(); } };
    }
    this.gistOf = n.message.id;
    this.expect = 'read_full';
    return { say: `${say}${this.andWhen(n)} There's more.` };
  }

  // "Would you like to come for supper next week?" isn't the point without
  // "Thursday at half past six". Their sentence for it, when the main point has
  // no time in it and the email plainly gives one.
  private andWhen({ message, digest }: Noted): string {
    const [point] = digest.points;
    if (!point || digest.bulk) return '';
    const found = detailsIn(message, this.now).filter((d) => d.kind === 'time');
    if (!found.length || found.some((d) => point.quote.includes(d.sentence) || d.sentence.includes(point.quote))) return '';
    const dated = dateSentences(digest).filter((s) => found.some((d) => d.sentence === s) && detailsIn({ ...message, body: s }, this.now).some((d) => d.kind === 'day'));
    return dated.length ? ` And: “${clip(dated[0]).text}”` : '';
  }

  private get readsInFull(): boolean {
    return this.inFull ?? this.deps.reading?.inFull() ?? false;
  }

  private mainPoint(n: Noted): { say: string; whole: boolean } {
    const { message, digest } = n;
    const body = toSpeakable(message.body);
    const when = spokenTime(message.date, this.now);
    const files = message.attachments?.length ?? 0;
    if (!body) return { say: `From ${spokenName(message.from)}, ${when}. ${unreadableBody(message)}`, whole: true };
    if (body.length <= SHORT_EMAIL) {
      const also = files ? ` It also has ${files === 1 ? 'an attachment' : `${files} attachments`}, which I can't read yet.` : '';
      return { say: `${spokenName(message.from)} wrote, ${when}: “${body}”${also}`, whole: true };
    }
    const point = digest.points[0];
    if (point) return { say: `${pointLine(n, point, this.now, false)}`, whole: false };
    const start = clip(digest.sentences[0] ?? body);
    const what = digest.bulk ? `This looks like an automated email from ${spokenName(message.from)}${about(message) ? `, about ${about(message)}` : ''}.` : `${spokenName(message.from)} wrote a longer email, ${when}${about(message) ? `, about ${about(message)}` : ''}.`;
    return { say: `${what} It starts: “${start.text}”`, whole: false };
  }

  // Tyto can quote an email; it can't know what someone had in mind.
  private meaningOf({ message, digest }: Noted): string {
    const body = toSpeakable(message.body);
    if (body.length <= SHORT_EMAIL) return `All ${spokenName(message.from)} wrote was: “${body}”`;
    const point = digest.points[0];
    const name = spokenName(message.from);
    if (!point) return `${name} doesn't spell it out. Want me to read it again?`;
    return `Here's how ${name} put it: “${around(digest, point.index)}”`;
  }

  private isAThing(name: string): boolean {
    if (PEOPLE_WORDS.test(`from ${/^(?:the|my|that|this|his|her|their) /.test(name) ? name : `the ${name}`}`)) return false;
    return /^(?:the|that|this|those|these|a|an) /.test(name) || this.heardNow.includes(` the ${name.toLowerCase()}`);
  }

  // The sentences that answer "when", best first. "What time do lessons finish"
  // wants the one with a time in it; "when is the midterm", the one about that.
  private whenLines({ message, digest }: Noted, about = ''): string[] {
    const dated = dateSentences(digest);
    const clock = /\bwhat time\b/.test(this.heardNow);
    const timed = new Set(clock ? detailsIn(message, this.now).filter((d) => d.kind === 'time').map((d) => d.sentence) : []);
    // Whose email it is says nothing about which line of it answers.
    const sender = new Set(normalize(message.from?.name ?? '').split(' '));
    const asked = Array.from(new Set(`${this.heardNow} ${about}`.split(' '))).filter((w) => w.length > 3 && !WHEN_WORDS.has(w) && !sender.has(w));
    const says = (s: string, w: string) => mentions(s, w) || (w.length > 4 && new RegExp(`\\b${w.replace(/(?<=\w{3})(?:ing|ed|es|s)$/, '').replace(/[^a-z0-9]/g, '.')}`, 'i').test(s));
    const pool = Array.from(new Set([...dated, ...timed])).map((s) => ({ s, hits: (timed.has(s) ? 10 : 0) + asked.filter((w) => says(s, w)).length }));
    const best = Math.max(0, ...pool.map((x) => x.hits));
    // "When is the bonfire?" "It won't be held this year." Not somebody else's day.
    const topical = best % 10 || clock ? [] : digest.sentences.filter((s) => asked.some((w) => w.length > 4 && says(s, w)));
    if (topical.length === 1) return topical;
    const ranked = pool.sort((a, b) => b.hits - a.hits);
    return (best >= 10 ? ranked.filter((x) => x.hits === best) : ranked).slice(0, 2).map((x) => x.s);
  }

  private answerAbout(n: Noted, aspect: 'when' | 'need' | 'who' | 'else', about = ''): string {
    const { message, digest } = n;
    const name = spokenName(message.from);
    if (aspect === 'else') {
      // Everything it asks for beyond the point they were given first.
      const rest = digest.points.slice(1).filter((p) => p.kind !== 'change').slice(0, 3);
      if (rest.length) return rest.map((p, i) => pointLine(n, p, this.now, false).replace(/^(.+?) is asking /, i ? 'And ' : '$1 also asked ')).join(' ');
      const short = toSpeakable(message.body).length <= SHORT_EMAIL;
      return short ? 'No, that was all of it.' : `Not that I can see. There's more in ${name}'s email if you want it read out.`;
    }
    const sent = spokenTime(message.date, this.now);
    if (aspect === 'who') return `It's from ${name}${message.from?.name ? `, at ${message.from.email}` : ''}, sent ${sent}.`;
    const quotes = aspect === 'when'
      ? this.whenLines(n, about)
      : digest.points.filter((p) => p.kind !== 'change').slice(0, 2).map((p) => p.quote);
    if (!quotes.length) {
      return aspect === 'when'
        ? `I don't see a date or time in ${name}'s email. It was sent ${sent}.`
        : `I don't see a question or a request in ${name}'s email, but I could be missing something. I can read it all if you like.`;
    }
    // "Tomorrow" only means something if you know when it was written.
    // Better still, worked out: "tomorrow" in yesterday's email is today.
    const relative = aspect === 'when' ? quotes.join(' ').match(/\b(?:today|tonight|tomorrow)\b/i)?.[0] : undefined;
    const means = relative ? dayNow(relative, message.date, this.now) : null;
    const now = means && means.toLowerCase() !== relative?.toLowerCase() ? ` So that means ${means}.` : '';
    return `${name} wrote, ${sent}: ${quotes.map((q) => `“${q}”`).join(' And: ')}${now}`;
  }

  private async other(): Promise<Turn> {
    const current = this.open?.id;
    // "Which David?" was settled and that email has gone. "The other one" is
    // the David it didn't go to.
    const unchosen = this.people.filter((p) => p.email !== this.wroteTo);
    if (!current && !this.mentioned.length && !this.held.length && unchosen.length === 1 && this.people.length === 2) {
      const [ref] = await this.deps.mail.search(`from:${unchosen[0].email}`, 1);
      if (!ref) return { say: `I couldn't find any email from ${spokenName(unchosen[0])}.` };
      const [m] = await this.deps.mail.summaries([ref]);
      return this.tell(m);
    }
    if (current && this.rivals.some((m) => m.id === current)) {
      const rivalOthers = this.rivals.filter((m) => m.id !== current);
      if (rivalOthers.length === 1) return this.openMessage(rivalOthers[0], this.list.findIndex((r) => r.id === rivalOthers[0].id));
      if (rivalOthers.length > 1) return this.askWhich(rivalOthers, (m) => this.openMessage(m, this.list.findIndex((r) => r.id === m.id)));
    }
    const others = this.mentioned.filter((id) => id !== current);
    const id = current && others.length === 1 ? others[0] : undefined;
    // Two invoices from Sandra: the other one is her other one.
    const open = this.open;
    const same = open && !id ? this.known().filter((m) => m.id !== current && !differentSenders(m, open, '')) : [];
    if (same.length === 1) return this.openMessage(same[0], this.list.findIndex((r) => r.id === same[0].id));
    const back = !id && current ? this.visited[this.visited.length - 1] : undefined;
    const ref = id ? this.list.find((r) => r.id === id) : back;
    if (ref) return this.openMessage(ref, this.list.findIndex((r) => r.id === ref.id));
    if (!current) return this.withFocus(async () => this.readOpen(0));
    // Whoever they mean, it isn't this one: "tell him" mustn't go here either.
    this.leave();
    this.mentioned = [];
    return (this.expect = 'whose', { say: 'Which other one?' });
  }

  // Unread mail in the tabs not listed yet; partial failures are reported rather
  // than hiding available tabs or claiming the inbox is empty.
  private async unreadTabs(): Promise<{ tabs: TabUnread[]; failed: Tab[]; authError: GmailError | null; firstError: unknown }> {
    const remaining = TABS.filter((t) => !this.heardTabs.has(t));
    const settled = await Promise.allSettled(
      remaining.map(async (tab) => ({ tab, ...(await this.deps.mail.unreadInTab(tab, 50)) })),
    );
    const tabs: TabUnread[] = [];
    const failed: Tab[] = [];
    let authError: GmailError | null = null;
    let firstError: unknown = null;
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        if (result.value.refs.length > 0) tabs.push(result.value);
      } else {
        failed.push(remaining[i]);
        if (firstError === null) firstError = result.reason;
        if (result.reason instanceof GmailError && (result.reason.code === 'signed_out' || result.reason.code === 'auth')) {
          authError ??= result.reason;
        }
      }
    });
    return { tabs, failed, authError, firstError };
  }

  // One tab by name, or everything in the tabs not listed yet.
  private async checkTabs(tab?: Tab): Promise<Turn> {
    if (tab) {
      const found = await this.deps.mail.unreadInTab(tab, 50);
      const place = ` in ${TAB_NAME[tab]}`;
      if (!found.refs.length) return { say: `No unread email${place}.` };
      this.heardTabs.add(tab);
      this.setList('unread', found.refs, found.hasMore, place);
      return this.listPage(this.countLine(found, place));
    }
    const { tabs, failed, authError } = await this.unreadTabs();
    if (authError) throw authError;
    if (!tabs.length) {
      if (failed.length) {
        this.gmailFailed = true;
        return { say: `I couldn't check ${describeTabNames(failed)} right now. Try again in a moment.` };
      }
      return { say: 'No more unread email in your other tabs.' };
    }
    tabs.forEach((t) => this.heardTabs.add(t.tab));
    this.setList('unread', tabs.flatMap((t) => t.refs), tabs.some((t) => t.hasMore), ' in your other tabs');
    const turn = await this.listPage('From your other tabs:');
    if (failed.length) {
      return { ...turn, say: `${turn.say} I couldn't check ${describeTabNames(failed)} right now.` };
    }
    return turn;
  }

  // The unread list ran out. Say so, and offer whatever other tabs still hold.
  private async endOfList(): Promise<Turn> {
    const done = this.listHasMore
      ? "That's the last one I loaded. There are more if you check again."
      : `That was the last unread email${this.listPlace}.`;
    const { tabs, failed, authError } = await this.unreadTabs();
    if (authError) throw authError;
    if (!tabs.length) {
      if (failed.length === TABS.length) return { say: `${done} I couldn't check your other tabs just now.` };
      if (failed.length) return { say: `${done} I couldn't check ${describeTabNames(failed)} just now.` };
      return { say: done };
    }
    this.expect = 'read_tabs';
    const unavailable = failed.length ? ` I couldn't check ${describeTabNames(failed)} just now.` : '';
    return { say: `${done} You also have ${describeTabs(tabs)}.${unavailable}` };
  }

  private async listPage(intro: string): Promise<Turn> {
    const start = this.listedUpTo;
    const page = this.list.slice(start, start + PAGE_SIZE);
    const fetched = await this.deps.mail.summaries(page.filter((r) => !this.summaries.has(r.id)));
    fetched.forEach((s) => this.summaries.set(s.id, s));
    const lines = page.map((ref, i) => {
      const s = this.summaries.get(ref.id);
      if (!s) return `${start + i + 1}, an email I couldn't load.`;
      return `${start + i + 1}, ${spokenName(s.from)}: ${shortSubject(s.subject)}, ${spokenTime(s.date, this.now)}.`;
    });
    this.listedUpTo = start + page.length;
    const remaining = this.list.length - this.listedUpTo;
    if (start === 0) this.expect = 'read_first';
    const tail = remaining > 0 ? `And ${remaining} more.` : '';
    return { say: `${intro} ${lines.join(' ')} ${tail}`.trim() };
  }

  private async continue(): Promise<Turn> {
    // They tapped while emails were being read one after another, and now want
    // it to go on.
    if (this.heldStream) this.nonStop = true;
    this.heldStream = false;
    if (this.open && this.openInterrupted) return this.readOpen(this.openResumePart, this.openResumeWord);
    if (this.open && this.nonStop && this.partIndex >= this.parts.length - 1) return (await this.advance()) ?? { say: '' };
    if (this.open && this.partIndex < this.parts.length - 1) return this.readOpen(this.partIndex + 1);
    if (this.list.length && this.listedUpTo < this.list.length) return this.listPage('');
    if (this.open && this.openIndex >= 0 && this.openIndex < this.list.length - 1) return this.next();
    if (!this.list.length) return this.checkInbox();
    return this.listKind === 'unread' ? this.endOfList() : { say: "That's everything in the list." };
  }

  // After a pause, "resume" goes back to the email that was open. Unlike
  // "continue" it never moves on to another one.
  private resume(): Turn | Promise<Turn> {
    if (!this.open) return this.list.length ? { say: this.place() } : { say: "There's nothing to go back to." };
    if (this.openInterrupted || this.partIndex < this.parts.length - 1) return this.continue();
    return { say: `${this.place()} You've heard all of it.` };
  }

  private async readAll(): Promise<Turn> {
    if (!this.list.length) {
      const found = await this.findUnread();
      if ('say' in found) return found;
    }
    // One they've only heard the main point of still gets read.
    const from = this.open && this.openIndex >= 0 ? this.openIndex + (this.gistOf === this.open.id ? 0 : 1) : 0;
    if (from >= this.list.length) return this.endOfList();
    this.nonStop = true;
    this.heldStream = false;
    this.leadIn = `I'll read them one after another. ${this.voiceOver ? 'Double-tap' : 'Tap the screen'} to stop. `;
    return this.openAt(from);
  }

  private async openAt(index: number): Promise<Turn> {
    if (!this.list.length) {
      // "Number three" without a list: check the inbox first, then open it.
      const listed = await this.findUnread();
      if ('say' in listed) return listed;
    }
    if (index < 0) return { say: "That's the first one." };
    if (index >= this.list.length) {
      return { say: this.list.length === 1 ? 'There is only one email in the list.' : `There are only ${this.list.length} in the list.` };
    }
    return this.openMessage(this.list[index], index);
  }

  private async openMessage(ref: MessageRef, index: number, goingBack = false): Promise<Turn> {
    this.enter(await this.fetch(ref), index, goingBack);
    this.openUnheard = true;
    // Never mark read on fetch — mark read only after verified final playback
    // completes ('done') or when the user explicitly asks.
    return this.readOpen(0);
  }

  private markHeard(): void {
    const m = this.open!;
    if (this.openMarkedRead || !m.unread || !this.deps.account.canModify()) return;
    const set = (unread: boolean) => {
      this.cache.set(m.id, { ...m, unread });
      if (this.open?.id === m.id) {
        this.open = { ...this.open, unread };
        this.openMarkedRead = !unread;
      }
    };
    set(false);
    this.deps.mail.markRead(m.id).catch(() => set(true));
  }

  private headerOf(m: MailMessage): string {
    return `From ${spokenName(m.from)}, ${spokenTime(m.date, this.now)}. Subject: ${shortSubject(m.subject, 20)}. `;
  }

  private splitParts(body: string): string[] {
    const sentences = splitSentences(body, 400);
    const parts: string[] = [];
    let current = '';
    for (const s of sentences) {
      if (current && current.length + s.length > READ_PART_CHARS) {
        parts.push(current);
        current = s;
      } else {
        current = current ? `${current} ${s}` : s;
      }
    }
    if (current) parts.push(current);
    return parts.length ? parts : [body];
  }

  private readOpen(part: number, fromWord = 0): Turn {
    const m = this.open!;
    const from = fromWord > 0 ? sentenceStart(this.parts[part], fromWord) : 0;
    this.partIndex = part;
    if (part === 0) this.gistOf = null;
    this.openResumePart = part;
    this.openInterrupted = false;
    const leadIn = this.leadIn;
    this.leadIn = '';
    const known = this.introduced.id === m.id && this.turnCount - this.introduced.turn <= 1;
    const header = part === 0 && from === 0 && !known ? this.headerOf(m) : '';
    const isLast = part >= this.parts.length - 1;
    let tail = '';
    const nonStop = this.nonStop;
    if (nonStop) {
      // Nothing to ask: the next part or email follows by itself.
    } else if (!isLast) {
      this.expect = 'keep_reading';
      tail = " There's more.";
    } else if (note(m).digest.points[0]?.kind === 'question') {
      // "Yes" after a question in an email means answer it. Nothing is said.
      this.expect = 'reply_open';
    }
    const msgId = m.id;
    const shouldMarkRead = isLast && m.unread && !this.keepUnread.has(m.id) && this.openHasReadableText && !this.openMarkedRead && this.deps.account.canModify();
    const text = from > 0 ? this.parts[part].split(/\s+/).filter(Boolean).slice(from).join(' ') : this.parts[part];
    let tip = '';
    if ((this.deps.intro?.stage() ?? 2) < 2 && countWords(text) > WORTH_CUTTING_INTO) {
      tip = `${this.voiceOver ? 'Double-tap' : 'Tap'} any time to cut in. `;
      this.deps.intro!.reached(2);
    }
    const lead = `${tip}${leadIn}${header}`;
    return {
      say: `${lead}${text}${tail}`,
      ...(nonStop ? { then: 'advance' as const } : {}),
      onSpoken: (outcome, words) => {
        if (this.open?.id !== msgId) return;
        this.openUnheard = false;
        this.openPaused = outcome === 'cancelled' || outcome === 'interrupted';
        if (nonStop && outcome === 'stopped') this.heldStream = true;
        if (outcome !== 'done') this.nonStop = false;
        if (outcome === 'done') {
          this.openInterrupted = false;
          this.openResumePart = part;
          if (shouldMarkRead && !this.openMarkedRead) {
            this.markHeard();
          }
        } else {
          // Interruption, failure, timeout, or uncertain silence: keep unread
          // and preserve this exact part so "continue" picks up here.
          this.openInterrupted = true;
          this.openResumePart = part;
          this.openResumeWord = from + Math.max(0, (words ?? 0) - countWords(lead));
        }
      },
    };
  }

  private async markOpenRead(): Promise<Turn> {
    if (!this.open && (this.mentioned.length || this.held.length)) return this.withFocus(() => this.markOpenRead());
    if (!this.open) return (this.expect = 'whose', { say: 'Whose email?' });
    if (!this.deps.account.canModify()) {
      return { say: NOT_ALLOWED };
    }
    const { id } = this.open;
    if (this.openMarkedRead || !this.open.unread) return { say: "It's already marked as read." };
    const { threadId } = this.open;
    await this.deps.mail.markRead(id);
    this.setUnread(id, false);
    this.lastAction = { kind: 'mark_read', refs: [{ id, threadId }], whose: `${spokenName(this.open.from)}'s email` };
    return { say: 'Marked as read.' };
  }

  private async dismissPendingSend(): Promise<Turn> {
    if (!this.unresolvedPendingSend) {
      return { say: "There's nothing to clear." };
    }
    await this.clearPendingSend();
    return { say: 'Okay, cleared.' };
  }

  private async next(): Promise<Turn> {
    if (!this.open || this.openIndex < 0) {
      if (this.list.length) return this.openAt(this.openIndex >= 0 ? this.openIndex + 1 : 0);
      return this.checkInbox();
    }
    if (this.openIndex >= this.list.length - 1) {
      if (this.listKind === 'search') return { say: "That was the last one I found." };
      return this.endOfList();
    }
    const gone = await this.skipGone(this.openIndex + 1);
    if (gone) return after(gone, await this.next());
    return this.openAt(this.openIndex + 1);
  }

  // Deleted elsewhere since it was listed: step over it, or "next" stops at it
  // for good. Returns what to tell them, if anything was skipped.
  private async skipGone(index: number): Promise<string> {
    let said = '';
    while (this.list[index]) {
      try {
        await this.fetch(this.list[index]);
        break;
      } catch (e) {
        if (!(e instanceof GmailError && e.code === 'not_found')) throw e;
        this.list.splice(index, 1);
        if (this.listedUpTo > index) this.listedUpTo -= 1;
        said = 'One email has been deleted or moved.';
      }
    }
    return said;
  }

  private async previous(): Promise<Turn> {
    const before = this.visited.pop();
    if (before) return this.openMessage(before, this.list.findIndex((r) => r.id === before.id), true);
    if (!this.open || this.openIndex <= 0) return { say: this.list.length ? "That's the first one." : "There's nothing before this." };
    const ref = this.list[this.openIndex - 1];
    return this.openMessage(ref, this.openIndex - 1, true);
  }

  // "The email from Sarah" opens her latest. Anything with a topic ("emails
  // from Sarah about dinner", "the lease") searches all mail and reads the
  // matches out as a numbered list — or opens the one match directly.
  private async find(who?: string, about?: string, also: string[] = []): Promise<Turn> {
    const sender = who && plainName(who);
    this.lostAct = null;
    const day = sender && !about ? sender : !sender ? about : undefined;
    if (day && DAY.test(day)) return this.findByDay(day);
    if (also.length) {
      const described = await this.findDescribed(sender, about, also, (m) => this.openMessage(m, this.list.findIndex((r) => r.threadId === m.threadId)));
      if (described) return described;
    }
    const from = sender ? `from:${/\s/.test(sender) ? `"${sender}"` : sender}` : '';
    const query = [from, about ?? '', '{in:inbox -in:sent} -in:chats'].filter(Boolean).join(' ');
    const describe = [about ? `about ${about}` : '', sender ? `from ${sender}` : ''].filter(Boolean).join(' ');
    if (!about) {
      const refs = await this.deps.mail.search(query, 5);
      if (!refs.length) return this.soundsLike(sender ?? '', (m) => this.openMessage(m, this.list.findIndex((r) => r.threadId === m.threadId))) ?? this.nowhere(describe, sender ?? '');
      const loose = await this.deps.mail.summaries(refs);
      const whole = loose.filter((m) => isFrom(m, sender ?? ''));
      const found = whole.length ? whole : loose;
      const open = (m: MailSummary) => this.openMessage(m, this.list.findIndex((r) => r.threadId === m.threadId));
      const people = found.filter((m, i) => found.findIndex((o) => !differentSenders(o, m, sender ?? '')) === i);
      this.rivals = people;
      return people.length > 1 ? this.askWhich(people.slice(0, 4), open) : open(found[0] ?? refs[0]);
    }
    const refs = await this.deps.mail.search(query, 20);
    if (!refs.length) return this.soundsLike(sender ?? about, (m) => this.openMessage(m, this.list.findIndex((r) => r.threadId === m.threadId))) ?? this.nowhere(describe, sender ?? about);
    if (refs.length === 1) return this.openMessage(refs[0], -1);
    this.setList('search', refs, refs.length >= 20);
    const count = this.listHasMore ? 'at least 20' : String(refs.length);
    return this.listPage(`I found ${count} emails ${describe}, newest first.`);
  }

  // "The email from Friday" came on Friday, or is called Friday, or is from
  // somebody of that name. All three are looked for before giving up.
  private async findByDay(day: string): Promise<Turn> {
    const word = DAY.exec(day)![2] ?? day.replace(/^(?:on )?(?:last |this )?/, '');
    const start = new Date(this.now);
    start.setHours(0, 0, 0, 0);
    const back = word === 'today' ? 0 : word === 'yesterday' ? 1
      : (start.getDay() - ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(word) + 7) % 7 || 7;
    start.setDate(start.getDate() - back);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const here = '{in:inbox -in:sent} -in:chats';
    const s = (d: Date) => Math.floor(d.getTime() / 1000);
    const found = await Promise.all([
      this.deps.mail.search(`from:${word} ${here}`, 5),
      this.deps.mail.search(`subject:${word} ${here}`, 5),
      this.deps.mail.search(`after:${s(start)} before:${s(end)} ${here}`, 20),
    ]);
    const refs = found.flat().filter((r, i, all) => all.findIndex((o) => o.threadId === r.threadId) === i);
    const name = /day$/.test(word) && word !== 'today' && word !== 'yesterday' ? capital(word) : word;
    if (!refs.length) return { say: `I couldn't find any email from ${name}, or about it.` };
    if (refs.length === 1) return this.openMessage(refs[0], -1);
    this.setList('search', refs, false);
    return this.listPage(`I found ${refs.length} emails from ${name} or about it.`);
  }

  // "My accountant", "the thing about the room": described, not named. Looks for
  // the description itself, then for words such an email would probably use,
  // and prefers whichever email the most of them point to.
  private async findDescribed(sender: string | undefined, about: string | undefined, also: string[], act: Choice['act']): Promise<Turn | null> {
    // "The property guy" again is whoever that turned out to be the first time.
    const called = plainName((sender ?? about ?? '').toLowerCase());
    const before = this.calledThat?.name === called && called ? this.summaryOf(this.calledThat.id) : null;
    if (before) return act(before);
    const own = [sender ? `from:${/\s/.test(sender) ? `"${sender}"` : sender}` : '', about ?? ''].filter(Boolean).join(' ');
    const inInbox = (q: string) => this.deps.mail.search(`${q} in:inbox -in:sent`, 5);
    const direct = own ? await inInbox(own) : [];
    const hits = new Map<string, { ref: MessageRef; score: number }>();
    if (!direct.length) {
      const found = await Promise.all(also.slice(0, 5).map((w) => inInbox(/\s/.test(w) ? `"${w}"` : w)));
      for (const refs of found) for (const ref of refs) {
        const seen = hits.get(ref.id);
        hits.set(ref.id, { ref, score: (seen?.score ?? 0) + 1 });
      }
    }
    // Asked about someone while hearing one email, they mean a different one.
    if (this.open && hits.size > 1) hits.delete(this.open.id);
    const best = Math.max(0, ...Array.from(hits.values(), (h) => h.score));
    const refs = direct.length ? direct : Array.from(hits.values()).filter((h) => h.score === best).map((h) => h.ref);
    if (!refs.length) return null;
    const found = await this.deps.mail.summaries(refs.slice(0, 4));
    const people = found.filter((m, i) => found.findIndex((o) => !differentSenders(o, m, sender ?? '')) === i);
    if (!people.length) return null;
    this.rivals = people;
    if (people.length > 1) return this.askWhich(people, act);
    this.calledThat = { name: called, id: people[0].id };
    // A guess is said to be one, so they can tell at once if it's wrong.
    if (!direct.length) this.guessed = people[0].id;
    return direct.length ? act(people[0]) : after('This might be it.', await act(people[0]));
  }

  private openSettings(): Turn {
    if (!this.deps.settings) return { say: 'Just tell me what to change: the voice, the speed, or signing out.' };
    this.composer.invalidateReview();
    this.deps.settings.open();
    // With VoiceOver on they'll be listening to it, and so would the microphone.
    if (this.voiceOver) return { say: 'Settings are open.', then: 'pause' };
    return { say: 'Settings are open. Or just tell me what to change.' };
  }

  // The reading choice was made on screen, so what they last said about it is old.
  forgetReadingChoice(): void {
    this.inFull = null;
  }

  private async previousVoice(): Promise<Turn> {
    const before = this.voices().find((v) => v.id === this.deps.voice.previous?.());
    if (!before || !this.deps.voice.choose) return { say: "I haven't changed voice yet. Want to hear the others?" };
    await this.keepVoice(before.id);
    return { say: `Okay, back to ${before.name}.` };
  }

  private async keepVoice(id: string): Promise<void> {
    this.deps.voice.preview?.(id);
    await this.deps.voice.choose?.(id);
  }

  private async openLatest(): Promise<Turn> {
    const [ref] = await this.deps.mail.search('in:inbox', 1);
    if (!ref) return { say: 'Your inbox is empty.' };
    return this.openMessage(ref, this.list.findIndex((r) => r.threadId === ref.threadId));
  }

  // ─── Acting ────────────────────────────────────────────────────────────────

  private async reply(to?: string, said?: string, also: string[] = []): Promise<Turn> {
    // Everything they've said to write since Tyto started asking who it's for.
    // A new message to somebody named is a new message, not more of the last.
    // "Yes please, tell her, and I have the stand": the yes is part of the answer.
    const led = said && /^and\b/i.test(said) ? this.heardNow.match(/^(?:oh |um |uh )?(yes please|yes|yeah|yep|aye|no thanks|no thank you|no)\b/)?.[1] : null;
    if (led) said = `${led}, ${said}`;
    // "No, not going to make it": said again, not said as well.
    if (said && this.heldBody && /^(?:no|nah|nope|not)\b/.test(this.heardNow) && !/^and\b/i.test(said)) {
      const before = normalize(this.heldBody).split(' ');
      const again = normalize(said).split(' ');
      if (before.filter((w) => again.includes(w)).length * 2 > before.length) this.heldBody = '';
    }
    // "Reply with four eight two": the "with" was said to Tyto.
    if (said && /\b(?:reply|respond|answer|write back|get back)(?: to \w+)? with\b/.test(this.heardNow)) said = said.replace(/^with (?!(?:pleasure|regret|love|respect|thanks|regards|me|my|our|us|you|your)\b)/i, '');
    const body = (to && said ? said : [this.heldBody, said].filter(Boolean).join('. ')) || undefined;
    this.heldBody = '';
    const start = async (m: MailSummary, spoken = to) => {
      const message = await this.fetch(m);
      if (this.open?.id !== message.id) this.enter(message, this.list.findIndex((r) => r.id === message.id));
      this.replyingTo = message;
      this.toldDraftKept = false;
      return this.composer.start({ replyTo: message, message: body, spoken });
    };
    // "Write back to her then" is not to somebody called Her Then.
    if (to) to = to.replace(/(?:[ ,]+(?:then|now|please|though|instead))+$/i, '');
    if (to && /^(?:him|her|them|it|that|this|that one|this one)$/i.test(to.trim())) to = undefined;
    if (to && THE_OTHER.test(normalize(to))) {
      const before = this.open?.id;
      const turn = await this.other();
      if (this.open && this.open.id !== before) return start(this.open);
      this.wanted = start;
      this.heldBody = body ?? '';
      return turn;
    }
    if (to) {
      const found = await this.bySender(to, start) ?? (also.length ? await this.findDescribed(undefined, plainName(to), also, start) : null);
      if (found) {
        // Asked which one: what they've said so far is still being held.
        if (this.choice && body) this.heldBody = body;
        return found;
      }
      const nobody = !(await this.deps.contacts.find(plainName(to)).catch(() => [null])).length;
      // "Reply to Shan", with Siân's email just read out. Said to be a guess,
      // and the name is read out before anything can be sent.
      const like = nobody ? this.known().filter((m) => soundsLikeSender(m, plainName(to))) : [];
      if (like.length && like.every((m) => !differentSenders(m, like[0], ''))) return after(`I couldn't find ${capital(plainName(to))}, so this is to ${spokenName(like[0].from)}.`, await start(like[0], '')); // "Hi Shan" is no way to greet Siân
      if (!BY_DESCRIPTION.test(normalize(to)) || !nobody) return this.composer.start({ to, message: body, about: this.open });
      // "The professor": nobody is called that, and nobody can spell it.
      this.leave();
      this.mentioned = [];
    }
    // They stopped mid-reply to look something up, and "tell him" could be
    // either person. The one answer that can't be guessed is who gets it.
    const from = this.setAsideFor;
    if (!to && said && this.open && from && this.composer.parkedName && this.turnCount - this.parkedAt <= 2
      && this.guessed === this.open.id && from.id !== this.open.id && /\b(?:him|her|them)\b/.test(this.heardNow)) {
      const words = this.heardNow;
      return this.askWhich([from, this.open], async (m) => (m.id === from.id
        ? this.run({ kind: 'resume_draft', to: spokenName(from.from), change: words }, null)
        : start(m)));
    }
    // "The property guy" is open and they say "tell her": somebody else, then.
    const called = this.calledThat?.id === this.open?.id ? this.calledThat?.name ?? '' : '';
    const notThem = (/\b(?:guy|man|bloke|dude|lad|fella|boy)\b/.test(called) && /\bher\b/.test(this.heardNow) && !/\b(?:him|his|he)\b/.test(this.heardNow))
      || (/\b(?:woman|lady|girl|lass|lassie)\b/.test(called) && /\bhim\b/.test(this.heardNow) && !/\bher\b/.test(this.heardNow));
    // The time they're agreeing to is in the email before this one, not here.
    if (!to && said && this.open && !PRONOUN.test(this.heardNow)) {
      const open = this.open;
      const [clock] = clocksIn(said);
      const has = (m: MailMessage | null | undefined) => !!m && clocksIn(m.body).includes(clock);
      const others = clock && !has(this.cache.get(open.id)) ? this.known().filter((m) => m.id !== open.id && has(this.cache.get(m.id))) : [];
      if (others.length === 1) {
        this.wanted = start;
        this.heldBody = body ?? '';
        return this.askWhich([others[0], open], start);
      }
    }
    if (!to && said && this.open && notThem) {
      const open = this.open;
      const others = this.known().filter((m) => m.id !== open.id && m.from && soundsHuman(m.from) && (this.cache.has(m.id) || this.mentioned.includes(m.id)));
      if (others.length) {
        this.wanted = start;
        this.heldBody = body ?? '';
        return this.askWhich([others[0], open], start);
      }
    }
    if (!this.open && !this.mentioned.length) {
      // What to say is kept while they answer, and after it if they don't.
      this.wanted = start;
      this.heldBody = body ?? '';
      const people = this.held.length ? this.held : await this.whoWrote();
      // "There's email from Elle. That one?" "Tell her…" says yes.
      if (this.held.length === 1 && said && (!/\b(?:tell|ask|let|give|answer|write|email|message|text|to|with) (?:him|her)\b/.test(this.heardNow) || !this.held[0].from || soundsHuman(this.held[0].from))) return start(this.held[0]);
      const person = this.onlyPerson(people, said);
      if (person) return start(person);
      // "I want to answer", to "That one?": yes.
      if (this.held.length === 1 && !said) return start(this.held[0]);
      if (people.length === 1) {
        this.choice = { options: people, act: start, asked: 0 };
        this.rivals = people;
        return { say: `Reply to ${spokenName(people[0].from)}?` };
      }
      if (people.length < 2) return (this.expect = 'whose', { say: 'Reply to whose email?' });
      this.choice = { options: people, act: start, asked: 0 };
      this.rivals = people;
      return { say: this.timesAsked(people) ? this.which(people) : `Reply to whose email? There's ${this.names(people)}.` };
    }
    const options = this.open ? [] : this.mentioned.map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
    if (options.length > 1) {
      const person = this.onlyPerson(options, said);
      if (person) return start(person);
      this.wanted = start;
      this.heldBody = body ?? '';
      return this.askWhich(options, start);
    }
    return this.withFocus((n) => start(n.message));
  }

  // "Tell her Wednesday", with one person's email and a club's newsletter. The
  // name is read out before anything can go.
  private onlyPerson(options: MailSummary[], said?: string): MailSummary | null {
    if (!said || !/\b(?:him|her)\b/.test(this.heardNow)) return null;
    const people = options.filter((m) => m.from && soundsHuman(m.from));
    if (people.length !== 1 || options.length < 2) return null;
    // "Dear Dilys" is not to Nia.
    const greeted = said.match(/^(?:dear|hi|hello|hiya) ([a-z'-]+)/i)?.[1];
    if (greeted && !normalize(people[0].from!.name).split(' ').includes(normalize(greeted))) return null;
    // A school or a surgery can be "her" too, so that's asked, once.
    const asked = this.put.about === options.map((m) => m.id).join() && this.turnCount - this.put.at <= 2;
    const automatic = (m: MailSummary) => {
      const full = this.cache.get(m.id);
      return !!m.from && (isAutomated(m.from) || (!!full && isBulk(full)));
    };
    return asked || options.every((m) => m === people[0] || automatic(m)) ? people[0] : null;
  }

  private async findExactSentMatch(identifiers: { clientMessageId?: string; sendAttemptId?: string }): Promise<MessageRef | null> {
    const rawMsgId = identifiers.clientMessageId ? stripAngleBrackets(identifiers.clientMessageId) : '';
    if (!rawMsgId) return null;
    const refs = await this.deps.mail.search(`in:sent rfc822msgid:${rawMsgId}`, 5);
    if (!refs.length) return null;
    if (!this.deps.mail.headers) return refs[0];
    const targetMsgId = rawMsgId.toLowerCase();
    const targetAttempt = identifiers.sendAttemptId?.trim().toLowerCase() ?? '';
    for (const ref of refs) {
      const headers = await this.deps.mail.headers(ref.id, ['Message-ID', 'X-Tyto-Send-Id']);
      const msgId = stripAngleBrackets(
        headers.find((h) => h.name.toLowerCase() === 'message-id')?.value ?? '',
      ).toLowerCase();
      const attemptId = (
        headers.find((h) => h.name.toLowerCase() === 'x-tyto-send-id')?.value ?? ''
      ).trim().toLowerCase();
      if (msgId === targetMsgId || (targetAttempt && attemptId === targetAttempt)) {
        return ref;
      }
    }
    return null;
  }

  private async checkSent(draft?: ReadyDraft, identifiers?: SendIdentifiers | null, to?: string): Promise<Turn> {
    // "Did she get it?", with a send nobody confirmed: that very email.
    const unsure = draft ? null : this.composer.unconfirmed;
    if (unsure && (!to || isFrom({ from: { name: unsure.draft.toName, email: unsure.draft.to } } as MailSummary, plainName(to)))) {
      ({ draft, identifiers } = unsure);
    }
    try {
      const targetIds = identifiers ?? (draft && this.composer.earlierAttempt) ?? (this.unresolvedPendingSend?.clientMessageId
        ? {
            clientMessageId: this.unresolvedPendingSend.clientMessageId,
            sendAttemptId: this.unresolvedPendingSend.sendAttemptId,
          }
        : null);

      if (draft) {
        // Changed since the attempt: what's in Sent is the earlier email, not this.
        if (!identifiers && targetIds?.clientMessageId && (await this.findExactSentMatch(targetIds))) {
          if (this.composer.sameMessage) return { say: `Yes, those words did go to ${draft.toName}. They're in your Sent folder, under a different subject. I've kept this draft in case you want it too.` };
          this.composer.settleRisk();
          await this.clearPendingSend();
          return { say: `Your earlier email is in your Sent folder. This draft to ${draft.toName} has changed since, and it hasn't been sent.` };
        }
        if (targetIds?.clientMessageId) {
          const matched = await this.findExactSentMatch(targetIds);
          if (matched) {
            // It's in Sent, word for word, so the draft has done its job.
            if (identifiers) this.composer.markSent();
            this.note('sent', { who: draft.toName });
            await this.keepDraft();
            await this.clearPendingSend();
            return { say: `Yes, it did go. I found that exact email to ${draft.toName} in your Sent folder.` };
          }
          // Not found: preserve uncertainty and never claim it didn't send.
          const n = this.checkSentRepeats++;
          if (n % 3 === 1) {
            return {
              say: 'Still nothing in your Sent folder for that one, so sending again could send a duplicate. Say "send anyway" after hearing it back.',
            };
          }
          if (n % 3 === 2) {
            return {
              say: 'Gmail still isn\'t showing that email in Sent, so sending again could send a duplicate. Say "send anyway" once you have heard it back.',
            };
          }
          return {
            say: 'I didn\'t find that exact message in Sent, so I still can\'t be sure it didn\'t send. Sending again could send a duplicate. Say "read it back" then "send anyway", "edit", or "cancel".',
          };
        }
        return {
          say: this.composer.hasDuplicateRisk ? "I can't tell. An earlier version may have gone, but this wording hasn't." : "No, this one hasn't been sent.",
        };
      }

      // Outside compose: if an unresolved pending-send record exists, verify
      // the specific outgoing message before clearing uncertainty.
      if (this.unresolvedPendingSend) {
        if (targetIds?.clientMessageId) {
          const matched = await this.findExactSentMatch(targetIds);
          if (matched) {
            await this.clearPendingSend();
            return { say: 'Confirmed: I found that exact email in your Sent folder. Warning cleared.' };
          }
          const n = this.checkSentRepeats++;
          if (n % 3 === 1) {
            return {
              say: 'Still nothing in your Sent folder for that one, so it may already have gone out. Say "check sent" later, or "dismiss" to clear this warning.',
            };
          }
          if (n % 3 === 2) {
            return {
              say: 'Gmail still isn\'t showing that message in Sent, so I can\'t tell if it went. Say "check sent" again, or "dismiss" to clear this warning.',
            };
          }
          return {
            say: 'I didn\'t find that exact message in Sent, so I still can\'t be sure it went out. Say "check sent" again, or "dismiss" to clear this warning.',
          };
        }
        // Legacy record without correlation ID: show latest Sent mail honestly
        // without clearing the warning until the user explicitly dismisses it.
        const refs = await this.deps.mail.search('in:sent', 3);
        if (!refs.length) {
          return { say: 'I didn\'t find recent mail in Sent, so I still can\'t be sure it went out. Say "dismiss" to clear this warning.' };
        }
        const summaries = await this.deps.mail.summaries(refs);
        const lines = summaries.map((s, i) => `${i + 1}, subject: ${shortSubject(s.subject)}, ${spokenTime(s.date, this.now)}.`);
        return { say: `Latest sent mail: ${lines.join(' ')} I can't match the exact message automatically. Say "dismiss" to clear the warning.` };
      }

      // "Did I already reply to her?", with a reply to her open: what's in Sent.
      const drafted = this.composer.view();
      if (drafted?.address && (!to || isFrom({ from: { name: drafted.toName, email: drafted.address } } as MailSummary, plainName(to)))
        && /\b(?:already|sent (?:mail|folder|items|box|e-?mails?)|(?:i|we) (?:ever )?(?:reply|replied|answer(?:ed)?|write|written|e-?mail(?:ed)?|respond(?:ed)?|get back|got back))\b/.test(this.heardNow)) {
        return await this.alreadyWrote(drafted.address, drafted.toName);
      }
      // "Did that go?" about the draft they were just working on.
      if (!to && (this.composer.active || this.parkedAt === this.turnCount)) return { say: "No, that one hasn't been sent." };
      // Nothing has gone since that draft was put aside or thrown away.
      const waiting = this.composer.hasDuplicateRisk || this.composer.parkedRisk ? null : this.composer.parkedName ?? this.composer.thrownName;
      if (!to && waiting && !this.justSent && /\b(?:it|that|this|them|nothing|any(?:thing)?)\b/.test(this.heardNow) && !/\blast\b|\bwhat\b/.test(this.heardNow)) {
        return { say: `No, it wasn't sent. ${this.composer.parkedName ? `Your draft to ${waiting} is kept.` : `The draft to ${waiting} was thrown away.`}`, keptDraft: !!this.composer.parkedName };
      }
      const who = to && capital(plainName(to));
      const [ref] = await this.deps.mail.search(who ? `in:sent to:(${plainName(to!)})` : 'in:sent', 1);
      if (!ref) return this.mentionParked({ say: who ? `I can't find anything you've sent to ${who}.` : "I didn't find any recent emails in your Sent folder." });
      const last = await this.deps.mail.message(ref.id);
      const name = last.to[0] ? spokenName(last.to[0]) : who;
      const topic = about(last);
      if (/\bwhat (?:did|have|had) i (?:just |actually |already )?(?:say|said|write|wrote|written|put|tell|told|send|sent)\b|\bwhat (?:did|does) (?:it|that) say\b|\bwhat i (?:sent|said|wrote|put)\b/.test(this.heardNow) && last.body.trim()) {
        return this.mentionParked({ say: `You wrote${name ? ` to ${name}` : ''}, ${spokenTime(last.date, this.now)}: “${clip(toSpeakable(last.body), 600).text}”` });
      }
      return this.mentionParked({ say: `The last email you sent${name ? ` to ${name}` : ''}${topic ? ` was about ${topic}, and` : ''} went ${spokenTime(last.date, this.now)}.` });
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth')) throw e;
      this.gmailFailed = !draft;
      return {
        say: draft
          ? 'I couldn\'t check Sent right now. Draft kept. Say "check sent", "read it back", or "cancel".'
          : 'I couldn\'t check your Sent folder right now. Try again in a moment.',
      };
    }
  }

  private async alreadyWrote(address: string, name: string): Promise<Turn> {
    const here = `Your ${this.composer.isReply ? 'reply' : 'email'} is still here, not sent.`;
    const [ref] = await this.deps.mail.search(`in:sent to:${address}`, 1);
    if (!ref) return { say: `No, I can't find anything you've sent to ${name}. ${here}` };
    const last = await this.deps.mail.message(ref.id);
    const when = `${spokenTime(last.date, this.now)}${about(last) ? `, about ${about(last)}` : ''}`;
    const theirs = this.composer.isReply ? this.replyingTo : null;
    return { say: theirs && last.date < theirs.date
      ? `Not since ${name}'s email. The last one you sent was ${when}. ${here}`
      : `Yes. You wrote to ${name} ${when}. ${here}` };
  }

  private sendDone: Promise<unknown> = Promise.resolve();

  private send(draft: ReadyDraft, identifiers: SendIdentifiers): Promise<Turn> {
    if (this.sendInFlight) return this.sendNow(draft, identifiers);
    const work = this.sendNow(draft, identifiers);
    this.sendDone = work.catch(() => {});
    return work;
  }

  private async sendNow(draft: ReadyDraft, identifiers: SendIdentifiers): Promise<Turn> {
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    this.sendInFlight = true;
    const left = this.sessionEnds + this.homeEpoch;
    try {
      const turn = await this.deliver(draft, identifiers);
      // They went Home or paused while it was going. What happened to it is the
      // first thing they hear when they come back.
      if (left !== this.sessionEnds + this.homeEpoch && turn.say) this.unheardReceipt = turn.say;
      return turn;
    } finally {
      this.sendInFlight = false;
    }
  }

  private async deliver(draft: ReadyDraft, identifiers: SendIdentifiers): Promise<Turn> {
    this.wroteTo = draft.to;
    // Stored with its attempt first, so that if iOS closes Tyto now, this exact
    // wording is known to be the one that may have gone.
    await this.keepDraft();
    await this.recordPendingSend('in_flight', !!draft.reply, identifiers);
    this.emitSend('pending', draft, identifiers);
    try {
      await this.deps.mail.send(
        {
          to: draft.to,
          ...(draft.cc?.length ? { cc: draft.cc.map((c) => c.email) } : {}),
          subject: draft.subject,
          body: draft.body,
          inReplyTo: draft.reply?.messageId,
          references: draft.reply?.references,
          clientMessageId: identifiers.clientMessageId,
          sendAttemptId: identifiers.sendAttemptId,
        },
        draft.reply?.threadId,
      );
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth' || e.notSent)) {
        this.composer.markSendFailed({ ambiguous: false });
        await this.keepDraft();
        await this.clearPendingSend();
        this.emitSend('rejected', draft, identifiers);
        if (signedOut(e)) return { say: `${e.spoken} I've kept your draft.`, then: 'end' };
        const why = e.renewable ? "Gmail didn't accept my sign-in that time." : e.spoken;
        return { say: `${why} Nothing was sent, and your draft is safe. Say "try again".` };
      }
      if (e instanceof GmailError && e.code === 'in_flight') {
        this.composer.markSendFailed({ ambiguous: true, identifiers });
        await this.recordPendingSend('uncertain', !!draft.reply, identifiers);
        this.emitSend('unknown', draft, identifiers);
        return { say: e.spoken };
      }
      // Network drops, timeouts, 5xx or unknown errors may have reached Gmail;
      // keep the draft and explain duplicate risk before any deliberate resend.
      const ambiguous = !(e instanceof GmailError) || e.code === 'network' || e.code === 'server' || e.code === 'unknown';
      this.composer.markSendFailed({ ambiguous, identifiers });
      if (ambiguous) {
        await this.keepDraft();
        await this.recordPendingSend('uncertain', !!draft.reply, identifiers);
        this.emitSend('unknown', draft, identifiers);
        if (e instanceof GmailError && e.code === 'network') {
          return {
            say: 'Connection dropped. I can\'t tell if that sent. Let\'s check Sent before trying again. I kept your draft. Say "check sent".',
          };
        }
        return {
          say: 'I can\'t tell if that sent. Let\'s check Sent before trying again. I kept your draft. Say "check sent".',
        };
      }
      await this.clearPendingSend();
      this.emitSend('rejected', draft, identifiers);
      return { say: `${e.spoken} Your draft is safe. Say "try again".` };
    }
    // Gmail has it. Nothing from here on may turn that into a failure.
    this.composer.markSent();
    this.justSent = `You told ${draft.toName}: “${toSpeakable(draft.body)}”`;
    // Before the pending record goes: if Tyto dies between the two, the worst
    // case is an extra "check sent", never a sent draft offered again.
    await this.keepDraft();
    await this.clearPendingSend();
    try {
      this.deps.onSendAccepted?.();
    } catch (e) {
      console.warn('[assistant] after send', errorTag(e));
    }
    this.emitSend('accepted', draft, identifiers);
    return this.receipt(draft.reply ? `Sent your reply to ${sentTo(draft)}.` : `Sent to ${draft.toName}.`);
  }

  // For after a write: will this turn's words still be heard?
  private movedOn(): () => boolean {
    const turn = this.generation;
    const signal = this.signal;
    return () => turn !== this.generation || !!signal?.aborted;
  }

  // Archive happens at once (it only leaves the inbox). Trash is asked first,
  // naming the email, because "delete" is easy to mishear; then it can be
  // undone. One email at a time, never permanently: Tyto's Gmail permission
  // (gmail.modify) can move mail to the trash and back but cannot erase it.
  private async archiveOrTrash(kind: 'archive' | 'trash', confirmed = false): Promise<Turn> {
    // They've just been told their draft is kept, so "bin it" is the draft.
    if (kind === 'trash' && !confirmed && this.saidKept && /^(?:(?:just|ok|okay|no|oh|right|please|then) )*(?:bin|trash|delete|scrap|ditch|lose|chuck|get rid of) (?:it|that)(?: (?:then|please|now))?$/.test(this.heardNow)) {
      const gone = this.composer.throwParked();
      if (gone) return gone;
    }
    if (!this.open && this.mentioned.length) return this.withFocus(() => this.archiveOrTrash(kind, confirmed));
    if (!confirmed && this.sinceBreak === this.turnCount && this.open) return this.confirmFirst(kind);
    if (!this.open) return (this.expect = 'whose', { say: 'Which email?' });
    if (!this.deps.account.canModify()) {
      return { say: NOT_ALLOWED };
    }
    const { id, threadId } = this.open;
    // A "yes" only ever acts on the email the question named. Trash is always
    // asked first; archive only when the AI wasn't sure they meant it.
    const asked = this.asked;
    this.asked = null;
    if (kind === 'trash' ? !confirmed || asked?.kind !== kind || asked.id !== id : confirmed && asked?.id !== id) {
      return this.confirmFirst(kind);
    }
    // Paused or stopped while the email was loading.
    if (this.signal?.aborted) return { say: '', quiet: true };
    const whose = `${spokenName(this.open.from)}'s email`;
    const action = { kind, refs: [{ id, threadId }], whose };
    const moved = this.movedOn();
    try {
      if (kind === 'archive') await this.deps.mail.archive(threadId);
      else await this.deps.mail.trash(id);
    } catch (e) {
      // Both can be repeated or undone safely, so offer that rather than guess.
      const unsure = mayHaveHappened(e);
      if (unsure) this.lastAction = action;
      const failed = unsure
        ? `I can't tell whether ${whose} was ${kind === 'archive' ? 'archived' : 'moved to the trash'}. Say ${kind === 'archive' ? '"archive"' : '"delete"'} to try again, or "undo" to keep it in your inbox.`
        : `I couldn't ${kind === 'archive' ? 'archive' : 'move'} ${whose}${kind === 'trash' ? ' to the trash' : ''}. Nothing changed.`;
      const say = e instanceof GmailError ? `${e.spoken} ${failed}` : failed;
      if (moved()) this.lateNews = say;
      return { say, ...(signedOut(e) ? { then: 'end' as const } : {}) };
    }
    this.lastAction = action;
    this.composer.forgetThrown();
    // They've moved on: say it next time, and leave their new question alone.
    if (moved()) {
      this.lateNews = `${capital(whose)} was ${kind === 'archive' ? 'archived' : 'moved to the trash'}.`;
      return { say: '' };
    }
    const done = kind === 'archive' ? 'Archived.' : 'Moved to the trash. Say undo to bring it back.';
    const hasNext = this.openIndex >= 0 && this.openIndex < this.list.length - 1;
    if (hasNext) this.expect = 'read_first';
    this.acted = { turn: this.turnCount };
    return this.receipt(done);
  }

  // ─── By number, and several at once ────────────────────────────────────────

  private noChanges(): Turn | null {
    return this.deps.account.canModify() ? null : { say: NOT_ALLOWED };
  }

  // Which email it was, when it wasn't the one being discussed.
  private named(m: MailSummary, done: Turn): Turn {
    const whose = `${spokenName(m.from)}'s email`;
    for (const act of ['archive', 'mark_read', 'mark_unread', 'star'] as const) {
      const said = `${FILED[act]}.`;
      if (!done.say.startsWith(said)) continue;
      const [verb, ...rest] = FILED[act].split(' ');
      return { ...done, say: `${[verb, whose, ...rest].join(' ')}.${done.say.slice(said.length)}` };
    }
    return done;
  }

  private setUnread(id: string, unread: boolean): void {
    const m = this.cache.get(id);
    if (m) this.cache.set(id, { ...m, unread });
    if (unread) this.keepUnread.add(id);
    else this.keepUnread.delete(id);
    if (this.open?.id !== id) return;
    this.open = { ...this.open, unread };
    this.openMarkedRead = !unread;
  }

  private async apply(act: FileAct, ref: MessageRef): Promise<void> {
    const { mail } = this.deps;
    if (act === 'archive') await mail.archive(ref.threadId);
    else if (act === 'trash') await mail.trash(ref.id);
    else if (act === 'star' || act === 'unstar') await mail.star(ref.id, act === 'star');
    else {
      await (act === 'mark_read' ? mail.markRead(ref.id) : mail.markUnread(ref.id));
      this.setUnread(ref.id, act === 'mark_unread');
    }
  }

  private async reverse(act: FileAct, ref: MessageRef): Promise<void> {
    if (act === 'archive') return this.deps.mail.unarchive(ref.threadId);
    if (act === 'trash') return this.deps.mail.untrash(ref.id);
    const back = { mark_read: 'mark_unread', mark_unread: 'mark_read', star: 'unstar', unstar: 'star' } as const;
    return this.apply(back[act], ref);
  }

  private async flag(act: 'mark_unread' | 'star' | 'unstar'): Promise<Turn> {
    const refused = this.noChanges();
    if (refused) return refused;
    return this.withFocus(async ({ message }) => {
      if (this.signal?.aborted) return { say: '', quiet: true };
      const ref = { id: message.id, threadId: message.threadId };
      // As Gmail has it now: it may have changed since it was loaded.
      const [now] = await this.deps.mail.summaries([ref]);
      if (this.signal?.aborted) return { say: '', quiet: true };
      if (now && !alters(act, now)) {
        if (act === 'mark_unread') this.setUnread(ref.id, true);
        return { say: { mark_unread: "It's already unread.", star: "It's already starred.", unstar: "It isn't starred." }[act] };
      }
      await this.apply(act, ref);
      this.lastAction = { kind: act, refs: [ref], whose: `${spokenName(message.from)}'s email` };
      return { say: `${FILED[act]}.` };
    });
  }

  // "Archive number two." One they haven't been told about is asked about first.
  private async fileAt(act: FileAct, index: number, fromAi?: string): Promise<Turn> {
    if (!this.list.length) return { say: "I haven't read you a list yet, so I don't know which one that is." };
    const ref = this.list[index];
    if (!ref) return { say: this.list.length === 1 ? 'There is only one email in the list.' : `There are only ${this.list.length} in the list.` };
    const m = await this.fetch(ref);
    this.enter(m, index);
    if (act === 'trash' || (act === 'archive' && index >= this.listedUpTo)) return this.confirmFirst(act);
    return this.named(m, await this.run({ kind: act }, null, fromAi));
  }

  // Several at once: never without saying whose they are and hearing yes. Only
  // ones Tyto has told them about, unless they gave numbers or a sender.
  private async confirmMany(act: FileAct, which: { numbers?: number[]; from?: string }): Promise<Turn> {
    const refused = this.noChanges();
    if (refused) return refused;
    let refs: MessageRef[];
    let full = false;
    if (which.from) {
      const name = plainName(which.from);
      const found = await this.deps.mail.search(`in:inbox from:(${name})`, MANY);
      full = found.length >= MANY;
      // Gmail's search is loose; only those really from them.
      const theirs = (await this.deps.mail.summaries(found)).filter((m) => isFrom(m, which.from!));
      theirs.forEach((m) => this.summaries.set(m.id, m));
      refs = theirs;
      if (!refs.length) return this.nowhere(`from ${which.from} in your inbox`, which.from);
    } else if (which.numbers) {
      const beyond = which.numbers.some((n) => n > this.list.length);
      if (beyond) return { say: this.list.length ? `There ${this.list.length === 1 ? 'is only one' : `are only ${this.list.length}`} in the list.` : "I haven't read you a list yet, so I don't know which ones those are." };
      refs = which.numbers.map((n) => this.list[n - 1]);
    } else {
      refs = this.list.slice(0, this.listedUpTo);
      if (!refs.length) return { say: "Which ones? I haven't read any out yet." };
    }
    const missing = refs.filter((r) => !this.summaryOf(r.id));
    if (missing.length) (await this.deps.mail.summaries(missing)).forEach((m) => this.summaries.set(m.id, m));
    refs = refs.filter((r) => this.summaryOf(r.id));
    if (!refs.length) return { say: "I couldn't load those just now, so nothing has changed." };
    const names = Array.from(new Set(refs.map((r) => spokenName(this.summaryOf(r.id)!.from))));
    const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} others`] : names;
    const whose = `${refs.length === 1 ? 'one email' : `${refs.length} emails`}, from ${shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0]}`;
    this.batch = { act, refs: refs.map(({ id, threadId }) => ({ id, threadId })), whose };
    this.expect = 'many';
    const ask = { archive: `Archive ${whose}`, trash: `Move ${whose} to the trash`, mark_read: `Mark ${whose}, as read`, mark_unread: `Mark ${whose}, as unread`, star: `Star ${whose}`, unstar: `Take the star off ${whose}` }[act];
    return { say: `${ask}?${full ? " That's as many as I can do at once." : ''}`, ...(act === 'trash' ? { allowVoiceBargeIn: false } : {}) };
  }

  // A few at a time, to stay under Gmail's limits. `left`: those that may not
  // have changed; `unsure`: Gmail never answered for at least one of them.
  private async eachOf(refs: MessageRef[], work: (ref: MessageRef) => Promise<void>): Promise<{ left: MessageRef[]; unsure: boolean; error: unknown }> {
    const left = new Set<MessageRef>();
    let unsure = false;
    let error: unknown = null;
    let next = 0;
    const worker = async () => {
      while (next < refs.length) {
        const ref = refs[next++];
        // Signed out: the rest would only fail too.
        if (signedOut(error)) { left.add(ref); continue; }
        try {
          await work(ref);
        } catch (e) {
          error = e;
          unsure ||= mayHaveHappened(e);
          left.add(ref);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, refs.length) }, worker));
    return { left: refs.filter((r) => left.has(r)), unsure, error };
  }

  private async fileMany(): Promise<Turn> {
    const batch = this.batch;
    this.batch = null;
    if (!batch || this.signal?.aborted) return { say: '', quiet: true };
    const { act, refs, whose } = batch;
    // How Gmail has each one now. Any that can't be checked are left alone and
    // reported so.
    const now = new Map((await this.deps.mail.summaries(refs)).map((m) => [m.id, m]));
    if (this.signal?.aborted) return { say: '', quiet: true };
    const moved = this.movedOn();
    const reachable = refs.filter((r) => now.has(r.id));
    const { left: failed, unsure, error } = await this.eachOf(reachable, (r) => this.apply(act, r));
    const left = refs.filter((r) => !now.has(r.id) || failed.includes(r));
    const done = refs.length - left.length;
    // Undoing one that never changed is harmless, so an unclear one is included.
    const changed = (unsure ? reachable : reachable.filter((r) => !left.includes(r))).filter((r) => alters(act, now.get(r.id)!));
    if (changed.length) this.lastAction = { kind: act, refs: changed, whose };
    else if (!left.length) this.lastAction = null; // nothing was different, so nothing to put back
    this.composer.forgetThrown();
    const [verb, ...rest] = FILED[act].split(' ');
    const phrase = (n: string) => [verb, n, ...rest].join(' ');
    let say: string;
    if (!left.length) say = `${phrase(refs.length === 1 ? 'one email' : `${refs.length} emails`)}.${changed.length ? ` Say undo to put ${refs.length === 1 ? 'it' : 'them'} back.` : ''}`;
    else {
      const others = left.length === 1 ? 'The other one' : `The other ${left.length}`;
      const state = unsure ? `I can't tell about the other ${left.length === 1 ? 'one' : left.length}.` : `${others} ${left.length === 1 ? "hasn't" : "haven't"} changed.`;
      say = done ? `${phrase(`${done} of ${refs.length}`)}. ${state}` : unsure ? "I can't tell whether that worked. Say undo to put them back, or try again." : 'That didn\'t work, so nothing has changed.';
      if (error instanceof GmailError) say = `${say} ${error.spoken}`;
    }
    if (moved()) {
      this.lateNews = say;
      return { say: '' };
    }
    return { say, ...(signedOut(error) ? { then: 'end' as const } : {}) };
  }

  private async starred(): Promise<Turn> {
    const refs = await this.deps.mail.search('is:starred', MANY);
    if (!refs.length) return { say: "You haven't starred anything." };
    this.setList('search', refs, refs.length >= MANY);
    return this.listPage(refs.length === 1 ? 'You have one starred email.' : `You have ${countOf(refs.length, refs.length >= MANY)} starred emails.`);
  }

  private async undo(): Promise<Turn> {
    const draft = this.composer.recover();
    if (draft) return draft;
    const action = this.lastAction;
    if (!action) return { say: "There's nothing to undo." };
    const moved = this.movedOn();
    let say: string;
    try {
      if (action.refs.length > 1) {
        const { left, error } = await this.eachOf(action.refs, (r) => this.reverse(action.kind, r));
        if (left.length) {
          // Only what's still to do, so undoing again finishes the job.
          if (this.lastAction === action) this.lastAction = { ...action, refs: left };
          const n = action.refs.length - left.length;
          say = `${n} of ${action.refs.length} ${n === 1 ? 'is' : 'are'} ${REVERSE[action.kind]}. Say undo to try the rest again.`;
          if (moved()) this.lateNews = say;
          return { say, ...(signedOut(error) ? { then: 'end' as const } : {}) };
        }
      } else await this.reverse(action.kind, action.refs[0]);
      if (this.lastAction === action) this.lastAction = null;
      this.note('undone', { who: action.whose });
      say = action.refs.length > 1 ? `They're ${REVERSE[action.kind]}.` : action.kind === 'trash' ? `${capital(action.whose)} is ${REVERSE.trash}.` : `It's ${REVERSE[action.kind]}.`;
      if (moved()) this.lateNews = `${capital(action.whose)} ${action.refs.length > 1 ? 'are' : 'is'} ${REVERSE[action.kind]}.`;
    } catch (e) {
      const failed = mayHaveHappened(e)
        ? `I can't tell whether ${action.whose} is back. Say undo to try again.`
        : `I couldn't bring ${action.whose} back yet. Say undo to try again.`;
      say = e instanceof GmailError ? `${e.spoken} ${failed}` : failed;
      if (moved()) this.lateNews = say;
      return { say, ...(signedOut(e) ? { then: 'end' as const } : {}) };
    }
    return { say };
  }

  // For the recognizer: words it should expect next.
  hints(): string[] {
    const names = new Set<string>();
    if (this.open?.from) names.add(spokenName(this.open.from));
    for (const s of this.summaries.values()) if (s.from) names.add(spokenName(s.from));
    const toName = this.composer.draftName;
    if (toName) names.add(toName);
    // Names they've spelled for Tyto, so the recognizer gets them right next time.
    const spelled = (this.deps.spellings?.words() ?? []).filter((w) => /^[A-Z]/.test(w)).slice(-10);
    return [...Array.from(names).slice(0, 20), ...spelled];
  }
}
