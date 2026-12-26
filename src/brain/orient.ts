// "Where am I?", "did that work?", "are you listening?" Someone who can't glance
// at a screen has to ask. Recognised and answered on the phone, from the Moment
// alone, so it works with no connection and can't be a guess.
import type { Happening, Moment, OrientAsk, OrientKind } from './moment';

// ─── Which question it is ────────────────────────────────────────────────────

const OPENERS = /^(?:wait|um+|uh+|er+m?|oh|ah|eh|so|ok|okay|right|well|sorry|hang on|hold on|hey|hi|please|actually|no|and|but|god|jesus|now|tyto|excuse me|hello(?= \S)|just|a minute|a sec(?:ond)?|the (?:hell|heck)|(?:can|could|will) you (?:please )?(?:tell|remind) me|(?:tell|remind) me|do you know|i was wondering|i(?:ve| have) (?:forgotten|forgot)(?= wh)|i forgot(?= wh)|i (?:dont|do not|cant|cannot) (?:know|remember|tell)(?= (?:wh(?:at (?:i was|ive|i)|ere i (?:was|got))|if (?:its|it|you|that)))) /;
const ENDERS = / (?:now|again|please|tyto|then|exactly|sorry|mate|love|pal|dear|right now|just now|at the minute|at the moment|anyway|though|here|there|or what|or not|yet|already|for god ?s? ?sake|because (?:im|i am) (?:lost|confused))$/;

const IT = '(?:it|that|this|(?:the|my|that) (?:e-?mail|reply|message|one|draft))';
const HELL = '(?: the (?:hell|heck)| on earth)?';

// sure: nobody would dictate it to somebody else.
const ASKS: { kind: OrientKind; sure: boolean; said: RegExp }[] = [
  { kind: 'saying', sure: true, said: new RegExp(`^(?:what (?:was|were) i (?:just )?(?:saying|writing|on about|talking about|going to say)|what have (?:i|we) (?:got|said|written|put|done|have)(?: so far| up to)?|what (?:do|did) (?:i|we) have(?: got)? so far|what ive (?:got|said|written|put)(?: so far)?|what did i (?:just )?(?:say|write|put)(?: so far| last)|where did (?:i|we) (?:get|leave off|get up|got)(?: up)?(?: to)?|how far (?:did i get|have i got|had i got|am i)|what(?:s| is| was) (?:my|the) last (?:bit|word|words|sentence|thing)(?: i (?:said|wrote|put))?|read (?:me )?(?:back )?what i(?:ve| have)? (?:got|said|written|wrote|put)(?: so far)?|(?:i(?:ve| have)? )?(?:lost|forgotten|forgot|cant remember|dont remember) (?:my (?:train of thought|thread)|what i (?:was|were) (?:saying|writing|going to say|on about)|what i(?:ve| have)? (?:said|got|written))(?: so far)?|what i was (?:saying|writing))$`) },
  { kind: 'saying', sure: false, said: /^what did i (?:just )?(?:say|write|put)$/ },
  { kind: 'listening', sure: true, said: /^(?:(?:are )?you (?:still )?listening(?: to me)?|(?:can|do|did) you (?:still )?hear me|is (?:this|it|that) (?:thing )?(?:still )?(?:on|listening)|is (?:the |my )?(?:mic|microphone)(?: still)? (?:on|working)|(?:do|should|can|shall|must) i (?:talk|speak|start|start talking|go)|is it my (?:turn|go)|am i (?:supposed|meant) to (?:talk|speak|be talking)|(?:testing ?)+(?:one two(?: three)?)?|tyto)$/ },
  { kind: 'listening', sure: false, said: /^(?:i (?:cant|cannot|dont) hear (?:you|anything|a thing)(?: at all)?|(?:are )?you (?:still )?(?:there|awake|with me|on|working|alive|here)|(?:is )?any(?:one|body) (?:there|home)|(?:hello ?)+|did you hear (?:that|any of that|what i said)|is (?:this|it) (?:still )?working)$/ },
  { kind: 'sent', sure: true, said: new RegExp(`^(?:have i sent ${IT}|did i (?:just )?send ${IT}|(?:please )?(?:dont )?tell me you (?:didnt|havent|did|have|just)? ?(?:send|sent) ${IT})$`) },
  { kind: 'sent', sure: false, said: new RegExp(`^(?:(?:did|have) you (?:already |just |actually |even )?(?:sent|send) ${IT}(?: off| out)?|you (?:just )?sent ${IT}(?: off)?|(?:did|has|have|was|is) ${IT} (?:just |actually |really )?(?:go|gone|went|send|sent|been sent|get sent|go off|go out|gone off|gone out|go through|gone through|been send|left|leave|on its way|away)(?: off| out| through)?(?: to (?:him|her|them|\\w+))?|(?:did|has|have) (?!you\\b|i\\b|we\\b|it\\b)\\w+ (?:get|got|received?|had) ${IT}|gone|you (?:didnt|havent|did not|have not) (?:send|sent) ${IT}(?: did you| have you)?|${IT} (?:hasnt|didnt) (?:gone|go|send|sent|been sent)(?: has it| did it)?)$`) },
  { kind: 'out', sure: true, said: new RegExp(`^(?:how (?:do|can|would) (?:i|you) (?:get out|get (?:back|away|rid)|leave|stop|exit|quit|go back|cancel|close|escape)(?: (?:of|from|to))?(?: (?:here|this|it|that|the start|the beginning|my inbox|the inbox|my emails?|${IT}))?|(?:is there a|whats the|what is the) way (?:out|back)(?: of (?:here|this))?|can i (?:get out|leave|stop)(?: (?:of )?(?:here|this|it))?|(?:im|i am) (?:trapped|stuck in (?:here|this)))$`) },
  { kind: 'happened', sure: true, said: /^(?:what was that (?:noise|sound|beep|bleep|ding|buzz|tone|chime)|why (?:did|have) you (?:stop|stopped|stop talking|stopped talking|go quiet|gone quiet)|why did (?:it|that) (?:stop|beep|buzz|go quiet)|you(?:ve)? (?:went|gone|go) quiet|(?:did|have) i (?:just )?(?:break|broken|broke) (?:it|you|this|something))$/ },
  { kind: 'happened', sure: false, said: new RegExp(`^(?:what${HELL} (?:just )?(?:happened|happend)(?: there| with that| to (?:it|that|my (?:e-?mail|draft|reply)))?|what(?:s| has| have)?(?: just)? happened|what went wrong|what did (?:i|you) (?:just )?do|what have (?:i|you) (?:just )?done|did (?:something|anything)(?: just)? (?:happen|change|go wrong)|(?:did|have) i (?:just )?(?:lose|lost|delete|deleted|mess up|messed up) (?:it|that|something|everything|my (?:e-?mail|draft|reply))|where(?:s| did| has)? (?:it|that|everything|my (?:e-?mail|draft|reply|message)) (?:go|gone|went))$`) },
  { kind: 'where', sure: true, said: new RegExp(`^(?:(?:where|wear) am i (?:in|on|with) (?:this|the|my|these) ?(?:e-?mails?|message|reply|app|list|inbox|draft)?|(?:where|wear) (?:was|were) (?:i|we)|(?:i(?:ve| have)? )?lost (?:my place|track|track of (?:this|where i am))|what was i (?:just )?(?:doing|up to|in the middle of)|which (?:e-?mail|message|one) (?:is this|am i on|is open|are we on|am i in)|what (?:e-?mail|message) (?:is this|am i on|is open|are we on)|what (?:am i|are we) (?:on|in|looking at))$`) },
  { kind: 'where', sure: false, said: new RegExp(`^(?:(?:where|wear|were)${HELL} am i(?: at| up to)?|where are we(?: at| up to)?|what${HELL}(?:s| is)${HELL} (?:going on|happening)|what am i doing|what are we doing|status|status (?:check|report|update)|position|state|state dump|sitrep|state of play|(?:im|i am) (?:a bit |so |totally |completely |really |all |very )?(?:lost|confused|muddled|disoriented|mixed up)(?: here)?|i (?:dont|do not|have no idea) ?(?:know|understand|have a clue)? (?:where i am|whats (?:going on|happening)|what is (?:going on|happening))|ive no idea (?:where i am|whats (?:going on|happening))|(?:im|i am) not sure (?:where i am|whats (?:going on|happening))|where (?:do|does) (?:things|we|it) stand|whats the (?:situation|state of play))$`) },
  { kind: 'worked', sure: false, said: new RegExp(`^(?:ack|ack or no ack|ack or nack|did ${IT} (?:just )?(?:work|take|register|stick|save|change|do it|do anything|happen)|(?:has|have) ${IT} (?:worked|registered|saved|changed|taken)|is ${IT} (?:done|sorted|changed|fixed|saved|in|on|okay|ok)|did you (?:manage to )?(?:get|do|change|fix|save|catch|add|put|manage|understand) (?:${IT}|all (?:of )?that|any of that|all that|what i said)(?: in)?|(?:have|has) you (?:done|changed|fixed|saved|got|added) ${IT}|have you got (?:that|all that|it))$`) },
  { kind: 'next', sure: false, said: /^(?:(?:what|which) (?:am i|are we) (?:saying|answering|agreeing) (?:(?:yes|no) )?to|yes to what|no to what|to do what|what (?:am i|are we) (?:supposed|meant) to (?:do|say|be doing|be saying)(?: next)?|what (?:do|should|shall|must) i (?:do|press)(?: next)?|what (?:do|must) i say(?: next)?|what now|now what|and now|(?:and )?then what|what happens (?:now|next)|what do you (?:want|need)(?: from me| me to (?:do|say))?|(?:what do you want )?what are you waiting for|what are you asking(?: me)?|what was the question|whats the question|what did you ask(?: me)?|(?:i )?(?:dont|do not) (?:know|understand) what (?:to|i(?:m| am) (?:supposed|meant) to) (?:do|say)(?: next)?|(?:im|i am) stuck|whats next for me)$/ },
];

// What a second request in the same breath starts with. "Are you there read me
// the last bit" has one; "are you there on Thursday" doesn't.
const REQUEST = /^(?:and |then |can you |could you |please |just |now |i said |well )*(?:read|tell|open|check|reply|answer|carry|keep|go|start|play|archive|delete|bin|next|repeat|send|give|find|show|stop|undo|change|make|say that|whats? (?:new|in|did|does|has)|who)\b/;

// They say they're lost, so what to do comes with where they are.
const LOST = /\b(?:lost|confused|muddled|disoriented|mixed up|no idea|dont know|dont understand|not sure)\b/;

const plainly = (said: string) => said.replace(/'/g, '').replace(/\b(?:cos|cuz)\b/g, 'because').trim();

function trimmed(said: string): string[] {
  const ways = [said];
  let s = said;
  for (let i = 0; i < 8; i++) {
    const front = s.replace(OPENERS, '');
    const next = front !== s ? front : s.replace(ENDERS, '');
    if (next === s || !next) break;
    ways.push(s = next);
  }
  // "What happened then" loses its end before its start is looked at, and the
  // other way round, so both are tried on their own too.
  const ends = said.replace(ENDERS, '');
  return ends !== said ? [...ways, ends, ends.replace(OPENERS, '')] : ways;
}

function plainAsk(said: string): { kind: OrientKind; sure: boolean } | null {
  for (const way of trimmed(said)) {
    const hit = ASKS.find((a) => a.said.test(way));
    if (hit) return { kind: hit.kind, sure: hit.sure || /\btyto\b/.test(said) };
  }
  return null;
}

// Which orientation question this is, if it is one and nothing else is.
export function orientAsked(heard: string, doing: Moment['doing']): OrientAsk | null {
  const said = plainly(heard);
  const words = said.split(' ');
  if (!said || words.length > 24) return null;
  // "Hello" is how a message starts.
  if (doing === 'dictating' && /^(?:(?:hello|hi|hey|hiya|there|sorry|oh) ?)+$/.test(said)) return null;
  const certain = (ask: { kind: OrientKind; sure: boolean }) => doing !== 'dictating' || ask.sure;
  // "Where was I?" in the middle of writing means the words.
  const meant = (kind: OrientKind, way: string): OrientKind => (kind === 'where' && (doing === 'dictating' || doing === 'review' || doing === 'ready') && /\b(?:where (?:was|were) (?:i|we)|lost my place)\b/.test(way) ? 'saying' : kind);
  // "What was I doing before the phone rang?", "where was I, I lost it".
  const before = /^((?:(?:sorry|so|oh|um|wait|now|and|right) )*(?:what (?:was|were) (?:i|we) (?:doing|saying|writing)|where (?:was|were) (?:i|we)|where did (?:i|we) get to)) (?:before|when|until|i(?:ve)? lost|its gone|i forget|i forgot|i cant)\b/.exec(said)?.[1];
  if (before && doing !== 'dictating') return { kind: 'saying', sure: true, rest: '' };
  const whole = plainAsk(said);
  if (whole) return { kind: meant(whole.kind, said), sure: certain(whole), rest: '', ...(LOST.test(said) ? { lost: true } : {}) };
  // Two in a breath: "hello are you there what happened". The last one counts.
  // Or a question, and then something to do.
  for (let i = words.length - 1; i >= 1; i--) {
    const first = plainAsk(words.slice(0, i).join(' '));
    if (!first) continue;
    const rest = words.slice(i).join(' ');
    const second = plainAsk(rest);
    // "Has he got it, I'm confused": the question is the first one.
    if (second && LOST.test(rest) && !LOST.test(words.slice(0, i).join(' '))) return { kind: meant(first.kind, said), sure: certain(first), rest: '', lost: true };
    if (second) return { kind: meant(second.kind, rest), sure: certain(first) || certain(second), rest: '' };
    if (!certain(first) || !REQUEST.test(rest)) return null;
    // The rest keeps the apostrophes it was said with.
    return { kind: meant(first.kind, said), sure: true, rest: heard.split(' ').slice(i).join(' ') };
  }
  return null;
}

// ─── The answer ──────────────────────────────────────────────────────────────

const noun = (m: Moment) => (m.draft?.isReply ? 'reply' : 'email');
const yours = (m: Moment) => `your ${noun(m)}${m.draft?.to ? ` to ${m.draft.to}` : ''}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const to = (h: Happening) => (h.who ? ` to ${h.who}` : '');
const orList = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`);

function ago(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return min === 1 ? 'a minute ago' : `${min} minutes ago`;
  const h = Math.round(min / 60);
  return h === 1 ? 'about an hour ago' : `about ${h} hours ago`;
}

// The end of what they said, to pick up from.
function tail(words: string, most = 25): string {
  const all = words.trim().replace(/[.?!]+$/, '').split(/\s+/);
  return all.length > most ? `… ${all.slice(-most).join(' ')}` : all.join(' ');
}

// If their last remark wasn't followed, that is what happened, whatever was
// done before it.
const latest = (m: Moment): Happening | null => m.history.find((h) => h.kind === 'not_understood' && h.turn === m.turn - 1) ?? m.last;

const drafting = (m: Moment) => m.doing === 'dictating' || m.doing === 'review' || m.doing === 'ready' || m.doing === 'recipient';

// What is true of where they are.
function state(m: Moment): string {
  switch (m.doing) {
    case 'sending': return `I'm sending ${yours(m)} now.`;
    case 'dictating': return m.draft?.words ? `You're partway through ${yours(m)}.` : `You're writing ${m.draft?.isReply ? 'a reply ' : ''}to ${m.draft?.to || 'them'}. Nothing written yet.`;
    case 'review':
    case 'ready': return m.draft?.mayHaveGone ? `I can't tell whether ${yours(m)} went.` : `${cap(yours(m))} is written, not sent.`;
    case 'recipient': return "You're writing an email, and I don't know who it's for yet.";
    case 'choosing': return m.options.length === 1 ? `Did you mean ${m.options[0]}?` : `I asked which you meant: ${orList(m.options)}.`;
    case 'confirming': return m.question;
    case 'message': return m.message ? `You're on ${m.message.who}'s email${m.message.subject ? `, about ${m.message.subject.replace(/[.?!]+$/, '')}` : ''}.` : 'An email is open.';
    case 'list': return "You're in your emails.";
    default: return m.send?.kind === 'send_unsure' ? `Nothing's open, but I can't tell whether your email${to(m.send)} went.` : "Nothing's open.";
  }
}

// Asked only where they are: one way on at most, never a list of choices.
const nudge = (m: Moment) => (m.doing === 'message' && !m.message?.moreToHear ? 'Say "reply" to answer it.' : step(m));

// The one thing that moves them on.
function step(m: Moment): string {
  switch (m.doing) {
    case 'sending': return "Nothing for you to do. I'll say when it's gone.";
    case 'dictating': return m.draft?.words ? 'Carry on, or say "that\'s all".' : "Just say your message. I'll read it back.";
    case 'review': return m.draft?.mayHaveGone ? 'Say "check sent" and I\'ll look.' : 'Say "read it back" to hear it.';
    case 'ready': return m.draft?.mayHaveGone ? 'Say "check sent" and I\'ll look.' : 'Say send, or tell me what to change.';
    case 'recipient': return m.options.length > 1 ? `Which one: ${orList(m.options)}?` : 'Tell me who it\'s for.';
    case 'choosing': return m.options.length === 1 ? state(m) : `Which one: ${orList(m.options)}?`;
    case 'confirming': return m.question;
    case 'message': return m.message?.moreToHear ? 'Say "keep going" for the rest.' : 'Say "reply" to answer it, or "next".';
    case 'list': return "Say a name, and I'll tell you what they said.";
    default:
      if (m.send?.kind === 'send_unsure') return 'Say "check sent" and I\'ll look.';
      return m.parked ? `Say "my draft" to go back to your email to ${m.parked}.` : 'Say "check my email", or who you want to write to.';
  }
}

// Drafts and unsent things are never left out: they're what people worry about.
const unsent = (m: Moment) => (m.draft?.mayHaveGone || !drafting(m) || !m.draft?.words ? '' : ' Not sent yet.');

// An email they gave up on before saying what it should say.
export const NOTHING_WRITTEN = 'nothing written';

function told(h: Happening, m: Moment): string {
  const theirs = h.who ? `your draft to ${h.who}` : 'your draft';
  const here = m.draft || m.parked ? " It's still here." : '';
  switch (h.kind) {
    case 'sent': return `Your email${to(h)} was sent ${ago(h.at, m.now)}.`;
    case 'send_failed': return `Your email${to(h)} didn't send.${here}`;
    case 'send_unsure': return `I can't tell whether your email${to(h)} went. Say "check sent" and I'll look.`;
    case 'draft_started': return m.doing === 'dictating' && !m.draft?.words ? `You started writing${to(h)}. I'm waiting for your words.` : `I wrote up ${yours(m)}.${unsent(m)}`;
    case 'draft_changed': return `${h.what && h.what.split(' ').length <= 10 ? `You said “${h.what}”, and I changed ${theirs}.` : `I changed ${theirs}.`}${unsent(m)}`;
    case 'draft_unchanged': return `I didn't follow, so ${theirs} is just as it was.${unsent(m)}`;
    case 'draft_kept': return `I put ${theirs} aside. It's kept, not sent.`;
    case 'draft_dropped': return h.what === NOTHING_WRITTEN ? `You left the email${to(h)}. Nothing had been written.` : `${cap(theirs)} was thrown away. Say "undo" to get it back.`;
    case 'draft_back': return `${cap(theirs)} is back.${unsent(m)}`;
    case 'opened': return `${m.heardAll ? 'I told you about' : 'I was cut off partway through'} ${h.who ? `${h.who}'s` : 'an'} email.`;
    case 'listed': return 'I looked up your emails.';
    case 'found_none': return 'I looked, and found nothing.';
    case 'archived': return `I archived ${h.who || 'it'}. Say "undo" to bring it back.`;
    case 'trashed': return `I moved ${h.who || 'it'} to the trash. Say "undo" to bring it back.`;
    case 'marked': return `I marked ${h.who || 'it'}, as you asked.`;
    case 'undone': return `I put ${h.who || 'it'} back.`;
    case 'not_understood': return `I heard you, but didn't follow. Nothing changed.${unsent(m)}`;
    case 'no_connection': return `The internet dropped out. Nothing changed.${unsent(m)}`;
    case 'paused':
    case 'came_back': return `I'd paused. ${state(m)}`;
    case 'settings': return 'You changed a setting.';
    default: return `We went back to the start.${m.parked ? ` Your draft to ${m.parked} is kept.` : ''}`;
  }
}

function worked(m: Moment): string {
  const h = latest(m);
  if (!h) return m.doing === 'nothing' ? "Nothing's changed yet." : state(m);
  switch (h.kind) {
    case 'draft_changed': return `Yes, it's changed.${unsent(m)}`;
    case 'draft_started': return m.draft?.words ? state(m) : `Yes. ${state(m)}`;
    case 'sent': case 'draft_kept': case 'draft_dropped': case 'draft_back': case 'archived': case 'trashed': case 'marked': case 'undone': return `Yes. ${told(h, m)}`;
    case 'send_failed': return `No. ${told(h, m)}`;
    case 'draft_unchanged': case 'not_understood': case 'no_connection': return `No. ${told(h, m)}`;
    case 'opened': case 'listed': return `Yes. ${state(m)}`;
    default: return told(h, m);
  }
}

export const setAsideNotSent = (who: string): string => `No. Your draft to ${who} is set aside, not sent.`;

function sent(m: Moment): string {
  const { send } = m;
  // Tried, and it certainly didn't leave: not the same as never having tried.
  if (drafting(m) && !m.draft?.mayHaveGone && send?.kind === 'send_failed' && (!m.last || m.last.kind === 'send_failed')) return 'No, it didn\'t send. Your draft is safe. Say "try again".';
  if (m.doing === 'sending') return "It's going now. I'll say when it's gone.";
  if (drafting(m)) {
    if (m.draft?.mayHaveGone) return `${state(m)} Say "check sent" and I'll look.`;
    const other = send?.kind === 'sent' && send.who && send.who !== m.draft?.to ? ` The one to ${send.who} went ${ago(send.at, m.now)}.` : '';
    return `No, it hasn't been sent.${other}`;
  }
  if (send?.kind === 'sent') return `Yes. ${told(send, m)}${m.parked && m.parked !== send.who ? ` The one to ${m.parked} hasn't been sent.` : ''}`;
  if (send?.kind === 'send_failed') return `No. ${told(send, m)}`;
  if (send?.kind === 'send_unsure') return told(send, m);
  return m.parked ? setAsideNotSent(m.parked) : "I haven't sent anything since we started.";
}

function listening(m: Moment): string {
  switch (m.doing) {
    case 'sending': return `Yes. I'm still sending ${yours(m)}.`;
    case 'dictating': return m.draft?.words ? "Yes, I'm listening. I've kept your words. Carry on." : `Yes, I'm listening. Go ahead with ${yours(m)}.`;
    case 'recipient': case 'choosing': case 'confirming': return `Yes, I'm listening. ${step(m)}`;
    case 'review': case 'ready': return `Yes, I'm listening. ${state(m)}`;
    default: return m.last?.kind === 'not_understood' ? "Yes. I heard you, I just didn't follow." : "Yes, I'm listening.";
  }
}

function saying(m: Moment): string {
  if (m.draft?.words) return `So far: “${tail(m.draft.words)}”. ${m.doing === 'recipient' || !m.draft.to ? "Who's it for?" : m.doing === 'dictating' ? 'Carry on.' : m.draft.mayHaveGone ? "I can't tell whether it went." : 'Not sent yet.'}`;
  if (drafting(m)) return state(m);
  return m.lastAsked ? `You said: “${tail(m.lastAsked, 15)}”.` : `Nothing yet. ${state(m)}`;
}

function out(m: Moment): string {
  if (m.doing === 'sending') return "It's already on its way, so I can't stop it.";
  if (drafting(m)) return m.draft?.words ? `Say "leave the draft". I'll keep it.` : 'Say "leave the draft".';
  if (m.doing === 'choosing' || m.doing === 'confirming') return 'Say "never mind", and I\'ll leave it.';
  return 'Say "stop" and I\'ll go quiet. Nothing is lost.';
}

// The answer: what is true, then at most the one word that moves them on.
export function orient(kind: OrientKind, m: Moment, lost = false): string {
  switch (kind) {
    case 'happened': {
      const h = latest(m);
      return h ? told(h, m) : state(m);
    }
    // Someone new, or who has just been misunderstood, also hears what to do.
    case 'where': {
      const parked = m.parked && !drafting(m) ? ` Your draft to ${m.parked} is set aside.` : '';
      const help = lost || m.doing === 'nothing' || m.doing === 'choosing' || m.doing === 'dictating' || m.isNew || m.misses > 0;
      if (m.doing === 'choosing') return m.options.length === 1 ? state(m) : `${state(m)} Which one?`;
      return `${state(m)}${parked}${m.doing === 'confirming' || !help ? '' : ` ${nudge(m)}`}`;
    }
    case 'worked': return worked(m);
    case 'listening': return listening(m);
    case 'saying': return saying(m);
    case 'sent': return sent(m);
    case 'out': return out(m);
    case 'next': return m.doing === 'nothing' || m.doing === 'message' || m.doing === 'list' ? step(m) : `${m.doing === 'confirming' ? '' : m.doing === 'ready' || m.doing === 'review' ? `${state(m)} ` : ''}${step(m)}`;
  }
}
