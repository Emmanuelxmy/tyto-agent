// How the person is getting on, from what they said and how it went.
//
// Strain is about failing and being annoyed at Tyto, never about how someone
// talks: brevity, speed, dialect and swearing inside a message are all calm.
// Pure: the same remarks give the same answer.

import type { Remark, Temper } from './moment';

// Older than this, it is another sitting.
const RECENT_MS = 3 * 60_000;
// This many remarks in a row going right, and the trouble is over.
const SETTLED_AFTER = 2;

const tidy = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[.,!?;:"“”]+/g, ' ').replace(/\s+/g, ' ').trim();

// Words for somebody else: whatever is in them is not aimed at Tyto.
const FOR_SOMEONE_ELSE = /^(?:(?:ok|okay|um+|uh+|no|yes) )*(?:reply|respond|write|tell|say|add|email|message|send|text|let \S+ know|change (?:it|that)|make (?:it|that))\b/;

const PRAISE = '(?:well done|nice one|good job|great job)';
const WRY = '(?:brilliant|great|fantastic|wonderful|marvellous|lovely|perfect|amazing)';
const INSULT = '(?:useless|stupid|rubbish|hopeless|ridiculous|pathetic|a joke|crap|shit|garbage|terrible|not working|broken)';
const SWEAR = '(?:fuck\\w*|shit|bollocks|bloody hell|damn it|dammit|ffs|jesus christ|for (?:god|christ|fuck)(?:\'s)? ?sake)';

const AT_TYTO = [
  new RegExp(`^(?:(?:oh|ah) )+(?:${WRY} )*${PRAISE}\\b`),
  new RegExp(`^(?:(?:oh|ah) )?${WRY} ${PRAISE}\\b`),
  new RegExp(`\\b(?:you(?:'re| are)|this(?: thing| app| phone)?(?: is)?|tyto(?: is)?) (?:(?:so|completely|totally|absolutely|bloody|fucking) )*${INSULT}\\b`),
  new RegExp(`^(?:(?:oh|ah|no|just) )*${SWEAR}(?: (?:off|you|this|tyto|hell|sake))*$`),
  /\bfor (?:god|christ|fuck|heaven)(?:'?s)? ?sake\b/,
  /\b(?:you(?:'re| are) not listening|you(?:'re| are) not getting (?:it|this|me)|how many times|i(?:'ve| have)? (?:already|just) (?:told you|said)|shut up)\b/,
  /^(?:no ){2,}no\b/,
];

function annoyedAtTyto(remark: Remark, before: Remark | undefined): boolean {
  const said = tidy(remark.said);
  if (FOR_SOMEONE_ELSE.test(said)) return false;
  // "Well done" means it only when the last thing went wrong.
  if (before && !before.understood && new RegExp(`^${PRAISE}$`).test(said)) return true;
  return AT_TYTO.some((pattern) => pattern.test(said));
}

// "No, just open it", straight after Tyto failed to.
const BLUNT_AFTER_MISS = /^(?:no |just |i said )/;
// Moving about, which people repeat on purpose.
const MEANT_TWICE = /\b(?:next|again|back|more|repeat|previous|yes|no|continue|carry on|undo|faster|slower)\b/;

function saidAgain(remark: Remark, before: Remark): boolean {
  const said = tidy(remark.said);
  if (said !== tidy(before.said) || MEANT_TWICE.test(said)) return false;
  return !before.understood || said.split(' ').length >= 4;
}

// Something went wrong for them on this remark. One miss alone is not strain;
// a miss followed by another, a repeat or a blunt correction is.
function rough(list: Remark[], i: number): boolean {
  const remark = list[i];
  const before = list[i - 1];
  if (annoyedAtTyto(remark, before)) return true;
  if (!before) return false;
  if (saidAgain(remark, before)) return true;
  if (before.understood) return false;
  return !remark.understood || BLUNT_AFTER_MISS.test(tidy(remark.said));
}

const THINKING = /\b(?:um+|uh+|erm+|er|hmm+)\b|\b(?:let me (?:think|see)|where was i|what was i|hang on|give me a (?:second|sec|minute|moment)|just a (?:second|sec|minute|moment)|bear with me|i can't remember|i forget|i forgot)\b/;
const HALF_SAID = /(?:\b(?:and|but|or|so|because|the|a|my|and to|want to|going to)|…|\.\.\.)\s*$/i;

const thinking = (r: Remark) => THINKING.test(tidy(r.said)) || HALF_SAID.test(r.said.trim());

// `recent` is oldest first, ending with the remark being answered.
export function temperOf(recent: Remark[], now: number): Temper {
  const list = recent.filter((r) => now - r.at <= RECENT_MS);
  let troubled = false;
  let fine = 0;
  let annoyed = false; // already, in this spell
  let owed = false;
  list.forEach((remark, i) => {
    const cross = annoyedAtTyto(remark, list[i - 1]);
    owed = cross && !annoyed;
    annoyed = annoyed || cross;
    if (rough(list, i)) {
      troubled = true;
      fine = 0;
      return;
    }
    fine = remark.understood ? fine + 1 : 0;
    if (fine >= SETTLED_AFTER) {
      troubled = false;
      annoyed = false;
    }
  });
  if (troubled) return { mood: 'strained', owed };
  const last = list[list.length - 1];
  return { mood: last && thinking(last) ? 'hesitant' : 'calm', owed: false };
}

// Lines about what has or hasn't gone, or what a word would do, stay whole. So
// does anything that might be a draft being read back.
const LEAVE_WHOLE = /\b(?:send|sent|draft|delete[d]?|trash|erase[d]?|archive[d]?|sign(?:ed)? out|undo|cancel)\b/i;
// Only Tyto's own stock phrases, as whole sentences: an email read aloud keeps
// every word.
const OPENERS = new Set(['Sure.', 'Of course.', 'No problem.']);
const TAILS = new Set([
  'Want to hear what I can do?',
  'Want to hear either of those?',
  'Want to hear the others?',
  'Want to answer it?',
  'Want me to read it again?',
  'Shall I read it again?',
  "No rush, I'm listening whenever you're ready.",
  "Take your time, I'm still here.",
]);

// A line for someone who is struggling: the same facts, less to sit through.
export function eased(turn: string, t: Temper): string {
  if (t.mood !== 'strained' || LEAVE_WHOLE.test(turn)) return turn;
  const sentences = turn.split(/(?<=[.!?])\s+/);
  let from = 0;
  let to = sentences.length;
  while (to - from > 1 && OPENERS.has(sentences[from])) from += 1;
  while (to - from > 1 && TAILS.has(sentences[to - 1])) to -= 1;
  return from === 0 && to === sentences.length ? turn : sentences.slice(from, to).join(' ');
}
