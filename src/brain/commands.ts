// Turns a spoken sentence into a Command without any network call. Most of
// what people say to Tyto is one of a few dozen phrasings, so this handles the
// common cases instantly; anything it can't place goes to the AI fallback,
// which returns the same Command shape.

import type { Tab } from '../gmail/api';

// An email picked out by whose it is or what it's about, when that isn't the
// one being discussed: "Rico, what time?", "bin the gym one".
// `inferred`: worked out from a name they happened to say.
export interface Whose { name: string; also?: string[]; inferred?: boolean }

// What can be done to an email where it sits.
export type FileAct = 'archive' | 'trash' | 'mark_read' | 'mark_unread' | 'star' | 'unstar';

import type { OrientKind, Repair } from './moment';

export type Command =
  | { kind: 'check_inbox' }                // a short briefing
  | { kind: 'list_inbox' }                 // every unread email, numbered
  | { kind: 'gist'; sender?: string; newest?: boolean; also?: string[] } // "what did David say": the main point, then the offer of the rest. `newest`: "did Alex get back to me" answers with the latest rather than asking which Alex
  | { kind: 'meaning'; of?: Whose }                    // "what did they mean": the key line in its context
  // `about`: what they asked it of ("when does it close"), never a person.
  | { kind: 'ask'; aspect: 'when' | 'need' | 'who' | 'else'; of?: Whose; about?: string; also?: string[] } // "when is it due", "what do they need from me"
  | { kind: 'which'; a: string; b: string; of?: Whose } // "was it three or four": answered from the conversation
  | { kind: 'look'; text: string; of?: Whose; also?: string[] }         // "does he mention parking"
  | { kind: 'wrong'; instead?: string }    // "not that one", "I meant the school"
  | { kind: 'shorter'; of?: Whose }                    // "get to the point"
  | { kind: 'other' }                      // "the other one"
  | { kind: 'read_all' }                   // keep reading, email after email, until told to stop
  | { kind: 'one_at_a_time' }
  | { kind: 'prefer'; full: boolean }      // always read in full / main point first
  | { kind: 'resume_draft'; to?: string; change?: string }
  | { kind: 'back' }                      // "okay, back to what we were doing"
  | { kind: 'settings' }
  | { kind: 'close_settings' }
  | { kind: 'what_can_i_change' }
  | { kind: 'processing_sound'; on: boolean }
  | { kind: 'haptics'; on: boolean }
  | { kind: 'haptics_status' }
  | { kind: 'how_sign_out' }
  | { kind: 'previous_voice' }
  | { kind: 'louder' }
  | { kind: 'quieter' }
  | { kind: 'check_sent'; to?: string }
  | { kind: 'dismiss_pending_send' }
  | { kind: 'check_tabs'; tab?: Tab }     // "other tabs" / "check my promotions"
  | { kind: 'continue' }                  // "more" / "keep going": next page of the list, or the rest of a long email
  | { kind: 'open'; index: number }       // 0-based position in the list just read out
  // `also`: other words likely in an email that was only described ("my accountant").
  | { kind: 'find'; sender?: string; about?: string; also?: string[] } // "the email from Sarah", "emails about the lease"
  | { kind: 'open_latest' }
  | { kind: 'open_current'; of?: Whose }              // "open it" / "read it"
  | { kind: 'next' }
  | { kind: 'previous' }
  | { kind: 'reread' }
  | { kind: 'mark_read'; of?: Whose }
  | { kind: 'mark_unread'; of?: Whose }
  | { kind: 'star'; of?: Whose }
  | { kind: 'unstar'; of?: Whose }
  | { kind: 'starred' }                                // read out the starred ones
  | { kind: 'at'; act: FileAct; index: number }        // "archive number two" (0-based)
  // Several at once, always asked about by name first. `numbers` are 1-based;
  // neither means the ones Tyto has read out. Unbounded inbox wipes still hit `trash_many`.
  | { kind: 'many'; act: FileAct; numbers?: number[]; from?: string }
  | { kind: 'reply_all'; body?: string }
  | { kind: 'forward' }                                // can't yet, said plainly
  | { kind: 'intro' }
  // `at`: "reply to the second one", 0-based; -1 is the last.
  | { kind: 'reply'; to?: string; body?: string; also?: string[]; at?: number }
  | { kind: 'compose'; to?: string; subject?: string; body?: string; also?: string[] }
  | { kind: 'archive'; of?: Whose }
  | { kind: 'trash'; of?: Whose }
  | { kind: 'undo' }
  | { kind: 'repeat' }
  | { kind: 'help' }
  // Named by the AI when it's put indirectly; answered from the phone's own facts.
  | { kind: 'orient'; ask: OrientKind }
  | { kind: 'repair'; repair: Repair }
  | { kind: 'identity' }
  | { kind: 'included'; of?: Whose }                   // "who else was on it?"                   // "who are you"
  | { kind: 'faster' }
  | { kind: 'slower' }
  | { kind: 'change_voice' }
  | { kind: 'use_voice'; name: string }
  | { kind: 'list_voices' }
  | { kind: 'which_voice' }
  | { kind: 'trash_many' }
  | { kind: 'delete_forever' }
  | { kind: 'sign_out' }
  | { kind: 'delete_data' }
  | { kind: 'privacy' }
  | { kind: 'subscription' }
  | { kind: 'yes' }
  | { kind: 'no' }
  | { kind: 'thanks' }
  | { kind: 'goodbye' }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'volume' }                    // "I can't hear you"
  | { kind: 'version' }
  | { kind: 'greeting' }
  | { kind: 'unknown' };

export type CommandKind = Command['kind'];

// Lowercase, straighten quotes, drop punctuation the recognizer adds, and
// collapse whitespace. Keeps @ . - ' so email addresses and names survive.
export function normalize(text: string): string {
  return text
    // "Siân" and "Sian" are one name; a recognizer writes either.
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^a-z0-9@.'\-\s]/g, ' ')
    .replace(/(^|\s)[.\-']+|[.\-']+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEADING_FILLER =
  /^(?:hey tyto|hi tyto|ok tyto|okay tyto|tyto|hey|hi|ok|okay|so|um|uh|er|and|please|can you|could you|would you|will you|i want you to|i'd like you to|i need you to|i want to|i wanna|i'd like to|i would like to|let's|lets|go ahead and|just|now|then)\s+/;
const TRAILING_FILLER = /\s+(?:please|thanks|thank you|for me|now|tyto)$/;

function stripFillers(s: string, keepEnd = false): string {
  let out = s;
  for (let i = 0; i < 6; i++) {
    const front = out.replace(LEADING_FILLER, '');
    const next = keepEnd ? front : front.replace(TRAILING_FILLER, '');
    if (next === out || !next) break;
    out = next;
  }
  return out;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8,
  ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14,
  fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20,
  // Common recognizer mishearings of short numbers.
  won: 1, to: 2, too: 2, for: 4, ate: 8,
};

// "3", "3rd", "third", "three" → 3 (1-based). Undefined if not a number.
export function parseNumber(token: string): number | undefined {
  const t = token.trim();
  const digits = t.match(/^(\d{1,3})(?:st|nd|rd|th)?$/);
  if (digits) return parseInt(digits[1], 10);
  return NUMBER_WORDS[t];
}

const NUM = '(\\d{1,3}(?:st|nd|rd|th)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth)';
// "won/to/too/for/ate" only count as numbers after an explicit "number".
const MISHEARD_NUM = '(won|to|too|for|ate)';

const MAIL = '(?:e-?mails?|mails?|messages?|inbox|notes?)';
const ONE_MAIL = '(?:e-?mail|mail|message|one|note)';
const PRONOUN = '(?:it|this|that|them|him|her|this one|that one|this email|that email|the email|this message|the message)';
const TOPIC_JOIN = '(?:about|saying|that says|to say|telling (?:them|him|her)|letting (?:them|him|her) know|regarding|re|asking(?: (?:them|him|her))?|that|and say|and tell (?:them|him|her))';

const PRONOUN_RE = new RegExp(`^${PRONOUN}$`);
const TOPIC_WORD = '(?:about|regarding|concerning|re|mentioning|on the subject of|to do with|with the subject|that mentions|that mention)';

const TAB_NAMES: [RegExp, Tab][] = [[/^promo/, 'promotions'], [/^social/, 'social'], [/^update/, 'updates'], [/^forum/, 'forums']];

function cleanName(raw: string): string | undefined {
  const name = raw.replace(/^(?:my|the)\s+/, '').replace(/\s+(?:please|now)$/, '').trim();
  if (!name || name.split(' ').length > 4) return undefined;
  if (PRONOUN_RE.test(name)) return undefined;
  // A description of a person ("the guy who wrote about the lease") isn't a name.
  if (/\b(?:who|whom|whose|which|wrote|sent|person|guy|lady|anyone|anybody|nobody|someone|somebody|everyone|everybody|people|whoever)\b/.test(name)) return undefined;
  return name;
}

// Understood at any point, even while dictating an email, so "pause" can never
// end up as the message.
export function isPauseRequest(text: string): boolean {
  return /^(?:(?:please|tyto|ok|okay|hey) )*(?:pause(?: (?:please|tyto|listening|reading|it|that|for (?:a|one) (?:moment|minute|second|bit)))*|stop listening)$/.test(normalize(text));
}

// "From yesterday" and "from Sarah about dinner" need more than a name.
const whoFrom = (raw: string) => (NOT_A_SENDER.test(raw) || /\b(?:about|and)\b/.test(raw) ? undefined : cleanName(raw));
const FILE_VERB = '(archive|delete|trash|bin|star|flag|unstar|mark)';
const MARKED = '(?:(?: as)? (read|unread))?';
function fileAct(verb: string, marked: string | undefined): FileAct | null {
  if (verb === 'mark') return marked === 'read' ? 'mark_read' : marked === 'unread' ? 'mark_unread' : null;
  if (marked) return null;
  return verb === 'archive' ? 'archive' : verb === 'unstar' ? 'unstar' : verb === 'star' || verb === 'flag' ? 'star' : 'trash';
}
function many(act: FileAct | null, which: { numbers?: number[]; from?: string } = {}): Command | null {
  return act ? { kind: 'many', act, ...which } : null;
}

type Rule = [RegExp, (m: RegExpMatchArray, original: string) => Command | null];

const rules: Rule[] = [
  // ── account + data (before generic "delete") ──
  [/^(?:delete|erase|wipe|clear|remove|reset) (?:out )?(?:all )?(?:of )?(?:my |the )?(?:(?:tyto|account|personal|saved|stored|user|app) )*(?:data|account|information|info|details)(?: (?:from|on|in) (?:tyto|this phone|my phone|the app|this app))?$|^(?:delete|erase|wipe) (?:out )?everything(?: (?:tyto|you) (?:knows?|has|have|keeps?|stores?|saved?)(?: about me| on me)?)?$|^forget (?:me|everything|about me|my data|everything about me)$/, () => ({ kind: 'delete_data' })],
  [/^(?:sign|log) (?:me )?out(?: of (?:gmail|google|my account|tyto|my email))?$|^disconnect(?: (?:my )?(?:gmail|google|account|email))?$|^switch accounts?$|^use (?:a )?different (?:gmail )?account$/, () => ({ kind: 'sign_out' })],
  [/^privacy(?: policy)?$|^(?:what|how) (?:do you|does tyto|will you) (?:do with|handle|use|store|keep) my (?:data|e-?mails?|information|info|stuff)$|^is (?:this|tyto|it|my (?:data|e-?mail|inbox|information)) (?:private|safe|secure)$|^what can you (?:see|read|access)$|^who can see my (?:e-?mails?|data)$/, () => ({ kind: 'privacy' })],

  [/^(?:manage|cancel|change|end|stop|check)(?: my)?(?: tyto)? (?:subscription|membership|plan)$|^(?:my )?subscription$|^how do i (?:cancel|unsubscribe from tyto)$/, () => ({ kind: 'subscription' })],

  // ── pacing and how much to read ──
  [/^(?:read|play) (?:them all|all of them|everything|every one|them (?:one after (?:another|the other)|in a row|back to back|straight through))(?: (?:to me|in a row|without stopping|one after another|straight through))?$|^(?:keep|just keep) (?:reading|going) (?:them|through them|through them all|until i (?:say stop|stop you|tell you to stop)|without stopping)$|^(?:don't|do not) stop (?:between|after) (?:them|each one|each|emails|every one)$|^(?:continuous reading|read continuously|read without stopping)$/, () => ({ kind: 'read_all' })],
  [/^(?:read )?(?:them )?one (?:at a time|by one)$|^(?:stop|wait|pause) (?:after|between) (?:each|every|each one|every one|each e-?mail|every e-?mail|them|e-?mails)$|^(?:stop reading continuously|stop continuous reading)$/, () => ({ kind: 'one_at_a_time' })],
  [/^(?:always|from now on) read (?:me )?(?:them|it|everything|e-?mails?|the (?:full|whole) (?:e-?mail|message|thing)|(?:e-?mails? |messages? |them |everything )?(?:in full|word for word|verbatim))$|^(?:don't|do not|never|stop) (?:summari[sz]e|summari[sz]ing|shorten|shortening)(?: (?:them|my e-?mails?|anything|things|for me))?$|^no (?:more )?summaries$/, () => ({ kind: 'prefer', full: true })],
  [/^(?:always )?(?:give me|start with|just give me) (?:the )?(?:main points?|highlights|summaries|short versions?)(?: first)?$|^(?:from now on|always) (?:summari[sz]e|give me the (?:gist|short version|main point))(?: (?:them|first))?$/, () => ({ kind: 'prefer', full: false })],
  [/^(?:(?:go |get )?back to|finish|resume|continue|open|read)(?: me)? (?:my|the|that) (?:draft|reply|e-?mail i was writing|message i was writing)$|^where'?s my draft$|^what about my draft$|^(?:my|the) draft$|^(?:go |take me |get )?back to (?:my |the )?draft$/, () => ({ kind: 'resume_draft' })],
  [/^(?:go|take me|bring me|get me|back) (?:back )?to (?:my |the )?inbox$|^(?:my |the )?inbox please$/, () => ({ kind: 'check_inbox' })],

  // ── questions about an email ──
  [/^(?:so )?(?:what|whats|what's) (?:did|does|do) (?:that|it|they|he|she|this|you think they|you think he|you think she) mean(?: by (?:that|it|this))?$|^what (?:was|is) (?:that|this|it) supposed to mean$|^i don'?t (?:understand|get)(?: (?:it|that|this|what they mean))?$/, () => ({ kind: 'meaning' })],
  [/^when (?:is|was) (?:it|that|this|the (?:deadline|meeting|appointment|form|bill))(?: due| for)?$|^what(?:'s| is) the (?:deadline|due date|date|time)$|^(?:when|what time|what day)(?: (?:is|was|does) (?:it|that|this))?(?: (?:due|start|at|happening))?$|^is there a (?:deadline|date|time)$|^what (?:time|day|date) (?:did|does) (?:he|she|they|it) (?:say|want)(?: again)?$/, () => ({ kind: 'ask', aspect: 'when' })],
  [/^(?:what do|what does|does|do) (?:they|he|she|it) (?:need|want)(?: (?:from me|me to do|anything|something|anything from me))?$|^do i (?:need|have) to (?:do anything|reply|answer|respond)(?: (?:about (?:it|this|that)|to (?:it|this|that)))?$|^what (?:do i|should i) (?:need to |have to )?do(?: about (?:it|this|that))?$|^what(?:'s| is| was) the question$|^what did (?:they|he|she) ask(?: me| for)?$|^is (?:it|that|this) (?:urgent|important)$/, () => ({ kind: 'ask', aspect: 'need' })],
  [/^who(?:'s| is| was) (?:it|that|this) from$|^who (?:sent|wrote) (?:it|that|this)$|^when did (?:they|he|she) (?:send|write) (?:it|that|this)$|^when (?:was|did) (?:it|that|this) (?:sent|come|come in|arrive)$|^what (?:time|day|date) (?:was (?:it|that|this) sent|did (?:it|that|this) (?:come|come in|arrive))$/, () => ({ kind: 'ask', aspect: 'who' })],
  [/^what (?:did|does|do|is|was) (?:he|she|they|it|that one|this one|that|this) (?:say|saying|want|write|about|on about)(?: again)?$|^what(?:'s| is| was) (?:it|that|this|that one|this one|that e-?mail|the e-?mail) (?:about|say|saying)(?: again)?$|^(?:summari[sz]e|sum up) (?:it|this|that|this one|that one|this e-?mail|that e-?mail|the e-?mail)(?: for me)?$|^(?:give me |just )?(?:the )?(?:gist|short version|main point|highlights|summary)(?: of (?:it|this|that))?$/, () => ({ kind: 'gist' })],
  // "What did her email say?": the email, not somebody called "her email".
  [new RegExp(`^what (?:did|does) (?:his|her|their|the|that|this|the original|(\\S+(?: \\S+)?)'s) (?:(?:original|last|latest) )?${ONE_MAIL} (?:actually |really )?(?:say|ask|want)(?: for)?(?: again)?$`), (m) => {
    const sender = m[1] ? cleanName(m[1]) : undefined;
    return m[1] && !sender ? null : { kind: 'gist', ...(sender ? { sender } : {}) };
  }],
  [/^what (?:did|does|do) (.+?) (?:say|want|write|need)(?: again)?$|^what(?:'s| is| was) (.+?) (?:saying|asking|want|after|writing about)(?: for| me| about)?$/, (m) => {
    const who = m[1] ?? m[2];
    // "What did he actually say?" wants the words themselves, not a retelling.
    const exact = who.match(/^(.+?) (?:actually|exactly|really)$/);
    if (exact) {
      const name = cleanName(exact[1]);
      if (/^(?:he|she|they|it|that|this)$/.test(exact[1]) || !name) return { kind: 'reread' };
      return { kind: 'find', sender: name };
    }
    const sender = cleanName(who);
    return sender && !/^(?:i|you|we|tyto|people|it|that|this)$/.test(sender) ? { kind: 'gist', sender } : null;
  }],
  [/^(?:(?:read|open|play|hear) )?(?:me )?the other (?:one|e-?mail|message)$|^(?:what about|and) the other(?: one)?$|^not that one the other(?: one)?$/, () => ({ kind: 'other' })],
  [/^(?:(?:read|open|play|hear) )?(?:me )?(?:that|this) (first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) (?:one|e-?mail|message)$/, (m) => ({ kind: 'open', index: parseNumber(m[1])! - 1 })],

  // ── acting on emails by number, or several at once ──
  [new RegExp(`^${FILE_VERB} (?:(?:the|e-?mail|message|number) )*${NUM}(?: (?:one|e-?mail|message))?${MARKED}$`), (m) => {
    const act = fileAct(m[1], m[3]);
    // "Archive the one…" is somebody pointing, not number one.
    if (m[2] === 'one' && !/ (?:number|e-?mail|message) one\b/.test(m[0])) return null;
    const n = parseNumber(m[2]);
    return act && n ? { kind: 'at', act, index: n - 1 } : null;
  }],
  [new RegExp(`^${FILE_VERB} (?:the )?first ${NUM}(?: (?:ones|${MAIL}))?${MARKED}$`), (m) => {
    const n = parseNumber(m[2]);
    return n ? many(fileAct(m[1], m[3]), { numbers: Array.from({ length: Math.min(n, 50) }, (_, i) => i + 1) }) : null;
  }],
  [new RegExp(`^${FILE_VERB} (?:the )?(?:e-?mails? |messages? )?(?:numbers? )?(${NUM}(?:(?: and| number)* ${NUM})+)(?: (?:ones|${MAIL}))?${MARKED}$`), (m) => {
    const numbers = m[2].split(' ').map(parseNumber).filter((n): n is number => !!n);
    return many(fileAct(m[1], m[m.length - 1]), { numbers: Array.from(new Set(numbers)) });
  }],
  [new RegExp(`^${FILE_VERB} (?:all|every|everything)(?: of)?(?: the| my)?(?: ${MAIL})? from (.+?)${MARKED}$`), (m) => {
    const from = whoFrom(m[2]);
    return from ? many(fileAct(m[1], m[3]), { from }) : null;
  }],
  [new RegExp(`^${FILE_VERB} (?:them all|these|those|all(?: of)?(?: them| these| those| the ones you (?:just )?read(?: out)?)?|everything)${MARKED}$`), (m) => many(fileAct(m[1], m[2]))],
  [new RegExp(`^(archive|delete|trash|bin|star) (?:(?:the|that) )?(?:(?:one|e-?mail|message) from (.+)|(.+)'s(?: (?:one|e-?mail|message))?)$`), (m) => {
    const name = whoFrom(m[2] ?? m[3]);
    const act = fileAct(m[1], undefined);
    return name && act ? { kind: act, of: { name } } : null;
  }],

  // ── reading a specific email ──
  [/^(?:read|open|play|hear|get|what'?s|what is)\s+(?:me\s+)?(?:my|the)\s+(?:latest|newest|most recent|last|recent)(?:\s+(?:e-?mail|message|mail|one))?$|^(?:latest|newest|most recent) (?:e-?mail|message)$/, () => ({ kind: 'open_latest' })],
  [new RegExp(`^(?:(?:read|open|play|hear|get|check|find|search for|search|look for|look up|show)\\s+)?(?:me\\s+)?(?:the\\s+|my\\s+|any\\s+|all\\s+|all the\\s+|all my\\s+)?(?:latest\\s+|last\\s+|newest\\s+|most recent\\s+|recent\\s+|new\\s+)?(?:${ONE_MAIL}s?|threads?|conversations?|ones)\\s+((?:from|${TOPIC_WORD})\\s+.+)$`), (m) => parseFind(m[1])],
  [new RegExp(`^(?:any|anything|is there anything|do i have anything|do i have any (?:e-?mails?|messages?|mail)|did i get anything|did i get any (?:e-?mails?|messages?|mail)|have i got anything|anything new|any new (?:e-?mails?|messages?|mail))\\s+((?:from|${TOPIC_WORD})\\s+.+)$`), (m) => {
    // "Anything from Alex?" asks what he said, not to have it all read out.
    const found = parseFind(m[1]);
    return found?.kind === 'find' && found.sender && !found.about ? { kind: 'gist', sender: found.sender } : found;
  }],
  [new RegExp(`^(?:read\\s+|open\\s+)?(?:me\\s+)?(.+?)'s\\s+(?:latest\\s+|last\\s+|newest\\s+|most recent\\s+|new\\s+)?(?:e-?mail|message|mail)(?:\\s+${TOPIC_WORD}\\s+(.+))?$`), (m) => findCommand(m[1], m[2])],
  [/^(?:did|has) (?:anyone|anybody|someone|somebody) (?:e-?mail(?:ed)?|write|wrote|written|message(?:d)?|get in touch|got in touch)(?: (?:me|to me))?(?: today| yet)?$/, () => ({ kind: 'check_inbox' })],
  [new RegExp(`^(?:did|has)\\s+(.+?)\\s+(?:e-?mail(?:ed)?|written|write|wrote|reply|replied|respond|responded|answer|answered|get back to me|gotten back to me|got back to me)(?:\\s+(?:me|back|yet|to me))*(?:\\s+${TOPIC_WORD}\\s+(.+?))?(?:\\s+yet)?$`), (m) => {
    // A yes-or-no question: answer it with what they said, not a whole reading.
    const found = findCommand(m[1], m[2]);
    return found?.kind === 'find' && found.sender && !found.about ? { kind: 'gist', sender: found.sender, newest: true } : found;
  }],
  [/^(?:find|search for|search|look for|look up)\s+(.+)$/, (m) => parseFind(m[1])],
  [new RegExp(`^(?:(?:read|open|play|hear|get|go to)\\s+(?:me\\s+)?)?(?:(?:the|e-?mail|message|number|no)\\s+)*${NUM}(?:\\s+(?:one|e-?mail|message))?$`), (m) => {
    const n = parseNumber(m[1]);
    return n && n > 0 ? { kind: 'open', index: n - 1 } : null;
  }],
  [new RegExp(`^(?:(?:read|open|play)\\s+)?(?:e-?mail |message )?number\\s+${MISHEARD_NUM}$`), (m) => {
    const n = NUMBER_WORDS[m[1]];
    return n ? { kind: 'open', index: n - 1 } : null;
  }],
  [new RegExp(`^(?:open|read|play|hear)(?:\\s+(?:me\\s+)?${PRONOUN})?(?:\\s+to me)?$|^what does it say$|^read (?:it|that|this) to me$`), () => ({ kind: 'open_current' })],
  [/^(?:read (?:it|that|this|the email|the message) (?:again|one more time|once more)|read (?:it|that|this) from the (?:top|beginning|start)|from the (?:top|beginning|start)|read (?:it|that|this|the whole thing) in full|(?:read |tell |give )?(?:me )?(?:the|his|her|their)? ?(?:exact|actual) (?:words|wording)|what (?:exactly|were (?:the|his|her|their) exact words|did (?:he|she|they|it) (?:actually|exactly) say|exactly did (?:he|she|they|it) say)|in (?:his|her|their) own words|(?:read it )?(?:word for word|verbatim)|read the whole (?:thing|e-?mail|message)|read (?:the )?(?:whole|full|entire) (?:thing|e-?mail|message)|start (?:it )?from the (?:top|beginning))$/, () => ({ kind: 'reread' })],

  // ── list navigation ──
  [/^(?:the )?one before (?:that|this|it)$|^(?:go )?back to the (?:last|previous) (?:one|e-?mail|message)$|^(?:read |open )?the previous (?:one|e-?mail|message)(?: again)?$/, () => ({ kind: 'previous' })],
  [/^(?:next|skip|skip it|skip this|skip that|skip this one|skip that one|move on|next one|the next one|next e-?mail|next message|go to the next(?: one)?|go next|read (?:me )?the next(?: one| e-?mail| message)?)$/, () => ({ kind: 'next' })],
  [/^(?:previous|prev|back|go back|previous one|the previous one|previous e-?mail|previous message|the one before|one before|last one|the last one)$/, () => ({ kind: 'previous' })],
  [/^(?:more|continue|keep going|keep reading|go on|carry on|read more|tell me more|read the rest|the rest|what else|next (?:five|page|ones|batch|few)|more (?:e-?mails?|messages?)|and then|go on from there|carry on reading)$/, () => ({ kind: 'continue' })],

  [/^(?:resume|unpause|un pause|pick up where (?:i|we|you) left off|where (?:was i|were we))$/, () => ({ kind: 'resume' })],
  [new RegExp(`^(?:read|play)(?: me)? (?:them all|all of them|all|everything|every (?:e-?mail|message)|them one after (?:another|the other))$|^(?:read|play)(?: me)?(?: all)?(?: my| the)? ${MAIL} (?:continuously|non ?-?stop|without stopping|back to back|one after (?:another|the other))$|^(?:keep reading|read) (?:continuously|non ?-?stop|without stopping)$|^continuous reading$`), () => ({ kind: 'read_all' })],

  // ── inbox overview ──
  [/^(?:(?:read|give|tell) me )?(?:just |only )?(?:the )?(?:(?:senders?|names) and (?:the )?(?:subjects?|subject lines?|titles)|senders|subjects|subject lines)(?: only)?$|^who are (?:they|these)(?: all)? from$|^skim (?:through )?(?:them|it|(?:my |the )?(?:e-?mails?|inbox|list))$/, () => ({ kind: 'list_inbox' })],
  [new RegExp(`^(?:(?:check|read|open|show|list|what are) )?(?:me )?(?:my |the )?(?:starred|flagged)(?: (?:${MAIL}|ones?))?$`), () => ({ kind: 'starred' })],
  [new RegExp(`^(?:list|read (?:me )?(?:the|a) (?:full |whole )?list(?: of)?|give me (?:the|a) (?:full |whole )?list(?: of)?|go down the list)(?: (?:them|them all|all|all of them|everything|my|the|new|unread|again|${MAIL}))*$|^(?:the )?(?:full |whole )?list$|^(?:what are|who are) (?:the others|the rest|they all)(?: from)?$`), () => ({ kind: 'list_inbox' })],
  [/^(?:is there |do i have |have i got )?(?:anything|any ?thing) (?:important|urgent|i need to (?:do|deal with|know|answer)|that needs (?:me|an answer|a reply))(?: today)?$|^(?:give me (?:a|the) )?(?:quick )?(?:briefing|update|rundown|overview)$|^catch me up$|^what(?:'s| is) (?:in my inbox|going on|waiting(?: for me)?)$|^what(?:'ve| have) i got(?: (?:today|this morning|in there|then))?$|^tell me what(?:'s| is)? new$/, () => ({ kind: 'check_inbox' })],
  [/^(?:(?:check|read|open|show)\s+)?(?:my\s+|the\s+)?sent(?:\s+(?:folder|mail|e-?mails?|messages?|box))?$|^did (?:it|that) (?:send|go through)$/, () => ({ kind: 'check_sent' })],
  [/^(?:dismiss|clear|ignore)(?: (?:the |that )?(?:warning|alert|notice|send warning|it))?$|^forget (?:the |that )?(?:warning|alert|notice)$/, () => ({ kind: 'dismiss_pending_send' })],
  [new RegExp(`^(?:(?:check|read|open|hear|go to|go through|show|just)\\s+)?(?:me\\s+)?(?:my\\s+|the\\s+)?(?:new\\s+|unread\\s+)?(promotions?|promos?|social|updates?|forums?)(?:\\s+(?:tab|folder|category|${MAIL}))?$`), (m) => ({ kind: 'check_tabs', tab: TAB_NAMES.find(([re]) => re.test(m[1]))![1] })],
  [new RegExp(`^(?:(?:check|read|open|hear|go to|go through|show)\\s+)?(?:me\\s+)?(?:my\\s+|the\\s+)?others?(?:\\s+(?:ones|tabs?|folders?|categories|${MAIL}))?$`), () => ({ kind: 'check_tabs' })],
  [new RegExp(`^(?:check|read|get|scan|go through|look at|open|what'?s in|what is in|show)(?:\\s+(?:my|the|me|all|all my|me my))*\\s+(?:new\\s+|unread\\s+)?${MAIL}$`), () => ({ kind: 'check_inbox' })],
  [new RegExp(`^(?:any|do i have any|have i got any|did i get any|are there any|got any|any more)(?:\\s+(?:new|unread|more))*\\s+${MAIL}(?: today)?$|^what ${MAIL} (?:do i have|have i got)(?: today)?$`), () => ({ kind: 'check_inbox' })],
  [new RegExp(`^(?:new|unread|my new|my unread|my)\\s+${MAIL}$|^${MAIL}$|^(?:what'?s new|anything new|what did i miss|whats new)$`), () => ({ kind: 'check_inbox' })],

  // ── replying ──
  [new RegExp(`^(?:reply|respond|answer|write back)(?: back)?(?: to)? (?:all|everyone|everybody|all of them|them all|the (?:whole )?group)(?! (?:my|the|of|these|those|new|unread|e-?mails?|messages?)\\b)(?:(?: ${TOPIC_JOIN})? (.+))?$`), (m) => ({ kind: 'reply_all', ...(m[1] ? { body: m[1] } : {}) })],
  [/^forward(?: .+)?$/, () => ({ kind: 'forward' })],
  [new RegExp(`^(?:reply|respond|answer|write back|reply back)(?:\\s+to\\s+${PRONOUN})?$`), () => ({ kind: 'reply' })],
  // The lead-in alone, when a thinking pause ended the turn before the words:
  // "Reply saying…", "Tell him…", "Let them know that…". Open the reply and
  // ask for the words; never make a draft out of "saying" or "that".
  [new RegExp(`^(?:reply|respond|answer|write back|reply back)(?:\\s+(?:to\\s+)?(?:${PRONOUN}))?\\s+${TOPIC_JOIN}$`), () => ({ kind: 'reply' })],
  [/^(?:tell|let) (?:them|him|her)(?: know)?(?: that)?$/, () => ({ kind: 'reply' })],
  // "Answer her saying …", and "Reply to him … I can meet" merged across a pause.
  [new RegExp(`^(?:reply|respond|answer|write back)\\s+(?:to\\s+)?(?:him|her|them)\\s+(?!(?:e-?mails?|messages?|mail|note|last|latest|newest|new|first|second|other|one)\\b)(?:${TOPIC_JOIN}\\s+)?(.+)$`), (m) => {
    const body = m[1].trim();
    return body.split(/\s+/).length >= 2 ? { kind: 'reply', body } : null;
  }],
  [new RegExp(`^(?:reply|respond|answer|write back)(?:\\s+to\\s+${PRONOUN})?\\s+${TOPIC_JOIN}\\s+(.+)$`), (m) => ({ kind: 'reply', body: m[1] })],
  [/^(?:tell|let) (?:them|him|her) (?:know )?(?:that )?(.+)$/, (m) => ({ kind: 'reply', body: m[1] })],
  [new RegExp(`^(?:reply|respond|answer|write back)(?: to)? (?:the |that |e-?mail |message )?(?:number )?(last|${NUM.slice(1, -1)})(?: (?:one|e-?mail|message))?(?:\\s+${TOPIC_JOIN}\\s+(.+))?$`), (m) => {
    // "Reply ten" is an answer, not a place in the list.
    if (!/ to |\bnumber\b| (?:one|e-?mail|message)\b/.test(m[0])) return null;
    const at = m[1] === 'last' ? -1 : parseNumber(m[1])! - 1;
    return m[2] ? { kind: 'reply', at, body: m[2] } : { kind: 'reply', at };
  }],
  [new RegExp(`^(?:reply|respond|write back)\\s+to\\s+(.+?)(?:\\s+${TOPIC_JOIN}\\s+(.+))?$`), (m) => {
    const to = cleanName(m[1]);
    if (!to) return null;
    return m[2] ? { kind: 'reply', to, body: m[2] } : { kind: 'reply', to };
  }],
  // Direct inline reply without "saying": "Reply, four works ... actually make that four fifteen"
  [/^(?:reply|respond|write back)\s+(?!to\b|back\b|all\b|please\b|reply\b|respond\b|thanks\b|thank you\b|tyto\b|now\b)(.+)$/, (m) => {
    const body = m[1].trim();
    return body.split(/\s+/).length >= 2 ? { kind: 'reply', body } : null;
  }],

  // ── composing ──
  // One-shot compose with an explicit subject (and optional body):
  // "send an email to Emmanuel, subject testing Tyto 6.2, this app is great"
  [/^(?:send|write|compose|draft|create|start|new|make)\s+(?:a\s+|an\s+)?(?:new\s+|quick\s+)?(?:e-?mail|message|mail|note)\s+to\s+(.+?)\s+(?:with\s+)?(?:the\s+)?subject(?:\s+line)?(?:\s+is)?\s+(.+)$/, (m, orig) => composeWithSubject(m[1], m[2], orig)],
  [/^(?:e-?mail|message|write to)\s+(.+?)\s+(?:with\s+)?(?:the\s+)?subject(?:\s+line)?(?:\s+is)?\s+(.+)$/, (m, orig) => composeWithSubject(m[1], m[2], orig)],
  [new RegExp(`^(?:send|write|compose|draft|create|start|new|make)\\s+(?:a\\s+|an\\s+)?(?:new\\s+|quick\\s+)?(?:e-?mail|message|mail|note)(?:\\s+to\\s+(.+?))?(?:\\s+${TOPIC_JOIN}\\s+(.+))?$`), (m) => composeFrom(m[1], m[2])],
  [new RegExp(`^(?:send|e-?mail|write|message|shoot|drop|fire off)\\s+(.+?)\\s+(?:a|an)\\s+(?:quick\\s+|short\\s+)?(?:e-?mail|message|mail|note|line)(?:\\s+${TOPIC_JOIN}\\s+(.+))?$`), (m) => composeFrom(m[1], m[2])],
  [new RegExp(`^(?:e-?mail|message|write to|send (?:an? )?(?:e-?mail|message) to)\\s+(.+?)(?:\\s+${TOPIC_JOIN}\\s+(.+))?$`), (m) => composeFrom(m[1], m[2], true)],

  // ── acting on the open email ──
  [new RegExp(`^(?:mark|keep|leave|make)(?: ${PRONOUN})?(?: as)? unread$`), () => ({ kind: 'mark_unread' })],
  [new RegExp(`^(?:star|flag)(?: ${PRONOUN})?$|^(?:put|add) a (?:star|flag) (?:on|to) ${PRONOUN}$`), () => ({ kind: 'star' })],
  [new RegExp(`^(?:unstar|unflag)(?: ${PRONOUN})?$|^(?:remove|take off|take) the (?:star|flag)(?: (?:off|from)(?: ${PRONOUN})?)?$`), () => ({ kind: 'unstar' })],
  [/^mark(?: (?:it|this|that|this e-?mail|the e-?mail|this message|the message))?(?: as)? read$/, () => ({ kind: 'mark_read' })],
  [new RegExp(`^archive(?:\\s+${PRONOUN})?$|^(?:move|put) (?:it|this|that) (?:in|to|into) (?:the )?archive$`), () => ({ kind: 'archive' })],
  // Never permanent, never in bulk: said plainly rather than half done.
  [/^(?:permanently (?:delete|remove|erase)|(?:delete|erase|remove) (?:it |this |that |them )?(?:forever|permanently|for good)|empty (?:the |my )?(?:trash|bin)|clear (?:out )?(?:the |my )?(?:trash|bin))\b/, () => ({ kind: 'delete_forever' })],
  [/^(?:delete|trash|bin|throw away|throw out|get rid of|remove|clear) (?:all|every|each|everything|the rest|them all|all of (?:them|these|those|my|the))\b|^(?:delete|trash|bin) (?:these|those|them)(?: all)?$|^(?:delete|trash) (?:all )?(?:my |the )?(?:e-?mails|messages|inbox)\b/, () => ({ kind: 'trash_many' })],
  [new RegExp(`^(?:delete|trash|bin|throw away|throw out|get rid of|remove)(?:\\s+${PRONOUN})?$|^(?:move|put|throw) (?:it|this|that) (?:in|to|into) (?:the )?(?:trash|bin)$`), () => ({ kind: 'trash' })],
  [/^(?:undo|undo that|undo it|take that back|bring it back|put it back|restore it|oops|wait undo)$/, () => ({ kind: 'undo' })],

  // ── Tyto's own settings ──
  [/^what (?:can i|settings can i|things can i|preferences can i) (?:change|adjust|customize|customise|set)$|^what (?:settings|preferences|options) (?:are there|do you have|can i change)$/, () => ({ kind: 'what_can_i_change' })],
  [/^(?:turn on|enable|switch on|use|play) (?:the |a )?(?:processing|thinking|working|waiting) (?:sound|chime|tone|cue)$|^(?:processing|thinking|working|waiting) (?:sound|chime|tone|cue) on$/, () => ({ kind: 'processing_sound', on: true })],
  [/^(?:turn off|disable|switch off|stop|mute|no) (?:the |a )?(?:processing|thinking|working|waiting) (?:sound|chime|tone|cue)$|^(?:processing|thinking|working|waiting) (?:sound|chime|tone|cue) off$/, () => ({ kind: 'processing_sound', on: false })],
  // Whole sentences only, so "turn off the vibration on your phone" isn't one.
  [/^(?:turn on|switch on|enable) (?:the |my )?(?:haptics?(?: feedback)?|vibrations?)$|^(?:(?:turn|switch) )?(?:the |my )?(?:haptics?(?: feedback)?|vibrations?) (?:back )?on$/, () => ({ kind: 'haptics', on: true })],
  [/^(?:turn off|switch off|disable) (?:the |my )?(?:haptics?(?: feedback)?|vibrations?)$|^(?:(?:turn|switch) )?(?:the |my )?(?:haptics?(?: feedback)?|vibrations?) off$/, () => ({ kind: 'haptics', on: false })],
  [/^(?:are|is) (?:the |my )?(?:haptics?(?: feedback)?|vibrations?) (?:turned |switched )?(?:on|off)$/, () => ({ kind: 'haptics_status' })],
  [/^(?:(?:open|show|show me|go to|take me to|bring up|get to) )?(?:the |your |my |tyto'?s? )?(?:settings|preferences)(?: (?:screen|page|menu|button))?$|^where(?:'s| is| are) (?:the |your |my |tyto'?s )?(?:settings|preferences)(?: (?:screen|page|menu|button))?$/, () => ({ kind: 'settings' })],
  [/^(?:close|leave|exit|get out of|quit|done with|i'?m done with|finished with) (?:the |your |my )?(?:settings|preferences)$/, () => ({ kind: 'close_settings' })],
  [/^(?:how|where) (?:do|can|would) i (?:sign|log) out$/, () => ({ kind: 'how_sign_out' })],
  [/^(?:go back to|use|switch back to|put back|give me|bring back|can i have|i want|i prefer(?:red)?|i liked) (?:the |your |my )?(?:previous|last|old|other|earlier|first) voice(?: (?:back|better|again))?$|^(?:the )?(?:previous|old) voice$/, () => ({ kind: 'previous_voice' })],
  [/^(?:be |speak |talk |go |read )?(?:a (?:bit|little|lot) )?(?:quieter|softer|more quietly|less loud)$|^(?:too loud|you'?re too loud|you are too loud|volume down|turn (?:it|the volume|yourself) down)$/, () => ({ kind: 'quieter' })],
  // ── voice ──
  [/^(?:(?:speak|talk|read|go) )?(?:a (?:bit|little|lot)|much|even) (?:faster|quicker)$|^you (?:talk|speak|read) (?:way |much |a bit |far )?too (?:slow|slowly)$|^(?:faster|speed up|speed it up|go faster|talk faster|speak faster|read faster|(?:a )?bit faster|a little faster|quicker|too slow|you'?re too slow|you'?re slow)$/, () => ({ kind: 'faster' })],
  [/^(?:(?:speak|talk|read|go) )?(?:a (?:bit|little|lot)|much|even) slower$|^(?:speak|talk|read|go) more slowly$|^you (?:talk|speak|read) (?:way |much |a bit |far )?too (?:fast|quick|quickly)$|^slow (?:it )?down (?:a (?:bit|little)|a lot)$|^(?:slower|slow down|slow it down|go slower|talk slower|speak slower|read slower|(?:a )?bit slower|a little slower|too fast|you'?re too fast|you'?re fast)$/, () => ({ kind: 'slower' })],
  [/^(?:change|switch|different|another|new|next|try another|try a different|use a different|use another|pick a different)(?: the| your)? voices?$|^(?:change|switch) (?:your|the) voice$|^(?:choose|pick|select) (?:a |your |the |my )?voice$|^voice (?:settings|options)$|^(?:open )?(?:the )?voice (?:settings|picker|menu)$|^(?:can i|let me|i want to|i'?d like to) (?:change|choose|pick|hear) (?:the |your |a different |another |other )?voices?$/, () => ({ kind: 'change_voice' })],
  [/^(?:what|which) voices (?:are there|do (?:i|you) have|can (?:i|you) (?:use|do)|are (?:available|installed))$|^(?:list|name) (?:the |your |my |all )?voices$|^what voices$/, () => ({ kind: 'list_voices' })],
  [/^(?:what|which)(?:'s| is) (?:this|that|your|the current|the) voice(?: called)?$|^what voice is (?:this|that)$|^what(?:'s| is) your voice called$|^who am i listening to$/, () => ({ kind: 'which_voice' })],
  [/^(?:use|switch to|change to|try|pick|choose|i want|give me|can i have|go back to) (?:the )?([a-z]+)(?:'s)? voice$|^(?:use|switch to|change to|try) (?:the )?voice (?:called |named )?([a-z]+)$|^(?:switch|change|set) (?:the |your )?voice to (?:the )?([a-z]+)$|^(?:use|switch to) ([a-z]+)$/, (m) => {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4];
    return ['it', 'that', 'this', 'archive', 'trash', 'gmail', 'english', 'him', 'her', 'them'].includes(name) ? null : { kind: 'use_voice', name };
  }],

  [/^(?:(?:speak|talk|be|go) )?(?:a (?:bit|little|lot)|much) louder$|^(?:louder|speak up|talk louder|speak louder|too quiet|you'?re too quiet|i can'?t hear you|volume|volume up|turn (?:it|the volume) up)$/, () => ({ kind: 'volume' })],
  [/^(?:what|which) (?:version|build)(?: (?:is this|are you|am i (?:on|using)|of tyto(?: is this)?))?$|^(?:version|build)(?: number)?$/, () => ({ kind: 'version' })],

  // ── conversation ──
  [/^(?:pause|pause (?:tyto|listening|reading|it|that|for (?:a|one) (?:moment|minute|second|bit))|(?:stop|wait)(?: (?:stop|wait))+|stop|stop listening|stop talking|stop reading|be quiet|quiet|shut up|wait|wait a (?:minute|moment|second|sec)|hold on|hang on|(?:give me )?(?:a|one|just a) (?:minute|moment|second|sec)|give me a bit|let me think(?: about it)?|i need a (?:moment|second|minute)|i'?ll think about it|not yet i'?m thinking|be right back|i'?ll be right back)$/, () => ({ kind: 'pause' })],
  [/^how many (?:new |unread )?(?:e-?mails?|messages?|mails?)(?: (?:do i have|have i got|are there|is there))?(?: left| now| today)?$/, () => ({ kind: 'check_inbox' })],
  [/^(?:who else (?:was|is|got|gets|has been)?\s*(?:on|in|included|copied|cc'?d|in on)?\s*(?:it|this|that|the (?:email|thread|message))?(?: on it)?(?: as well| too)?|(?:was|is) (?:anyone|anybody|someone) (?:else )?(?:copied|cc'?d|included|on it|on this)|who (?:did|was) (?:it|this|that) (?:go|sent|addressed) to|who(?:'s| is| was) (?:it|this|that) (?:to|addressed to))$/, () => ({ kind: 'included' })],
  [/^(?:who are you|what are you|what is this|what is tyto|what's tyto|who is this|who am i talking to)$/, () => ({ kind: 'identity' })],
  [/^(?:how (?:does this|do you|does tyto|does it) work|how do i use (?:this|you|it|tyto|this app|this thing)|(?:play|start|repeat|hear|give me|do|show me) (?:the |your )?(?:intro|introduction|tutorial)(?: again)?|(?:the )?(?:intro|introduction|tutorial))$/, () => ({ kind: 'intro' })],
  [/^(?:help|help me|what can (?:you do|i say|i ask)|what do i say|what are my options|options|commands|i'?m lost|i'?m stuck|i'?m confused|what else can you do)$/, () => ({ kind: 'help' })],
  [/^(?:repeat|repeat that|repeat it|say (?:that|it) again|again|what did you (?:just )?(?:say|ask|ask me)|what did you say (?:just now|just then|there)|pardon|pardon me|sorry|come again|what|huh|one more time|can you repeat(?: that)?|i didn'?t catch that|say again)$/, () => ({ kind: 'repeat' })],
  [/^(?:yes|yeah|yep|yup|ya|yah|aye|och aye|uh-? ?huh|mm-? ?hmm+|sure|ok|okay|please|yes please|go ahead|do it|please do|sounds good|alright|all right|of course|definitely|correct|right|confirm|that'?s right|yes do it|absolutely|obviously|(?:yes|yeah|yep|aye) (?:obviously|of course|definitely|absolutely|please do|do that|go on|go ahead|that'?s right|i'?m sure))$/, () => ({ kind: 'yes' })],
  [/^(?:no|nope|nah|no thanks|no thank you|not now|not right now|not yet|none|nothing|none of them|none of those|neither|neither (?:one|of (?:them|those))|i'?m good|i'?m fine|i'?m ok|i'?m okay|don'?t|cancel|never ?mind|forget it|no that'?s okay|no it'?s fine)$/, () => ({ kind: 'no' })],
  [/^(?:thanks|thank you|thank you so much|thanks a lot|cheers|great|perfect|cool|nice|awesome|got it)$/, () => ({ kind: 'thanks' })],
  [/^(?:goodbye|good bye|bye|bye bye|bye tyto|see you|see ya|later|that(?:'?s| is) all|that(?:'?s| is) it|that will be all|i'?m done|all done|done|we'?re done|exit|quit|go to sleep|sleep|thanks that(?:'?s| is) all|thank you that(?:'?s| is) all|thanks bye|thank you bye|that(?:'?s| is) all for now|nothing else)$/, () => ({ kind: 'goodbye' })],
  [/^(?:hi|hello|hey|hey there|hi there|hello there|good (?:morning|afternoon|evening)|what'?s up|howdy|yo|morning)$/, () => ({ kind: 'greeting' })],
];

function cleanTopic(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const t = raw
    .replace(/^(?:the|my|a|an|that|this|those|these|some|any)\s+/, '')
    .replace(/\s+(?:e-?mails?|messages?|thread|please|again)$/, '')
    .trim();
  return t || undefined;
}

// "from my flight last month" is a time, not a person — leave those to the AI.
const NOT_A_SENDER = /\b(?:last|this|next|month|week|year|yesterday|today|tonight|ago|my trip|my flight|my order|the trip|the flight|the order)\b/;

function findCommand(rawSender: string | undefined, rawTopic: string | undefined): Command | null {
  const sender = rawSender ? cleanName(rawSender) : undefined;
  if (rawSender && (!sender || NOT_A_SENDER.test(rawSender))) return null;
  const about = cleanTopic(rawTopic);
  if (!sender && !about) return null;
  // "that email where somebody asked about a room" describes an email. Its words
  // aren't a search; leave it to someone who can work out which would be.
  if (about && (about.split(' ').length > 5 || /\b(?:where|who|whoever|somebody|someone|something|when|that|which|i|he|she|they)\b/.test(about))) return null;
  return { kind: 'find', ...(sender ? { sender } : {}), ...(about ? { about } : {}) };
}

// "from sarah about dinner", "about the lease from my landlord",
// "invoices from amazon", "the lease".
function parseFind(rest: string): Command | null {
  const r = rest.trim();
  let m = r.match(new RegExp(`^from\\s+(.+?)(?:\\s+${TOPIC_WORD}\\s+(.+))?$`));
  if (m) return findCommand(m[1], m[2]);
  m = r.match(new RegExp(`^${TOPIC_WORD}\\s+(.+?)(?:\\s+from\\s+(.+))?$`));
  if (m) return findCommand(m[2], m[1]);
  // "invoices from amazon": only a short name counts as the sender.
  m = r.match(/^(.+?)\s+from\s+((?:\S+\s?){1,2})$/);
  if (m) return findCommand(m[2], m[1]);
  if (/\sfrom\s/.test(r)) return null;
  return findCommand(undefined, r);
}

function composeFrom(rawTo: string | undefined, body: string | undefined, requireName = false): Command | null {
  // "emmanuel who works at mcgill" → "emmanuel at mcgill"
  const to = rawTo ? cleanName(rawTo.replace(/\s+who(?:'s|\s+is|\s+works)?\s+(?:for\s+|(?=(?:at|from|with)\s))/, (m) => (/for\s$/.test(m) ? ' at ' : ' '))) : undefined;
  if (rawTo && !to) return null; // something sentence-shaped where the name should be — let the AI sort it out
  if (requireName && !to) return null;
  const cmd: Command = { kind: 'compose' };
  if (to) cmd.to = to;
  if (body) cmd.body = body;
  return cmd;
}

// Extract explicit subject + optional body from a one-shot compose request.
// Uses original punctuation when present (e.g., "subject testing Tyto 6.2. This app is great")
// without splitting decimal numbers like "6.2", or explicit cues like "saying" / "body".
function composeWithSubject(rawTo: string, normalizedRest: string, original: string): Command | null {
  const to = cleanName(rawTo.replace(/\s+who(?:'s|\s+is|\s+works)?\s+(?:for\s+|(?=(?:at|from|with)\s))/, (m) => (/for\s$/.test(m) ? ' at ' : ' ')));
  if (!to) return null;
  // "Alex saying the subject of my talk…" is talk about a subject, not the
  // subject field: left to the older rules.
  if (/\b(?:saying|says|say|about|that|telling|asking|letting|regarding|concerning)\b/.test(to) || /^of\b/.test(normalizedRest)) return null;
  // Locate the tail after "subject [line] [is][:]" in the original text to preserve capitals & punctuation.
  const origMatch = original.match(/\bsubject(?:\s+line)?(?:\s+is)?\s*[:,]?\s+([\s\S]+)$/i);
  const rawRest = (origMatch?.[1] ?? normalizedRest).trim();
  if (!rawRest) return null;
  // The full stop in "Dr." or "p.m." doesn't end a subject.
  const masked = rawRest
    .replace(/\b(?:dr|mr|mrs|ms|st|prof|jr|sr|vs|[ap]\.m|no(?=\.\s*\d))\./gi, (m) => m.replace(/\./g, '\u0001'))
    .replace(/\b([A-HJ-Z])\./g, '$1\u0001');
  const unmask = (s: string) => s.replace(/\u0001/g, '.');

  // 1. Explicit body marker: "subject testing Tyto 6.2, body / message / saying ..."
  const explicit = masked.match(/^(.+?)(?:[,;:.]?\s+)(?:body|message|saying|that says|to say|telling (?:them|him|her)|letting (?:them|him|her) know)\s*[:,]?\s+([\s\S]+)$/i);
  if (explicit) {
    const subject = unmask(explicit[1].replace(/[.,;:\s]+$/, '')).trim();
    const body = unmask(explicit[2]).trim();
    if (subject && body) return { kind: 'compose', to, subject, body };
  }

  // 2. Punctuation boundary in original text (comma, semicolon, or sentence end not inside a decimal like 6.2).
  const punct = masked.match(/^([^.?!,;]+(?:\.\d+[^.?!,;]*)*)[.?!,;]\s+([\s\S]+)$/);
  if (punct) {
    const subject = unmask(punct[1]).trim();
    const body = unmask(punct[2]).trim();
    if (subject && body && subject.split(/\s+/).length <= 12) {
      return { kind: 'compose', to, subject, body };
    }
  }

  // 3. Short tail with no body separator: treat the whole tail as the subject only.
  if (rawRest.split(/\s+/).length <= 8) {
    return { kind: 'compose', to, subject: rawRest.replace(/[.]+$/, '').trim() };
  }

  // 4. Long unpunctuated utterance: let the AI split subject and body cleanly.
  return null;
}

export function matchCommand(text: string): Command | null {
  const plain = normalize(text);
  if (!plain) return null;
  // Try the sentence as said first (so "hey" and "please" can match on their
  // own), then with conversational filler removed. From the front first: the
  // last words may be part of a message ("please tell her I'm leaving now").
  for (const candidate of unique([plain, stripFillers(plain, true), stripFillers(plain)])) {
    for (const [re, build] of rules) {
      const m = candidate.match(re);
      if (!m) continue;
      const cmd = build(m, text);
      if (cmd) return cmd;
    }
  }
  // "Any deals in my promotions?" A short request that names a Gmail tab is
  // about that tab, whatever else is round it.
  const tab = plain.split(' ').length <= 8 && plain.match(/\b(promotions?|promos?|social|forums?)\b/);
  if (tab) return { kind: 'check_tabs', tab: TAB_NAMES.find(([re]) => re.test(tab[1]))![1] };
  return null;
}

function unique(xs: string[]): string[] {
  return Array.from(new Set(xs.filter(Boolean)));
}
