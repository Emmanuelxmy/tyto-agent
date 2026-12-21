// SIMULATED end-of-speech timing: how long after the last word the Listener
// decides the person has finished, and whether it ever decides too early.
//
// Everything here is a model, not a measurement. The level-meter values, the
// recognizer's lag and its re-emissions are assumptions; only a real iPhone can
// say what a given model and room actually produce (see the listen_timing
// diagnostic). Deterministic: seeded noise, fake timers.

import { EchoTracker } from '../echoFilter';
import { Listener, type ListenMode } from '../listener';

export type Condition = 'quiet' | 'steady_noise' | 'high_gain';

// Level-meter units (native scale -2..10; one unit is 5 dB of buffer peak).
const LEVELS: Record<Condition, { floor: number; spread: number; speech: number }> = {
  quiet: { floor: 0.2, spread: 0.4, speech: 5.5 },
  steady_noise: { floor: 3.0, spread: 0.3, speech: 6.5 },
  high_gain: { floor: 2.8, spread: 0.8, speech: 8 },
};

export type Category = 'command' | 'answer' | 'hesitant' | 'unfinished' | 'dictation';

export interface SimCase {
  category: Category;
  mode: ListenMode;
  // Phrases, each spoken word by word; a number is a silence in ms before the next.
  said: (string | number)[];
}

export const SIM_CASES: SimCase[] = [
  { category: 'command', mode: 'command', said: ['next'] },
  { category: 'command', mode: 'command', said: ['check my email'] },
  { category: 'command', mode: 'command', said: ['read the last one'] },
  { category: 'command', mode: 'decision', said: ['archive it'] },
  { category: 'command', mode: 'decision', said: ['send it'] },
  { category: 'answer', mode: 'decision', said: ['yes'] },
  { category: 'answer', mode: 'decision', said: ['no'] },
  { category: 'answer', mode: 'decision', said: ['the second one'] },
  { category: 'answer', mode: 'command', said: ['Alex Chen'] },
  { category: 'hesitant', mode: 'command', said: ['read the email from', 3000, 'Sam'] },
  { category: 'hesitant', mode: 'command', said: ['reply', 3800, 'yes I can'] },
  { category: 'hesitant', mode: 'command', said: ['tell Sam I will', 4200, 'be late'] },
  { category: 'hesitant', mode: 'command', said: ['what did', 1500, 'Sam', 1500, 'say'] },
  // Sounds finished, then goes on. No endpointer can know; shown for honesty.
  { category: 'hesitant', mode: 'command', said: ['check my email', 2500, 'from Sam'] },
  { category: 'unfinished', mode: 'command', said: ['reply to'] },
  { category: 'unfinished', mode: 'command', said: ['tell him that'] },
  { category: 'unfinished', mode: 'command', said: ['reply saying I can come but'] },
  { category: 'dictation', mode: 'dictation', said: ['I will be there', 3500, 'at four'] },
  { category: 'dictation', mode: 'dictation', said: ['thanks for the update', 4500, 'I will look tonight'] },
  { category: 'dictation', mode: 'dictation', said: ['can we move it to', 5500, 'Friday'] },
];

const WORD_MS = 350;
const RECOGNIZER_LAG_MS = 250;

export interface SimRun {
  category: Category;
  condition: Condition;
  said: string;
  // End of speech to the decision to stop. Negative means cut off.
  decisionMs: number;
  // Decision to the result reaching the caller.
  settleMs: number;
  cutOff: boolean;
}

// What the recognizer does once stopped: how long until its final and 'end'.
// null means they never arrive.
export async function simulate(
  c: SimCase,
  condition: Condition,
  finalDelayMs: number | null,
  advance: (ms: number) => Promise<unknown>,
): Promise<SimRun> {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  let now = 0;
  let stoppedAt: number | null = null;
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: () => {},
    stop: () => { stoppedAt ??= now; },
    abort: () => {},
  };

  // Lay the utterance out in time: what is audible, and what is recognized when.
  const speech: [number, number][] = [];
  const events: { at: number; text: string; isFinal: boolean }[] = [];
  let t = 600;
  let segment: string[] = [];
  for (let i = 0; i < c.said.length; i++) {
    const part = c.said[i];
    if (typeof part === 'number') {
      t += part;
      continue;
    }
    for (const word of part.split(' ')) {
      speech.push([t, t + WORD_MS]);
      t += WORD_MS;
      segment.push(word);
      events.push({ at: t + RECOGNIZER_LAG_MS, text: segment.join(' '), isFinal: false });
    }
    const heard = segment.join(' ');
    const after = c.said[i + 1];
    const last = t + RECOGNIZER_LAG_MS;
    // Churn: the same words again with new capitals and punctuation.
    const dressed = `${heard[0].toUpperCase()}${heard.slice(1)}.`;
    if (typeof after !== 'number' || after > 600) events.push({ at: last + 600, text: dressed, isFinal: false });
    // iOS 18+ re-sends a segment as "final" once it notices a pause.
    if (typeof after !== 'number' || after > 1000) {
      events.push({ at: last + 900, text: dressed, isFinal: true });
      segment = [];
    }
  }
  const endOfSpeech = t;
  const words = c.said.filter((p): p is string => typeof p === 'string').join(' ');

  const listener = new Listener(native, new EchoTracker());
  let settledAt: number | null = null;
  let heard = '';
  listener.listen(c.mode).then((r) => {
    settledAt = now;
    heard = r.kind === 'heard' ? r.text : '';
  });
  emit('start');

  const level = LEVELS[condition];
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let finalSent = false;
  for (; now < 60_000 && settledAt === null; ) {
    await advance(50);
    now += 50;
    if (stoppedAt === null) {
      if (now % 100 === 0) {
        const talking = speech.some(([a, b]) => now > a && now <= b);
        const jitter = (random() * 2 - 1) * level.spread;
        emit('volumechange', { value: (talking ? level.speech : level.floor) + jitter });
      }
      while (events.length && events[0].at <= now) {
        const e = events.shift()!;
        emit('result', { isFinal: e.isFinal, results: [{ transcript: e.text, confidence: e.isFinal ? 0.9 : 0 }] });
      }
    } else if (!finalSent && finalDelayMs !== null && now >= stoppedAt + finalDelayMs) {
      finalSent = true;
      emit('end');
    }
  }

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').trim();
  const stop = stoppedAt ?? now;
  return {
    category: c.category,
    condition,
    said: words,
    decisionMs: stop - endOfSpeech,
    settleMs: (settledAt ?? now) - stop,
    cutOff: norm(heard) !== norm(words),
  };
}

export async function simulateAll(
  finalDelayMs: number | null,
  advance: (ms: number) => Promise<unknown>,
): Promise<SimRun[]> {
  const out: SimRun[] = [];
  for (const condition of Object.keys(LEVELS) as Condition[]) {
    for (const c of SIM_CASES) out.push(await simulate(c, condition, finalDelayMs, advance));
  }
  return out;
}

// Median and worst decision time over the runs that were not cut off.
export function summarize(runs: SimRun[]): string {
  const rows = ['SIMULATED  condition     category    n  median  worst  cut off'];
  const conditions = [...new Set(runs.map((r) => r.condition))];
  const categories = [...new Set(runs.map((r) => r.category))];
  for (const condition of conditions) {
    for (const category of categories) {
      const set = runs.filter((r) => r.condition === condition && r.category === category);
      const ms = set.filter((r) => !r.cutOff).map((r) => r.decisionMs).sort((a, b) => a - b);
      const mid = ms.length ? (ms[Math.floor((ms.length - 1) / 2)] + ms[Math.ceil((ms.length - 1) / 2)]) / 2 : NaN;
      rows.push(
        `           ${condition.padEnd(13)} ${category.padEnd(10)} ${String(set.length).padStart(2)}  ${String(mid).padStart(6)} ${String(ms[ms.length - 1] ?? NaN).padStart(6)}  ${set.length - ms.length}`,
      );
    }
  }
  return rows.join('\n');
}
