// Spelling: how a name the recognizer might have got wrong is checked and fixed.
//
// Speech recognition writes a name it isn't sure of however it likes ("Tito",
// "Typo" for "Tyto"). Nobody can see the draft, so a wrong name would go out
// unnoticed. Tyto asks how a name is spelled only when the recognizer itself
// was unsure: its own alternatives disagree about a name, or it gave a name a
// low score. It asks at most once per draft, never about a name the person
// already spelled, and never when the name matches someone they know.
//
// Nothing here can send anything.

export interface SpeechGuess {
  transcript: string;
  confidence: number;
  segments?: { segment: string; confidence: number }[];
}

// A word the recognizer was unsure of: what it wrote, then what else it thought.
export interface Doubt {
  heard: string;
  options: string[];
}

// Spellings the person has given, kept between launches. Keys are lower case.
export interface SpellingMemory {
  get(heard: string): string | undefined;
  set(heard: string, spelled: string): void;
  words(): string[];
}

export function memorySpellings(initial: Record<string, string> = {}, save?: (all: Record<string, string>) => void): SpellingMemory {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k.toLowerCase(), v] as [string, string]));
  return {
    get: (heard) => map.get(heard.toLowerCase()),
    set: (heard, spelled) => {
      map.set(heard.toLowerCase(), spelled);
      map.set(spelled.toLowerCase(), spelled);
      // Bounded: only the most recent hundred.
      while (map.size > 100) map.delete(map.keys().next().value as string);
      save?.(Object.fromEntries(map));
    },
    words: () => Array.from(new Set(map.values())),
  };
}

const MAX_GAP = 0.3;
// Apple's own score for a word it is sure of.
const SURE = 0.85;
// Below this, a lone name is worth checking even with no alternatives.
const UNSURE = 0.45;

// Common words that start sentences; not names.
const COMMON = new Set(('i a an the and but or so if then hi hello hey dear thanks thank yes no ok okay sorry please '
  + 'it its it\'s is are was were be been we you he she they me my our your his her their this that these those '
  + 'what when where why how who which can could would will shall should may might must do does did have has had '
  + 'just also still not all some any one two three four five six seven eight nine ten good great fine see let '
  + 'tomorrow today tonight yesterday monday tuesday wednesday thursday friday saturday sunday morning afternoon evening '
  + 'love best cheers regards talk speak call meet sure maybe well oh there here as at in on for to of with by from about').split(' '));

const stripWord = (w: string) => w.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '');
const isCap = (w: string) => /^[A-Z]/.test(w);

// How many single-letter changes turn one word into the other.
export function distance(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

const alike = (a: string, b: string) => distance(a, b) <= Math.max(2, Math.ceil(Math.max(a.length, b.length) / 2));

function sentenceStart(words: string[], i: number): boolean {
  return i === 0 || /[.!?:]$/.test(words[i - 1]);
}

function looksLikeName(forms: string[], atStart: boolean): boolean {
  if (forms.some((f) => f.length < 2 || /\d/.test(f))) return false;
  if (atStart) return forms.every((f) => isCap(f) && !COMMON.has(f.toLowerCase()));
  return forms.some(isCap) && !forms.every((f) => COMMON.has(f.toLowerCase()));
}

// The one name in what was just said that the recognizer wasn't sure of.
export function findDoubt(alternatives: SpeechGuess[]): Doubt | null {
  const top = alternatives[0];
  if (!top?.transcript.trim()) return null;
  const words = top.transcript.trim().split(/\s+/);
  const variants = new Map<number, Set<string>>();
  for (const alt of alternatives.slice(1)) {
    if (top.confidence > 0 && alt.confidence > 0 && top.confidence - alt.confidence > MAX_GAP) continue;
    const other = alt.transcript.trim().split(/\s+/);
    if (other.length !== words.length) continue;
    const diff: number[] = [];
    for (let i = 0; i < words.length; i++) {
      if (stripWord(words[i]).toLowerCase() !== stripWord(other[i]).toLowerCase()) diff.push(i);
    }
    // One or two words different: a spelling question. More: a different sentence.
    if (!diff.length || diff.length > 2) continue;
    for (const i of diff) {
      const set = variants.get(i) ?? new Set<string>();
      set.add(stripWord(other[i]));
      variants.set(i, set);
    }
  }
  const scores = top.segments ?? [];
  const scoreOf = (word: string) => scores.find((s) => stripWord(s.segment).toLowerCase() === word.toLowerCase())?.confidence ?? 0;

  for (let i = 0; i < words.length; i++) {
    const heard = stripWord(words[i]);
    if (!heard) continue;
    const others = Array.from(variants.get(i) ?? []).filter((o) => o && o.toLowerCase() !== heard.toLowerCase() && alike(o, heard));
    const score = scoreOf(heard);
    if (score >= SURE) continue;
    const forms = [heard, ...others];
    if (!looksLikeName(forms, sentenceStart(words, i))) continue;
    if (others.length) return { heard, options: Array.from(new Set(forms)) };
    if (score > 0 && score < UNSURE) return { heard, options: [heard] };
  }
  return null;
}

// What to do about a doubt, given the names the person already knows and the
// spellings they've given before: use one silently, or ask.
export function settleDoubt(
  doubt: Doubt,
  known: string[],
  memory: SpellingMemory,
): { use: string } | { ask: Doubt } | null {
  for (const form of doubt.options) {
    const learned = memory.get(form);
    if (learned) return learned === doubt.heard ? null : { use: learned };
  }
  const names = new Set(known.flatMap((n) => n.split(/\s+/)).map((w) => stripWord(w)).filter((w) => w.length > 1));
  const lower = new Map(Array.from(names).map((n) => [n.toLowerCase(), n] as [string, string]));
  const hits = doubt.options.filter((o) => lower.has(o.toLowerCase()));
  if (hits.length === 1) {
    const use = lower.get(hits[0].toLowerCase())!;
    return use === doubt.heard ? null : { use };
  }
  if (hits.length > 1) return null; // Both are people they know; leave what was heard.
  return { ask: doubt };
}

// ─── Letters ─────────────────────────────────────────────────────────────────

const NATO: Record<string, string> = {
  alpha: 'a', alfa: 'a', bravo: 'b', charlie: 'c', delta: 'd', echo: 'e', foxtrot: 'f', golf: 'g', hotel: 'h',
  india: 'i', juliet: 'j', juliett: 'j', kilo: 'k', lima: 'l', mike: 'm', november: 'n', oscar: 'o', papa: 'p',
  quebec: 'q', romeo: 'r', sierra: 's', tango: 't', uniform: 'u', victor: 'v', whiskey: 'w', whisky: 'w',
  xray: 'x', yankee: 'y', zulu: 'z',
};
// How a recognizer may write a letter said on its own.
const SOUNDS: Record<string, string> = {
  bee: 'b', be: 'b', cee: 'c', see: 'c', sea: 'c', dee: 'd', ee: 'e', eff: 'f', ef: 'f', gee: 'g', aitch: 'h', eye: 'i',
  jay: 'j', kay: 'k', el: 'l', ell: 'l', em: 'm', en: 'n', oh: 'o', pee: 'p', pea: 'p', queue: 'q', cue: 'q', are: 'r',
  ar: 'r', ess: 's', tee: 't', tea: 't', you: 'u', vee: 'v', ex: 'x', why: 'y', wye: 'y', zed: 'z', zee: 'z',
};

// "T Y T O", "t-y-t-o", "tango yankee tango oscar", "double t" → "tyto".
// Null unless every word is a letter (two letters at least).
export function lettersFrom(text: string): string | null {
  const tokens = text
    .toLowerCase()
    // "T for Tommy", "B as in bravo": the letter, when the word starts with it.
    .replace(/\b([a-z]) (?:for|as in) ([a-z])[a-z]+/g, (all, letter, first) => (letter === first ? letter : all))
    .replace(/\bhaitch\b/g, 'h')
    .replace(/x-ray/g, 'xray')
    .replace(/\b([a-z])-(?=[a-z]\b)/g, '$1 ')
    .split(/[\s,.;:!?]+/)
    .filter(Boolean);
  let out = '';
  let times = 1;
  let letters = 0;
  for (const raw of tokens) {
    const t = raw.replace(/^'+|'+$/g, '');
    if (!t) continue;
    if (t === 'double') { times = 2; continue; }
    if (t === 'treble' || t === 'triple') { times = 3; continue; }
    if (['capital', 'cap', 'uppercase', 'upper', 'lowercase', 'lower', 'small', 'case', 'letter', 'then', 'and'].includes(t)) continue;
    let ch: string | null = null;
    if (/^[a-z]$/.test(t)) ch = t;
    else if (NATO[t]) ch = NATO[t];
    else if (SOUNDS[t] && letters > 0) ch = SOUNDS[t];
    else if (t === 'dash' || t === 'hyphen') { out += '-'; continue; }
    else if (t === 'apostrophe') { out += "'"; continue; }
    else if (t === 'space') { out += ' '; continue; }
    else return null;
    out += ch.repeat(times);
    letters += times;
    times = 1;
  }
  return letters >= 2 ? out.trim() : null;
}

// Letters as Tyto says them: "T, Y, T, O".
export function spellOut(word: string): string {
  return word
    .split('')
    .map((c) => (c === ' ' ? 'space' : c === '-' ? 'dash' : c === "'" ? 'apostrophe' : c.toUpperCase()))
    .join(', ');
}

// "it's spelled T Y T O", "spell it T Y T O", "Tyto is spelled T Y T O",
// "no, T Y T O". `word` is the new spelling, `target` the word it replaces if
// they named it.
export function spelledCorrection(text: string): { word: string; target?: string } | null {
  const t = text.trim().replace(/^(?:(?:no|nope|not quite|wrong|actually|sorry)[,.!]?\s+)+/i, '');
  // "It's spelled T O M, not D O N": the second half names what was wrong.
  const [, kept, wrong] = t.match(/^(.+?),? not (.+)$/i) ?? [];
  if (kept) {
    const word = spelledCorrection(kept)?.word;
    const target = lettersFrom(wrong) ?? (/^[A-Za-z'-]+[.!]?$/.test(wrong) ? wrong.replace(/[.!]$/, '') : null);
    if (word && target) return { word, target };
  }
  const named = t.match(/^(?:the name |the word )?([A-Za-z'-]+) is spelt?(?:led)? (?:as |like )?(.+)$/i)
    ?? t.match(/^(?:spell|write) ([A-Za-z'-]+) (?:as|like|with) (.+)$/i);
  if (named) {
    const word = lettersFrom(named[2]);
    if (word) return { word, target: named[1] };
  }
  const plain = t.match(/^(?:(?:it'?s|its|it is|that'?s|that is|it should be|the name is|you)\s+)?(?:spelt?(?:led)?|spell(?:ing)?(?: it| that)?)(?: as| like| with)?[,:]?\s+(.+)$/i);
  if (plain) {
    const word = lettersFrom(plain[1]);
    if (word) return { word };
  }
  return null;
}

// The word in `text` that `spelled` is most likely meant to replace.
export function closestWord(text: string, spelled: string, target?: string): string | null {
  const words = Array.from(new Set(text.split(/\s+/).map(stripWord).filter((w) => /[A-Za-z]/.test(w))));
  if (target) {
    const exact = words.find((w) => w.toLowerCase() === target.toLowerCase());
    if (exact) return exact;
  }
  const aim = target ?? spelled;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const w of words) {
    if (w.toLowerCase() === spelled.toLowerCase()) continue;
    if (COMMON.has(w.toLowerCase()) && !target) continue;
    const d = distance(w, aim);
    if (d > Math.max(2, Math.ceil(aim.length / 2))) continue;
    // Prefer names, then the closer word.
    const score = d - (isCap(w) ? 0.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = w;
    }
  }
  return best;
}

// Every `from` in `text`, as a whole word, becomes `to`, keeping a capital.
export function replaceWord(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(
    new RegExp(`(^|[^A-Za-z'])(${escaped})(?![A-Za-z])(?!'(?!s(?![A-Za-z]))[A-Za-z])`, 'gi'),
    (_m, pre: string, word: string) => pre + (isCap(word) ? to.charAt(0).toUpperCase() + to.slice(1) : to),
  );
}

// A word spelled out comes back with a capital if it was a name.
export function asName(spelled: string, like: string): string {
  return isCap(like) || !COMMON.has(spelled) ? spelled.charAt(0).toUpperCase() + spelled.slice(1) : spelled;
}
