// Someone telling Tyto it got something wrong, recognised on the phone, and what
// to say so that only that one thing has to be said again.
//
// A wrong repair costs more than a missed one, above all while they dictate,
// when nearly any sentence could be the message. So every shape here fits the
// whole remark, and anything unsure is null. Nothing here can send.

import { matchCommand, normalize } from './commands';
import type { Moment, Repair } from './moment';
import { calmed, countOf, isWrong, swapIn } from './speech';
import { closestWord, spelledCorrection } from './spelling';

const FILLER = /\b(?:um+|uh+|er+m?|hmm+|you know)\b/g;
const CONTRACTED: [RegExp, string][] = [
  [/\bthats\b/g, "that's"], [/\bdidnt\b/g, "didn't"], [/\bdont\b/g, "don't"], [/\bwasnt\b/g, "wasn't"],
  [/\bim\b/g, "i'm"], [/\byouve\b/g, "you've"],
];
// "No", "sorry", "wait": they have turned from what they were doing to Tyto.
const LEAD = /^(?:(?:no+|nope|sorry|wait|oh|ah|hey|tyto|hang on|hold on|excuse me) )+/;
const TAIL = /(?: (?:tyto|please|thanks|mate|you idiot|you muppet))+$/;

function tidied(said: string): string {
  const plain = CONTRACTED.reduce((s, [from, to]) => s.replace(from, to), normalize(said).replace(FILLER, ' '));
  return calmed(plain.replace(/\s+/g, ' ')).replace(TAIL, '');
}

// ─── Who it was for ──────────────────────────────────────────────────────────

const SOMEONE = '(?:my (?:wife|husband|daughter|son|mum|mom|dad|mother|father|partner|kid|kids|children|dog|cat|friend|neighbour|neighbor|sister|brother|carer|flatmate|roommate|girlfriend|boyfriend|grandson|granddaughter|nan|gran)|the (?:dog|cat|kids|children|postman)|someone(?: else)?|somebody(?: else)?)';
const TALKING = "(?:i was|i'm|i am) (?:just )?(?:talking|speaking|shouting) to";
// Can only be said to Tyto, whatever else is going on.
const NOT_YOU = [
  new RegExp(`^not you(?: ${TALKING} (?:${SOMEONE}|him|her|them))?$`),
  /^that was (?:just )?(?:the (?:radio|telly|tv|television)|my [a-z]+ talking)$/,
];
// Could be a sentence in a message, so while dictating these need a "sorry".
const PROBABLY_NOT_YOU = [
  new RegExp(`^${TALKING} ${SOMEONE}$`),
  new RegExp(`^that was (?:just )?${SOMEONE}$`),
  /^that (?:wasn't|was not) (?:meant )?(?:for|to) you$/,
  /^i wasn't (?:talking|speaking) to you$/,
];
const OUT = '(?:take|cut) (?:that|it)(?: last)?(?: bit| part| line| sentence)? out';
const MEANT_FOR_TYTO = [
  /^(?:don't|do not) (?:write|type) that(?: down| in)?$/,
  /^(?:don't|do not) put that (?:in|down)(?: the (?:message|e-?mail|reply|draft))?$/,
  new RegExp(`^(?:${OUT} )?(?:that(?: bit| part)? was (?:meant )?(?:for|to) you|i was (?:talking|speaking) to you),? (?:not (?:writing|dictating|typing)(?: that| it)?|${OUT}|don't (?:write|type) (?:that|it))$`),
  new RegExp(`^${OUT},? (?:that|it) was (?:meant )?(?:for|to) you$`),
  /^that (?:bit|part) was (?:meant )?(?:for|to) you$/,
  /^that (?:wasn't|was not) (?:part of|for|meant for) the (?:message|e-?mail|reply|draft)$/,
];
const PROBABLY_FOR_TYTO = [/^i was (?:just )?(?:talking|speaking) to you$/, /^that was (?:meant )?(?:for|to) you$/, /^i was asking you$/];

// ─── Protests ────────────────────────────────────────────────────────────────

const HEARD_WRONG = /^that(?:'s| is) not what i said$/;
const PROBABLY_HEARD_WRONG = /^(?:you(?:'ve| have)? (?:got|heard) (?:that|it|me) (?:all )?wrong|you(?:'ve| have)? misheard(?: me| that)?|that(?:'s| is)(?: all)? wrong|that(?:'s| is) not right|wrong)$/;
const ACT = '(?:archive|open|delete|trash|bin|read|send|mark|star|unstar|move|change|reply|close|skip|write)';
const IT = '(?: (?:that|it|this|them)(?: one| e-?mail| message)?)?';
const DID_WRONG = [
  new RegExp(`^i (?:didn't|did not|never) (?:ask(?:ed)?|tell|told|want(?:ed)?|mean|meant)(?: you)? to ${ACT}${IT}$`),
  new RegExp(`^why (?:did|have) you ${ACT}(?:ed|d)?${IT}$`),
  /^(?:put (?:that|it|them) back|i didn't (?:want|ask for) that)$/,
];
const NOES = /^(?:(?:no+|nope) ){2,}(?:no+|nope)$/;

// ─── What they meant ─────────────────────────────────────────────────────────

const INSTEAD = [
  /^i (?:meant|mean|was (?:asking|talking) about|asked (?:for|about)) (.+)$/,
  /^not (?:that|this)(?: one| e-?mail| person)? ((?:the|my) .+)$/,
  /^not (?:the |that )?.{1,30}? (?:i meant |i said )?(the .+ one)$/,
];
// Only after a "no": "no, the school one".
const AFTER_NO = /^((?:the|my|from) (?:\S+(?: \S+)?|.+ one))$/;
const NOT_A_THING = /\b(?:send|sent|yes)\b|^(?:to|that|it|i|you|what|so)\b/;

function insteadOf(said: string, rest: string): string | null {
  const no = /^(?:no|nope)\b/.test(said);
  const after = no ? rest.match(AFTER_NO)?.[1] : undefined;
  const repeated = no ? rest.match(/^i said (\S+(?: \S+){0,3})$/)?.[1] : undefined;
  const words = INSTEAD.map((re) => rest.match(re)?.[1]).find(Boolean) ?? after
    ?? (repeated && !matchCommand(repeated) ? repeated : undefined);
  return words && words.split(' ').length <= 6 && !NOT_A_THING.test(words) ? words : null;
}

export function repairAsked(said: string, m: Moment): Repair | null {
  const s = tidied(said);
  const rest = s.replace(LEAD, '');
  const lead = rest !== s;
  const writing = m.doing === 'dictating';
  const written = m.draft?.words ?? '';
  const sure = !writing || lead;
  const has = (shapes: RegExp[]) => shapes.some((re) => re.test(rest) || re.test(s));

  // Answering a question, "no no no" is simply no.
  if (NOES.test(s)) return m.doing === 'confirming' || (writing && !written) ? null : { kind: 'heard_wrong' };
  if (!rest) return null;
  if (has(NOT_YOU) || (sure && has(PROBABLY_NOT_YOU))) return { kind: 'not_for_you' };
  if (has(MEANT_FOR_TYTO) || (sure && has(PROBABLY_FOR_TYTO))) return { kind: 'for_you' };

  // Nothing written yet: there is nothing to have got wrong.
  if (!writing || written) {
    if (HEARD_WRONG.test(rest) || (sure && PROBABLY_HEARD_WRONG.test(rest))) return { kind: 'heard_wrong' };
    if (sure && (has(DID_WRONG) || isWrong(s))) return { kind: 'did_wrong' };
  }

  // An edit ("change Friday to Monday") is the editor's, not a mishearing.
  const edit = /^(?:change|make|switch|swap) /.test(rest) && !/\b(?:not|instead|rather)\b/.test(rest);
  const swap = edit ? null : swapIn(s);
  if (swap) {
    const meant = lead && /\bi (?:said|meant|mean)\b/.test(rest);
    const denied = /^i (?:didn't|did not|never) (?:say|said)\b/.test(rest);
    return !writing || ((meant || denied) && countOf(written, swap.from) > 0) ? { kind: 'swap', ...swap } : null;
  }

  const spelled = sure ? spelledCorrection(rest) : null;
  if (spelled) {
    const from = spelled.target?.toLowerCase() ?? closestWord(written, spelled.word)?.toLowerCase();
    if (from) return { kind: 'swap', from, to: spelled.word };
    return writing ? null : { kind: 'instead', words: spelled.word };
  }

  const words = writing ? null : insteadOf(s, rest);
  return words ? { kind: 'instead', words } : null;
}

// ─── What Tyto says back ─────────────────────────────────────────────────────

const lastSentence = (text: string) => text.trim().split(/(?<=[.!?])\s+|\n+/).pop() ?? '';

// What it heard, asking only for the wrong bit.
export function heardAs(m: Moment): string {
  const changed = m.last?.kind === 'draft_changed' ? m.last.what : '';
  const heard = (changed || lastSentence(m.draft?.words ?? '') || m.lastAsked).trim().replace(/[.!?,;:\s]+$/, '');
  return heard ? `I heard: ${heard}. Which bit is wrong?` : 'What did I get wrong?';
}

// The draft without the remark they say wasn't for it, or null unless it is
// found whole: at the very end, or as sentences of its own.
export function takeOut(draft: string, last: string): string | null {
  const want = normalize(last).split(' ').filter(Boolean);
  const found = [...draft.matchAll(/[\p{L}\p{N}'’]+/gu)].map((w) => ({ word: normalize(w[0]), from: w.index!, to: w.index! + w[0].length }));
  if (!want.length) return null;
  for (let i = found.length - want.length; i >= 0; i--) {
    if (!want.every((w, j) => found[i + j].word === w)) continue;
    const { from } = found[i];
    const { to } = found[i + want.length - 1];
    const atEnd = i + want.length === found.length;
    const startsSentence = i === 0 || /[.!?\n]/.test(draft.slice(found[i - 1].to, from));
    const endsSentence = /^\s*[.!?\n]/.test(draft.slice(to));
    if (!atEnd && !(startsSentence && endsSentence)) continue;
    const head = draft.slice(0, from).replace(/[\s,;:]+$/, '');
    const tail = draft.slice(to).replace(/^[\s,;:.!?]+/, '');
    return [head, tail].filter(Boolean).join(' ');
  }
  return null;
}

function leaveSafely(m: Moment): string {
  const stop = "Let's leave it there.";
  if (m.draft?.mayHaveGone || m.send?.kind === 'send_unsure') return `${stop} It may have sent, so say "check sent" before anything else.`;
  if (m.draft) return `${stop} Your draft${m.draft.to ? ` to ${m.draft.to}` : ''} is kept, and it hasn't been sent.`;
  if (m.parked) return `${stop} Your draft to ${m.parked} is still saved.`;
  return `${stop} Nothing happens unless you ask.`;
}

function ways(m: Moment): string[] {
  const { options } = m;
  if (options.length === 1) return [`Did you mean ${options[0]}?`, 'Just the first letters of the name will do.', `Only yes or no: ${options[0]}?`];
  if (options.length) {
    const names = options.slice(0, 3);
    return [
      `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}?`,
      'Just the first letters of the name will do.',
      options.length === 2 ? `Say one for ${options[0]}, or two for ${options[1]}.` : 'Or just the number, counting as I named them.',
    ];
  }
  if (m.doing === 'recipient') return ['Just their first name.', 'Only the first letters of the name.', 'Spell the first name, letter by letter.'];
  if (m.draft?.words) return ['Say only the wrong word, on its own.', 'Spell that one word, letter by letter.', 'Or drop it: say "take out" and the word.'];
  return ['Just the one word that matters.', 'Only the name will do, or its first letters.', 'Spell it, letter by letter.'];
}

// `tries` counts the failures so far; call from the second. A different, smaller
// ask each time, and after three, stop asking and say what is safe.
export function easierWay(tries: number, m: Moment): string {
  return ways(m)[Math.max(0, tries - 2)] ?? leaveSafely(m);
}

// Words a recognizer writes for a figure.
const LIKE_FIGURES: Record<string, string> = { fore: 'four', ate: 'eight', tree: 'three', sex: 'six', sicks: 'six', tend: 'ten', fife: 'five', nein: 'nine' };
const A_FIGURE = /^(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|\d{1,4}(?::\d\d)?)$/;

// "No, four": the word in the draft that should have been it. Null when it could
// be more than one, or none; '' when the draft already says so.
export function figureMeant(draft: string, figure: string): string | null {
  const words = draft.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter(Boolean);
  const slips = words.filter((w) => LIKE_FIGURES[w] === figure);
  if (slips.length === 1) return slips[0];
  const figures = words.filter((w) => A_FIGURE.test(w));
  if (figures.length === 1) return figures[0] === figure ? '' : figures[0];
  return figures.includes(figure) && !figures.some((w) => w !== figure) ? '' : null;
}
