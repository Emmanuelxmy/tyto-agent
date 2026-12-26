import { AUTHORIZES_SEND, tokenizeSpeech } from './echoFilter';

// What VoiceOver can read off the screen while the microphone is open. The
// screen uses these same words, so the filter below can't drift from it.
export const SCREEN = {
  mainLabel: 'Tyto. Tap to talk',
  mainLabelVoiceOver: 'Tyto. Double-tap to talk',
  mainHint: 'Double-tap also interrupts or finishes. Two-finger double-tap pauses or resumes. Swipe up or down for Help.',
  settingsLabel: 'Settings',
  settingsHint: 'Voice, speed, account and help. Tyto pauses while it is open.',
  optionsLabel: 'Options',
  optionsHint: 'Shows Check sent and Read draft. Listening pauses while they are open.',
  homeLabel: 'Home',
  homeHint: {
    plain: 'Returns to the home screen.',
    draft: 'Saves your draft and returns to the home screen.',
    dictating: 'Returns to the home screen. Anything you have dictated is kept.',
    sending: 'Returns to the home screen. Your email keeps sending.',
  },
  homeActionDraft: 'Home, keeps your draft',
} as const;

// Under VoiceOver echo cancellation is off, so what it reads through the
// loudspeaker is transcribed as if the person said it. Only long runs of the
// screen's own wording are recognised, from where VoiceOver would begin
// reading. Anything less certain is kept as theirs.

// Words needed for a run that starts at a control's name, or at a sentence of
// its hint, when other words are with it; and when nothing else was heard.
const FROM_NAME = 5;
const FROM_SENTENCE = 6;
const ALONE = 4;

interface Reading {
  words: string[];
  starts: { at: number; least: number }[];
}

function reading(name: string, hint = ''): Reading {
  const words = tokenizeSpeech(name);
  const starts = [{ at: 0, least: FROM_NAME }];
  for (const sentence of hint.split(/(?<=\.)\s+/).filter(Boolean)) {
    starts.push({ at: words.length, least: FROM_SENTENCE });
    words.push(...tokenizeSpeech(sentence));
  }
  return { words, starts };
}

const button = (label: string, hint: string) => [reading(`${label} button`, hint), reading(label, hint)];
const main = reading(SCREEN.mainLabelVoiceOver, SCREEN.mainHint);
// The name is the word the recognizer is likeliest to lose.
main.starts.push({ at: 1, least: FROM_SENTENCE });

const READINGS: Reading[] = [
  main,
  ...button(SCREEN.settingsLabel, SCREEN.settingsHint),
  ...button(SCREEN.optionsLabel, SCREEN.optionsHint),
  ...Object.values(SCREEN.homeHint).flatMap((hint) => button(SCREEN.homeLabel, hint)),
  reading(SCREEN.homeActionDraft),
];

// How "Tyto" tends to come back from the recognizer.
const TYTO = new Set(['tito', 'toto', 'title', 'tidal', 'tight']);

function matchable(token: string): string[] {
  if (token === 'doubletap') return ['double', 'tap'];
  if (token === '2') return ['two'];
  return [TYTO.has(token) ? 'tyto' : token];
}

interface Heard {
  words: string[];
  tokens: string[];
  from: number[]; // which written word each token came from
}

function read(text: string): Heard {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  const from: number[] = [];
  words.forEach((word, i) => {
    for (const token of tokenizeSpeech(word).flatMap(matchable)) {
      tokens.push(token);
      from.push(i);
    }
  });
  return { words, tokens, from };
}

function run(tokens: string[], i: number, words: string[], at: number): number {
  let n = 0;
  while (i + n < tokens.length && at + n < words.length && tokens[i + n] === words[at + n]) n++;
  return n;
}

// The longest reading that begins at token `i`, or 0.
function readingFrom(tokens: string[], i: number): number {
  let best = 0;
  for (const r of READINGS) {
    for (const start of r.starts) {
      const n = run(tokens, i, r.words, start.at);
      const enough = n >= start.least || (i === 0 && n === tokens.length && n >= ALONE);
      if (enough && n > best) best = n;
    }
  }
  return best;
}

// iOS says this after a control that has rotor actions.
function actionsAvailable(tokens: string[], i: number): number {
  return tokens[i] === 'actions' && tokens[i + 1] === 'available' ? 2 : 0;
}

export function stripScreenWords(heard: string): { text: string; removed: boolean } {
  const { words, tokens, from } = read(heard);
  const whole = (i: number) => i === 0 || i === tokens.length || from[i] !== from[i - 1];

  let start = 0;
  for (;;) {
    const n = readingFrom(tokens, start);
    if (!n || !whole(start + n)) break;
    start += n;
    start += actionsAvailable(tokens, start);
  }

  let end = tokens.length;
  for (let trimmed = true; trimmed && end > start;) {
    trimmed = false;
    const last = actionsAvailable(tokens, end - 2) ? end - 2 : end;
    for (let i = start + 1; i < last && !trimmed; i++) {
      if (whole(i) && readingFrom(tokens.slice(0, last), i) === last - i) {
        end = i;
        trimmed = true;
      }
    }
  }

  if (start === 0 && end === tokens.length) return { text: heard, removed: false };
  const text = start < end
    ? words.slice(from[start], from[end - 1] + 1).join(' ').replace(/^[,.;:!?\s]+/, '')
    : '';
  // The same rule as for Tyto's own echo: nothing cut short may send.
  return { text: AUTHORIZES_SEND.test(tokenizeSpeech(text).join(' ')) ? '' : text, removed: true };
}

// The words so far are the opening of a reading that is probably still going.
export function readingUnderWay(heard: string): boolean {
  const { tokens } = read(heard);
  if (tokens.length < 2 || (tokens.length < ALONE && tokens[1] !== 'button')) return false;
  return READINGS.some((r) => r.starts.some((s) => run(tokens, 0, r.words, s.at) === tokens.length && s.at + tokens.length < r.words.length));
}
