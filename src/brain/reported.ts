import { GRAVE } from '../gmail/digest';

// Turns one sentence from an email into reported speech: “Can we make Friday at
// four instead?” becomes "Alex is asking if you can make Friday at four instead."
//
// Grammar only. No model, no guessing: every word of substance is the sender's
// own, so a "not", an "only if" or a time cannot go missing. It runs on every
// iPhone. Whatever it can't turn cleanly returns null, and Tyto quotes instead.

const LEAD_IN = /^(?:(?:hi|hello|hey|dear)\b[^,!.]{0,30}[,!]\s*|(?:so|also|and|but|anyway|oh|well|now|ok|okay|actually|then)\b,?\s+)+/i;
// Already about somebody else: "they" would point at the wrong person.
const THIRD = /\b(?:they|them|their|theirs|they're|they'll|they've|they'd)\b/i;
const RELATIVE = /\b(?:today|tonight|tomorrow|yesterday|this (?:morning|afternoon|evening|week|weekend|month)|next (?:week|month)|last (?:night|week|month)|now|later)\b/i;

const SHIFT: [RegExp, string][] = [
  [/\bI'm\b/g, "they're"], [/\bI am\b/g, 'they are'], [/\bam I\b/gi, 'they are'], [/\bI was\b/g, 'they were'],
  [/\bI've\b/g, "they've"], [/\bI'll\b/g, "they'll"], [/\bI'd\b/g, "they'd"], [/\bI\b/g, 'they'],
  [/\bwe're\b/gi, "they're"], [/\bwe've\b/gi, "they've"], [/\bwe'll\b/gi, "they'll"], [/\bwe'd\b/gi, "they'd"], [/\bwe\b/gi, 'they'],
  [/\bmyself\b/gi, 'themselves'], [/\bourselves\b/gi, 'themselves'], [/\bmine\b/gi, 'theirs'], [/\bours\b/gi, 'theirs'],
  [/\bmy\b/gi, 'their'], [/\bour\b/gi, 'their'], [/\bme\b/gi, 'them'], [/\bus\b/g, 'them'],
];
const shift = (s: string) => SHIFT.reduce((t, [from, to]) => t.replace(from, to), s);
const lower = (s: string) => (/^(?:I\b|[A-Z][a-z]+ [A-Z]|[A-Z]{2})/.test(s) || NAME_FIRST.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
// Words that keep their capital in the middle of a sentence.
const NAME_FIRST = /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|January|February|March|April|May|June|July|August|September|October|November|December)\b/;
const START_WORDS = /^(?:The|A|An|This|That|These|Those|There|It|You|Your|My|Our|We|He|She|His|Her|If|When|While|As|Because|Please|No|Not|Some|Any|All|Both|Each|Every|Everyone|Everything|Nothing|Nobody|Someone|Just|Only|After|Before|Until|Once|Since|Unless|Although|Next|Last|In|On|At|By|For|From|To|With|Both|Either|Neither|Two|Three|One)\b/;

function question(s: string): string | null {
  let m = s.match(/^(can|could) (we|you|I) (.+)\?$/i);
  if (m) return `if ${m[2] === 'I' ? 'they' : 'you'} ${m[1].toLowerCase()} ${shift(m[3])}`;
  m = s.match(/^(would|will|do|did) you (.+)\?$/i);
  if (m) return m[1].toLowerCase() === 'do' ? `if you ${shift(m[2])}` : m[1].toLowerCase() === 'did' ? null : `if you ${m[1].toLowerCase()} ${shift(m[2])}`;
  m = s.match(/^(are|were|have) you (.+)\?$/i);
  if (m) return `if you ${m[1].toLowerCase()} ${shift(m[2])}`;
  m = s.match(/^(is|was) (it|that|this|[A-Z][a-z]+) (.+)\?$/i);
  // "Is the gate wide enough": where the gate ends can't be told, so it's quoted.
  // "Is Mary Jane coming": a second capital may be the rest of the name.
  if (m && !/^[A-Z][a-z]/.test(m[3]) && !/^(?:the|a|an|my|your|our|his|her|their|there|any|anyone|some|all|every|one|no)$/i.test(m[2])) return `if ${/^(?:it|that|this)$/i.test(m[2]) ? m[2].toLowerCase() : m[2]} ${m[1].toLowerCase()} ${shift(m[3])}`;
  m = s.match(/^(?:does|do) ([a-z0-9 ]{1,20}?) (suit|work for) you\??$/i);
  if (m) return `if ${m[1].toLowerCase()} ${m[2].toLowerCase()}s you`.replace('work fors', 'works for');
  return null;
}

// "We" may or may not include the person being told, so it can only become
// "they" when the sentence has a separate "you" in it.
const WE = /\b(?:we|we're|we'll|we've|we'd|us|our|ours|ourselves)\b/i;
const YOU = /\byou(?:r|'re|'ll|'ve|'d)?\b/i;
const TOGETHER = /\b(?:you and (?:i|me)|(?:and|or) (?:i|me)\b|we (?:can|could|should|might) (?:talk|meet|discuss|speak|chat|go|do|all|both)|we (?:all|both)|let's)/i;

// `when` is left out for today's mail: "yesterday", "on October 9".
export function reported(quote: string, name: string, when = ''): string | null {
  const told = retell(quote, name, !when);
  if (!told || !when) return told;
  const past = told.replace(`${name} is asking `, `${name} asked `).replace(`${name} says `, `${name} said `).replace(`${name} wants `, `${name} wanted `);
  return `${when.charAt(0).toUpperCase()}${when.slice(1)}, ${past}`;
}

function retell(quote: string, name: string, sentToday: boolean): string | null {
  const s = quote.replace(/[‘’]/g, "'").replace(LEAD_IN, '').trim();
  // Two questions run together don't turn round as one.
  if (/, (?:and|or) (?:do|does|did|is|are|can|could|will|would|have|has)\b/i.test(s) && s.endsWith('?')) return null;
  if (!s || s.length > 170 || /["“”():;]|https?:|@|\bI mean\b/.test(s)) return null;
  // More than one sentence, or a first-person one that already has a "they".
  if (/[.!?]\s+\S/.test(s.replace(/\b(?:Mr|Mrs|Ms|Dr|St)\. /g, ''))) return null;
  if (/\b(?:I|I'm|I'll|I've|I'd|we|we're|we'll|we've|my|our|me|us)\b/i.test(s) && THIRD.test(s)) return null;
  const asksUs = /^(?:can|could) we\b/i.test(s);
  if (TOGETHER.test(s) || GRAVE.test(s) || (WE.test(asksUs ? s.slice(8) : s) && (asksUs || !YOU.test(s)))) return null;
  // "Tomorrow" in last week's email is not tomorrow.
  if (!sentToday && RELATIVE.test(s)) return null;
  const end = (x: string) => `${x.replace(/[\s.!?]+$/, '')}.`;

  if (s.endsWith('?')) {
    const asked = question(s.replace(/,? please\?$/i, '?').replace(/^((?:can|could|would|will) you) please /i, '$1 '));
    return asked ? end(`${name} is asking ${asked}`) : null;
  }
  // "Please can you bring them" is a question without its mark, and "don't you
  // worry" is not asking them not to.
  if (/^(?:(?:please|kindly) (?:can|could|would|will|may|do)\b|(?:do not|don't) (?:you|i)\b)/i.test(s)) return null;
  let m = s.match(/^please (?:do not|don't) (.+)$/i);
  if (m) return end(`${name} is asking you not to ${shift(m[1])}`);
  m = s.match(/^(?:please|kindly) (\w+.*)$/i);
  if (m) return end(`${name} is asking you to ${shift(m[1])}`);
  m = s.match(/^(let (?:me|us) know .+)$/i);
  if (m) return end(`${name} wants you to ${shift(lower(m[1]))}`);
  m = s.match(/^(?:do not|don't) (.+)$/i);
  if (m) return end(`${name} says not to ${shift(m[1])}`);
  // A statement needs a subject that can simply follow "says".
  if (!/^I\b/.test(s) && !START_WORDS.test(s) && !NAME_FIRST.test(s) && !/^[A-Z][a-z]+ (?:is|are|was|will|can|can't|has|won't|says|said|doesn't|wants|needs)\b/.test(s)) return null;
  const body = START_WORDS.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
  return end(`${name} says ${shift(body)}`);
}
