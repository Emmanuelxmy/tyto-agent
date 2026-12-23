import { normalize } from './commands';
import { calmed } from './speech';

// What counts as telling Tyto to send. Decided on the phone, never by the AI.
//
// Every word has to be accounted for: approval, courtesy, and one whole "send"
// about this email. A single word it doesn't know ("tomorrow", "instead",
// "don't", another name) and it is not a send. So new ways of agreeing are
// added as words here; nothing is ever inferred.

// Only whole explicit local commands may authorize sending.
const SEND = new Set(['send', 'send it', 'send now', 'send that', 'send this', 'send the email', 'send the reply', 'send my reply', 'send it off', 'send that one', 'send this one', 'send that email', 'send this email', 'send the thing', 'send the message', 'send that message', 'send that reply', 'send this reply']);

const GOOD = "(?:good|fine|great|perfect|lovely|grand|better|right|okay|ok|brilliant|beautiful|ideal|spot on|nice|excellent|correct|cute|deadly|sound|it|the one)";
// "Perfect, send it", "yes send it", "okay just send it already": approval and
// courtesy around a plain send. Only these are taken off, never "no", "wait",
// "actually" or "don't", and what remains must be a whole send by itself, so
// "send it tomorrow" or "send it to Alex instead" still never sends.
// What people call whoever they're talking to. Not "butt": that's "but…".
const FRIENDLY = ['tyto', 'mate', 'love', 'pal', 'dear', 'honey', 'pet', 'hen', 'hun', 'duck', 'darling', 'bud', 'buddy', 'chuck', 'cariad', 'bach', 'bruv', 'bro', 'fam', 'lad', 'lass', 'boss', 'chief', 'petal', 'flower', 'sweetheart', 'sweetie', 'doll', 'cobber', 'yaar', "ma'am", 'sir', 'man'];
const LEADS = [
  'yes', 'yeah', 'k', 'all righty', 'alrighty', "that(?:'?s| is) (?:just|exactly) (?:how|what) i wanted(?: it)?", 'yep', 'yup', 'aye', 'si', 'oui', 'ok', 'okay', 'alright', 'all right', 'all good', 'sure', 'great', 'good', 'perfect', 'fine', 'cool', 'lovely', 'nice', 'grand',
  'wonderful', 'excellent', 'brilliant', 'right', 'correct', 'now', 'oh', 'well', 'beauty', 'beaut', 'beautiful', 'champion', 'ace', 'smashing', 'super', 'fab', 'fabulous', 'magic',
  'marvellous', 'marvelous', 'gorgeous', 'amazing', 'awesome', 'fantastic', 'splendid', 'very good', 'very nice', 'much better', 'very well', 'clean', 'tidy', 'parfait', 'lekker', 'bueno', 'bet', 'aight', 'righto', 'sweet', 'sorted', 'ideal', 'spot on', 'nice one',
  `(?:that|it)(?:(?:'?s| is) (?:all |just |very |really |finally )?${GOOD}| (?:right|good|fine|perfect)|(?:'?s| is) straight)(?: now)?`, `(?:that |it |this )?(?:looks|sounds|reads) (?:all |just |very |really )?(?:good|great|fine|perfect|lovely|right|okay|ok|grand)`,
  "that'?ll do", "that'?s (?:(?:her|him|them|it|me|us|everything|all) done|everything|all|done|us|me)", "i(?:'?m| am) (?:happy|good|done)(?: with (?:it|that|this))?", 'i like (?:it|that)',
  'just', 'please do', 'please', 'do', 'finally', 'obviously', 'then', 'go ahead and', 'go ahead', 'go head and', 'go head', 'deadly', 'sound', 'go on and', 'go on', 'gan on then', 'gan on', 'go and', 'go', 'flick it off', 'on ye go', 'on you go', 'you can go ahead and', 'you can', 'you may', 'so', 'thanks', 'thank you',
  'off it goes', 'off you go', 'this one', 'that one', 'you', 'you go on and', 'you go ahead and', 'now you can', 'try again', 'yalla', 'canny', 'po', 'ya', "b'?y", ...FRIENDLY,
];
const TAILS = ['please', 'now', 'then', 'already', 'thanks', 'thank you', 'cheers', 'for me', 'off', 'right now', 'right away', 'straight away', 'when you(?:\'re| are) ready', 'go on', 'yes', 'yeah', 'once more', 'innit', 'awa', 'lah', 'po', 'gwaan', 'too', 'as well', ...FRIENDLY];
const anyOf = (words: string[]) => [...words].sort((a, b) => b.length - a.length).join('|');
const LEAD = new RegExp(`^(?:(?:${anyOf(LEADS)}) )+`);
const TAIL = new RegExp(`(?: (?:${anyOf(TAILS)}))+$`);
// "Send love" and "send cheers" are things to write, not Tyto being thanked.
const GREETING = new RegExp(`\\bsend (?:cheers|${FRIENDLY.join('|')})\\b`);
// Swearing at a send doesn't make it any less of one.
const core = (said: string) => (GREETING.test(said) ? said : calmed(said).replace(LEAD, '').replace(TAIL, '').trim());

// "Oh that's nice, that", "yep that is great": they like it. Every word has to
// be approval or courtesy, and it never sends: they are told the word to say.
const LIKED = /\b(?:good|great|fine|perfect|lovely|nice|grand|wonderful|excellent|brilliant|beautiful|smashing|super|fab|fabulous|marvell?ous|gorgeous|amazing|awesome|fantastic|splendid|better|ideal|spot on|sorted|happy|like|right|correct|okay)\b/;
export function isApproval(said: string): boolean {
  if (!LIKED.test(said) || /\bsend\b/.test(said)) return false;
  const plain = `${calmed(said).replace(/\bthats\b/g, "that's")} `.replace(/ (?:that|it|this|isn't it|aye)(?: (?:is|one))? $/, ' ');
  return plain.replace(LEAD, '').trim() === '';
}

// "Send. S, E, N, D. Send.": the same word, said until it's heard.
const onceOnly = (said: string) => said.replace(/\bs e n d\b/g, 'send').replace(/^send(?: send)+$/, 'send');
export function isExplicitSend(heard: string): boolean {
  const said = onceOnly(heard);
  if (SEND.has(said)) return true;
  const rest = core(said);
  return rest !== said && SEND.has(rest);
}

// "Send the one to Ewan", with Ewan's draft just read out: a whole send that
// names the very person it goes to. Any other name, or only "him", is not one.
export function sendsTo(said: string, toName: string): boolean {
  const theirs = new Set(normalize(toName).split(' '));
  const m = core(said).match(/^send (?:(?:(?:it|that|this|(?:the|that|this|my) (?:one|email|reply|message)) )?(?:off )?to (.+)|(.+?)'s(?: (?:one|email|reply|message))?|(?:the |that )?(.+?) (?:one|email|reply|message)|(.+?) (?:that|this|it))$/);
  const name = m && (m[1] ?? m[2] ?? m[3] ?? m[4]);
  return !!name && name.split(' ').every((w) => theirs.has(w));
}

// "Send it to her", "get it sent": their own word for it, but it leaves who or
// how open. The owner's decision (December 2026): these count, only straight
// after this exact draft was read out to the end, which names who it's to.
const THING = "(?:it|that|this|(?:the|that|this|my) (?:one|email|reply|message|thing))";
const LOOSE_SEND = new RegExp(`^(?:send ${THING} (?:on|off|over|out)|send (?:${THING} )?(?:(?:on|off|over|out) )?to (?:him|her|them)|send (?:him|her|them) ${THING}|send ${THING} (?:him|her|them)|send '?er|get ${THING} sent(?: (?:on|off|over|out))?(?: to (?:him|her|them))?)$`);
// "Send it, or change it?" "No, that's fine, send it." The "no" is to the
// change. Said with nothing after it but approval and a whole send, and held to
// the same rule as the looser sends.
const NO_CHANGES = new RegExp(`^(?:(?:no|nope|nah) (?=(?:that|it)(?:'?s| is) (?:all |just )?${GOOD} |(?:that |it )?(?:looks|sounds) |no changes? |nothing )|(?:no|nothing|don't) (?:to )?changes?(?: (?:it|that|anything|a thing|needed))? )+`);
export function isLooseSend(said: string): boolean {
  const rest = core(said);
  if (LOOSE_SEND.test(rest)) return true;
  const inner = core(calmed(said).replace(LEAD, '').replace(NO_CHANGES, ''));
  return inner !== rest && (SEND.has(inner) || LOOSE_SEND.test(inner));
}

// "Send it sunshine": a send with a word on the end that Tyto doesn't know. It
// never sends, but nor is it a condition ("send it tomorrow", "send it to
// Alex"), so they're simply told the word to say.
const CONDITION = /\b(?:not?|don't|dont|never|later|after|before|when|once|if|unless|until|till|but|and|or|instead|to|at|on|in|with|without|as|from|for|back|again|next|soon|first|last|today|tonight|tomorrow|morning|afternoon|evening|night|week|weekend|month|noon|midday|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d+|hours?|minutes?|one|two|three|four|five|six|seven|eight|nine|ten|wait|stop|cancel)\b/;
export function almostSend(said: string): boolean {
  const m = core(said).match(/^send (?:it|that|this)(?: off| now)? (\S+(?: \S+)?)$/);
  return !!m && !CONDITION.test(m[1]);
}
