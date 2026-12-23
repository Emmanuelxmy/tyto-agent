import { normalize } from './commands';

// What people say before, around and instead of what they mean: fillers, false
// starts, swearing, changes of mind. All of this runs on the phone, before
// anything is matched or sent to the AI.
//
// Never used to decide whether to send. "Um, no wait, send it" must not be
// tidied into "send it"; the composer sees the sentence exactly as it was said.

// A change of mind: only what follows counts.
const RESTART = /^.*\b(?:no wait|wait no|no actually|actually no|no sorry|sorry no|scratch that|strike that|forget that|never ?mind that|or rather|let me start again|what i mean is|no hang on|hang on no|sorry i mean(?:t)?|no i mean(?:t)?)\b\s*/;
const FILLER = /\b(?:um+|uh+|er+m?|hmm+|mm+|erm|you know|kind of like|sort of like)\b/g;
const LIKE = /\b(can you|could you|just|like|it|me|is|was|so) like\b/g;
const EXASPERATION = /\b(?:(?:oh |ah )?for (?:goodness|god'?s?|gods|heaven'?s?|heavens|pete'?s|petes|crying|fuck(?:'?s)?|christ'?s)(?: sakes?| out loud)?|(?:oh )?(?:my )?(?:god|gosh)|damn(?: it)?|dammit|bloody(?: hell)?|(?:the )?hell|fuck(?:ing)?|shit|crap|jesus(?: christ)?|christ|ugh+|argh+|come on|oh come on|seriously|honestly|goddamn(?: it)?|freaking)\b/g;
const PREAMBLE = /^(?:(?:so|well|right|okay|ok|and|but|oh|ah|yeah|yes|yep|no|hey|hi|look|listen|actually|anyway|alright|all right|sorry|please|tyto|then|now|just|hang on|hold on|wait|stop) )+/;
const REQUEST_FRAME = /^(?:(?:can|could|would|will) you (?:please |just )?|i (?:just |really )?(?:want|need|would like|'d like) (?:you )?to |i said (?:to )?|i asked you to |i (?:just )?want to |i told you to |let'?s |why don'?t you |would you mind |go ahead and |go on and |you can |just )/;

export interface Heard {
  text: string;     // what to act on, in their words where possible
  said: string;     // the same, normalized
  upset: boolean;   // swearing, sighing, "you never listen"
  restarted: boolean; // they changed their mind partway through
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

// "read read me the the school one" → "read me the school one"
function dropStutter(s: string): string {
  let out = s;
  for (let i = 0; i < 3; i++) out = out.replace(/\b(\w+(?:'\w+)?(?: \w+)?) \1\b/g, (all, w) => (/^\d+$/.test(w) || w === 'that' || w === 'had' ? all : w));
  return out;
}

export const calmed = (said: string): string => tidy(said.replace(EXASPERATION, ' '));

export function understand(text: string): Heard {
  const raw = normalize(text).replace(/\b(what|that|who|it|where)s\b/g, "$1's").replace(/\bwhat'?re\b/g, 'what are').replace(/\b(do|did|does|is|was|ca|wo|could|would)nt\b/g, "$1n't");
  let s = tidy(raw.replace(FILLER, ' '));
  const calm = calmed(s);
  const upset = calm !== s || COMPLAINT.test(raw);
  s = dropStutter(calm.replace(LIKE, '$1'));
  let restarted = false;
  const tail = s.replace(RESTART, '');
  if (tail !== s && tail) {
    restarted = true;
    s = tail;
  }
  return { text: s === normalize(text) ? text.trim() : s, said: s, upset, restarted };
}

// The request underneath "yeah okay can you just…". Tried only after the
// sentence itself matched nothing, so "no" and "okay" still mean themselves.
// `keepEnd`: leave the end alone. "Tell her I'm leaving now" ends in their words.
export function bare(said: string, keepEnd = false): string {
  let out = said;
  for (let i = 0; i < 4; i++) {
    const front = out.replace(PREAMBLE, '').replace(REQUEST_FRAME, '');
    const next = tidy(keepEnd ? front : front.replace(/ (?:please|thanks|thank you|for me|now|then|would you|will you|can you|this time|tyto|okay|ok|yeah|yep|right|alright)$/, ''));
    if (next === out || !next) break;
    out = next;
  }
  return out;
}

// ─── Complaints ──────────────────────────────────────────────────────────────

const COMPLAINT = /\b(?:you(?:'re| are)? (?:never|not|aren't|don'?t) (?:listen|listening|understand|understanding|getting it|get it|hear|hearing)|you (?:keep|already) (?:saying|said|telling|told|asking|asked)|(?:this|that|it)(?:'s| is)(?: so| really)? (?:annoying|useless|ridiculous|stupid|frustrating|hopeless)|you(?:'re| are) (?:useless|annoying|hopeless|stupid|an idiot|driving me)|stop (?:saying|telling me|asking|repeating|explaining)|i (?:just )?(?:told|said) you)\b/;
export const isComplaint = (said: string) => COMPLAINT.test(said);
// "I told you, Rivera" still has the answer in it.
export const pastComplaint = (said: string) => tidy(said.replace(COMPLAINT, ' ').replace(/^(?:already|that|it|the) /, ''));
export const WANTS_LESS_TALK = /\bstop (?:saying|telling me|asking|repeating|explaining)\b|\byou talk too much\b|\b(?:too many|enough) (?:words|questions)\b/;
export const TOO_LONG = /\b(?:too long|too much|get to the point|cut to the chase|bottom line|long story short|the short version|skip to the (?:point|end|important (?:bit|part))|just the (?:point|gist|important (?:bit|part)))\b/;

// ─── Corrections ─────────────────────────────────────────────────────────────

const WRONG = /^(?:(?:no+|nope|sorry|wait|oh|ah) )*(?:not (?:that|this)(?: one| email| person)?|(?:that'?s |it'?s )?(?:the )?wrong (?:one|email|person|alex|message)|that(?:'?s| is| was)(?: not|n't) (?:it|the one|right|what i (?:asked(?: for)?|meant|mean|said|wanted))|that(?:'?s| is) wrong|i didn'?t (?:ask|want|mean|say) (?:for )?that|not what i (?:asked(?: for)?|meant|said|wanted)|don'?t do that)$/;
export const isWrong = (said: string) => WRONG.test(said);

// "I meant the school", "no, Priya", "not the receipt, the meeting one"
export function meantInstead(said: string): string | null {
  const m = said.match(/^(?:(?:no+|nope|sorry|wait|oh) )*(?:i (?:meant|mean|said|was asking about|was talking about|asked (?:for|about))|not .{1,40}? (?:but|i meant|i said)|it'?s) (?:to say )?(.+)$/)
    ?? said.match(/^(?:no+|nope) (?:not .{1,30}? )?((?:the |from )?\S.*)$/)
    ?? said.match(/^not (?:the |that )?.{1,30}? (the .+(?: one)?)$/);
  const rest = m?.[1].replace(/^(?:the )?(?:one )?from /, '').trim();
  return rest && !/^(?:thanks?|thank you|problem|worries|idea|way|not now|i'?m|it'?s (?:fine|ok|okay)|don'?t|need|that'?s|i didn'?t|i did not|i never|i was (?:just )?(?:talking|speaking) to|you (?:got|heard|misheard))\b/.test(rest) ? rest : null;
}

// ─── Words swapped inside a message ──────────────────────────────────────────

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

// "50" and "fifty" are the same thing said and written.
export function spellings(word: string): string[] {
  const w = word.toLowerCase();
  if (/^\d{1,2}$/.test(w)) {
    const n = Number(w);
    return [w, n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`];
  }
  const one = ONES.indexOf(w);
  if (one >= 0) return [w, String(one)];
  const ten = TENS.indexOf(w);
  if (ten > 1) return [w, String(ten * 10)];
  // "Twenty five", "twenty-five" and 25.
  const [, tens = '', unit = ''] = w.match(/^([a-z]+)[ -]([a-z]+)$/) ?? [];
  const t = TENS.indexOf(tens);
  const u = ONES.indexOf(unit);
  return t > 1 && u > 0 && u < 10 ? [w, `${tens}-${unit}`, `${tens} ${unit}`, String(t * 10 + u)] : [w];
}

// "Don" is not the start of "Don't"; "Don's" is still Don's.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (word: string) => new RegExp(`(?<!\\w')\\b(?:${spellings(word).map(escape).join('|')})\\b(?!'(?!s\\b)\\w)`, 'gi');

export interface Swap { from: string; to: string }

// Numbers, times, days and months: words that can only mean themselves.
export function isLiteral(word: string): boolean {
  const w = word.toLowerCase();
  return /^\d{1,4}(?::\d\d)?(?: ?[ap]m)?$/.test(w) || ONES.includes(w) || (w !== '' && TENS.includes(w))
    || /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|noon|midday|midnight|january|february|march|april|may|june|july|august|september|october|november|december)$/.test(w);
}

// Two requests in one breath, or a description of the change rather than the
// words to put in. Those need the editor, not a find-and-replace.
const SECOND_REQUEST = /\b(?:and|then|but|also)\b.*\b(?:drop|remove|delete|cut|take|add|change|make|say|mention|tell|ask|move|put|swap|replace|leave|include|fix|sign)\b/;
const DESCRIBES = /^(?:a|an|something|somewhere|be|more|less|sound|say|include|mention)\b/;
// "tell her it's not urgent", "i'm not coming": a sentence with a "not" in it.
const NOT_A_CORRECTION = /^(?:say|tell|ask|add|mention|please)\b|\b(?:i|i'm|i'll|i've|i'd|it's|that's|we|we're|you|you're|he|he's|she|she's|they|they're|is|am|are|was|were|do|does|did|will|would|can|could|should|may|might|must|have|has|had|be|or)$/;

// "Change Friday to Monday please": the manners aren't part of the email. Only
// taken off a day, a time or a number; after other words it may be meant
// ("many thanks"), so null and someone who understands sentences decides.
const POLITE_TAIL = /(?: (?:please|for me|thanks|thank you))+$/;
function unmannered(words: string): string | null {
  const bare = words.replace(POLITE_TAIL, '');
  return bare === words || isLiteral(bare) ? bare : null;
}

const BEFORE_SWAP = /^(?:(?:no+|nope|oh|yes|yeah|ok|okay|wait|sorry|but|actually|hang on|please|can you|could you|just) )+/;
// Why, tacked on after the word that was wrong: "not fifty, she only wants fifteen".
const REASON = / (?:because|cause|cos|coz|since|i|i'm|i've|i'll|we|we're|he|he's|she|she's|they|they're|it's|that's) .*$/;
// A correction of the correction: "Tom not Don, no wait, Tim".
const SECOND_THOUGHT = /^(.+?),? (?:no wait|wait no|no actually|actually no|no sorry|sorry no|or rather|i mean|i meant) (.+)$/;

// "I didn't say boiler, I said broiler", "not Don, I said Tom"
function toldSo(s: string): Swap | null {
  const m = s.match(/^i (?:didn'?t|did not|never) (?:say|said) (.{1,30}?),? i (?:said|meant) (.{1,30})$/)
    ?? s.match(/^not (.{1,30}?),? i (?:said|meant) (.{1,30})$/);
  // "Not that one, I meant…" picks a different thing; no word was misheard.
  return m && m[2].split(' ').length <= 4 && !/^(?:that|this|the|it)\b/.test(m[1]) ? { from: m[1], to: m[2] } : null;
}

// "I said fifteen, not fifty", "change Friday to Monday", "Monday instead of Friday"
export function swapIn(said: string): Swap | null {
  const s = said.replace(BEFORE_SWAP, '');
  const again = s.match(SECOND_THOUGHT);
  // "…, I mean it" is emphasis, not a third word.
  if (again && / (?:not|instead of|rather than) /.test(again[1]) && !/^(?:it|that|this|so|yes|no)$/.test(again[2])) {
    const first = swapIn(said.slice(0, said.length - s.length) + again[1]);
    // One plain word puts the first answer right. Anything more is for the editor.
    return first && /^\S+$/.test(again[2]) ? { from: first.from, to: again[2] } : null;
  }
  if (SECOND_REQUEST.test(s)) return null;
  const told = toldSo(s);
  if (told) return told;
  let m = s.match(/^(change|make|switch|swap|replace) (the |that )?(.{1,40}?) (?:to|into|for|with) (.{1,60})$/);
  if (m) {
    const [, verb, article, from] = m;
    const to = unmannered(m[4]);
    if (to === null) return null;
    // "change the meeting to Friday" moves the meeting; "make sure to…" isn't a swap.
    const literal = isLiteral(from);
    if (/^(?:it|that|this|subject|tone|the subject)$/.test(from) || ((article || verb === 'make') && !literal) || DESCRIBES.test(to)) return null;
    // "Change thirty two to thirty, I already paid him two": the rest is why, not
    // what to write. Telling them apart is the AI's job.
    if (/^\S+(?: \S+)? (?:because|cause|cos|coz|since|i|i'm|i've|i'll|we|we're|we've|he|he's|she|she's|they|they're|it's) /.test(to)) return null;
    return { from, to };
  }
  const cued = /^(?:no|nope)\b/.test(said) || /\b(?:instead of|rather than)\b/.test(s);
  m = s.match(/^(i (?:said|meant|mean) |it'?s |it should be |that should be |should say |say |make (?:it|that) )?(.{1,40}?),? (?:not|instead of|rather than) (.{1,40})$/);
  if (!m) return null;
  const [, cue, to, tail] = m;
  const from = unmannered(tail.replace(REASON, ''));
  if (from === null) return null;
  if (to.split(' ').length > 4 || from.split(' ').length > 4 || NOT_A_CORRECTION.test(to) || / (?:and|or) /.test(to)) return null;
  // Without "I said" or "no", only like-for-like counts: "Monday not Friday".
  return cue || cued || (isLiteral(to) && isLiteral(from)) ? { from, to } : null;
}

// The message with that one thing changed, or null if it isn't there to change.
export function applySwap(body: string, { from, to }: Swap): string | null {
  const re = anyOf(from);
  if (!re.test(body)) return null;
  const figures = spellings(to).find((w) => /^\d+$/.test(w));
  return body.replace(anyOf(from), (found, at: number) => {
    // Inside a time or a price, figures stay figures: 4:50 becomes 4:15.
    if (figures && /^\d/.test(found) && /[:$£€.]$/.test(body.slice(0, at))) return figures;
    return /^[A-Z]/.test(found) || /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/.test(to) ? to.charAt(0).toUpperCase() + to.slice(1) : to;
  });
}

export const countOf = (text: string, word: string) => text.match(anyOf(word))?.length ?? 0;

// Dictation that corrects itself ("four works, actually make that four
// fifteen"), for when the AI that normally tidies it can't be reached. Only a
// like-for-like swap is made; anything less certain is left word for word.
const AMOUNT = '(?:\\d{1,2}(?::\\d{2})?|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: (?:o\'?clock|fifteen|thirty|forty[- ]five))?|noon|midday)';
const DAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|tonight)';
export function mendDictation(text: string): string {
  for (const kind of [AMOUNT, DAY]) {
    const m = text.match(new RegExp(`^(.*)\\b(${kind})\\b(.*?)[\\s,.]*(?:…|\\.\\.\\.)?\\s*((?:no wait|no|actually|sorry|wait)?,?\\s*(?:actually )?(?:make (?:that|it)|i mean|i meant))\\s+(${kind})\\b[.\\s]*(.*)$`, 'i'));
    // "If Friday doesn't work, make it Monday" is a plan, not a slip. A slip
    // says so, has no condition, and doesn't carry on as its own sentence.
    if (!m || !/^[,\s]*(?:no\b|actually|sorry|wait|i mean)/i.test(m[4])) continue;
    if (/\b(?:if|or|unless|but|otherwise)\b/i.test(`${m[1].split(/[.!?]/).pop()} ${m[3]}`) || /^(?:is|was|would|will|might)\b/i.test(m[6])) continue;
    return tidy(`${m[1]}${m[5]}${m[3]}${m[6] ? ` ${m[6]}` : ''}`);
  }
  return text;
}

// ─── Questions answered from the email itself ────────────────────────────────

// "was it three or four" → ['three', 'four']
export function eitherOr(said: string): [string, string] | null {
  const m = bare(said).match(/^(?:(?:so |and )?(?:was|is|were) (?:it|that|this|he|she|they|the \w+)(?: (?:at|on|for|saying|meeting))?|did (?:he|she|they) say|at|on) (.{1,25}?) or (.{1,25})$/);
  return m ? [m[1], m[2]] : null;
}

// "does he mention parking", "what does it say about the drawings"
export function lookFor(said: string): string | null {
  const m = bare(said).match(/^(?:(?:does|do|did) (?:he|she|they|it|that|this)(?: email)? (?:mention|say|talk about|bring up)|is there|was there|any mention of|what (?:does|did|do) (?:he|she|they|it) say about|where does it (?:mention|say))(?: (?:anything|something|a thing))?(?: (?:about|on))? (?:the |any |a )?(.{2,40})$/);
  return m && !/^(?:it|that|this|anything|deadline|date|time)$/.test(m[1]) ? m[1] : null;
}
export const mentions = (sentence: string, word: string) => anyOf(word).test(sentence);

// Things said about the last thing Tyto said, or to pass the time.
export const JUST_ACKNOWLEDGING = /^(?:(?:ok|okay|right|lovely|great|good|cool|fine|nice|no|perfect|brilliant|thanks|thank you|ta|cheers|got it|alright|all right|fair enough|i see|oh|ah|that'?s (?:fine|good|great|lovely|all right)) ?)+$/;
