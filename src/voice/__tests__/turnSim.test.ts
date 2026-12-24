// Realistic partial-transcript timelines played through the real Listener and
// endpointing: no audio, fake recognizer, fake timers. The level meter, the
// recognizer's lag and its finals are assumptions, so these numbers compare one
// version of the code with another; only an iPhone says what a turn really takes.
// SIM_TABLE=1 prints the table.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));

import { EchoTracker } from '../echoFilter';
import { Listener, type ListenMode, type ListenResult } from '../listener';

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());

const LAG = 250;

interface Case {
  name: string;
  mode?: ListenMode;
  // Phrases spoken word by word; a number is a silence in ms.
  said: (string | number)[];
  slow?: boolean;              // 700 ms words with 600 ms between them
  // How the recognizer sends finals. 'pause': iOS 18+, a segment is final once it
  // notices a pause. 'early': the first two words are made final mid-sentence.
  finals?: 'pause' | 'none' | 'early';
  finalDelay?: number | null;  // after stop(): when 'end' arrives, null for never
  noise?: number;              // a constant level that never falls
  shortens?: boolean;          // a partial is revised to fewer words, then restored
  restartAt?: number;          // iOS ends the task (its time limit) and a new one starts
}

interface Run {
  name: string;
  decisionMs: number;  // last word to the decision to stop; negative is a cut-off
  actMs: number;       // last word to the words being handed on
  lost: boolean;
}

async function run(c: Case): Promise<Run> {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const emit = (event: string, payload?: any) => { for (const fn of handlers[event] ?? []) fn(payload); };
  let now = 0;
  let stoppedAt: number | null = null;
  let startAt: number | null = null;
  const listener = new Listener({
    addListener: (event: string, fn: (e?: any) => void) => { (handlers[event] ??= []).push(fn); },
    start: () => { startAt = now + 300; },
    stop: () => { stoppedAt ??= now; },
    abort: () => {},
  }, new EchoTracker());

  const wordMs = c.slow ? 700 : 350;
  const speech: [number, number][] = [];
  const events: { at: number; text?: string; isFinal?: boolean; end?: boolean }[] = [];
  const finals = c.finals ?? 'pause';
  const send = (at: number, text: string, isFinal = false) => events.push({ at, text, isFinal });
  let t = 900;
  let segment: string[] = [];
  let count = 0;
  for (let i = 0; i < c.said.length; i++) {
    const part = c.said[i];
    if (typeof part === 'number') { t += part; continue; }
    for (const word of part.split(' ')) {
      if (c.restartAt !== undefined && t >= c.restartAt && !events.some((e) => e.end)) {
        // iOS hands over the segment's final, then ends the task.
        send(t + LAG, segment.join(' '), true);
        events.push({ at: t + LAG + 50, end: true });
        segment = [];
        t += 900;
      }
      speech.push([t, t + wordMs]);
      t += wordMs;
      segment.push(word);
      count += 1;
      send(t + LAG, segment.join(' '));
      if (c.shortens && segment.length === 3) {
        send(t + LAG + 100, segment.slice(0, 2).join(' '));
        send(t + LAG + 200, segment.join(' '));
      }
      if (finals === 'early' && count === 2) { send(t + LAG + 50, segment.join(' '), true); segment = []; }
      if (c.slow) t += 600;
    }
    const after = c.said[i + 1];
    if (finals !== 'none' && segment.length && (typeof after !== 'number' || after > 1000)) {
      send(t + LAG + 900, segment.join(' '), true);
      segment = [];
    }
  }
  const endOfSpeech = speech[speech.length - 1][1];
  const words = c.said.filter((p): p is string => typeof p === 'string').join(' ');
  events.sort((a, b) => a.at - b.at);

  let settledAt: number | null = null;
  let result: ListenResult | undefined;
  void listener.listen(c.mode ?? 'command').then((r) => { settledAt = now; result = r; });

  const finalDelay = c.finalDelay === undefined ? 300 : c.finalDelay;
  let finalSent = false;
  for (; now < 240_000 && settledAt === null;) {
    await advance(50);
    now += 50;
    if (startAt !== null && now >= startAt) { startAt = null; emit('start'); }
    if (stoppedAt === null) {
      if (now % 100 === 0) {
        const talking = speech.some(([a, b]) => now > a && now <= b);
        emit('volumechange', { value: talking ? Math.max(6, (c.noise ?? 0) + 2) : c.noise ?? 0.3 });
      }
      while (events.length && events[0].at <= now) {
        const e = events.shift()!;
        if (e.end) emit('end');
        else emit('result', { isFinal: e.isFinal, results: [{ transcript: e.text, confidence: 0.9 }] });
      }
    } else if (!finalSent && finalDelay !== null && now >= stoppedAt + finalDelay) {
      finalSent = true;
      emit('end');
    }
  }
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').trim();
  return {
    name: c.name,
    decisionMs: (stoppedAt ?? now) - endOfSpeech,
    actMs: (settledAt ?? now) - endOfSpeech,
    lost: result?.kind !== 'heard' || norm(result.text) !== norm(words),
  };
}

const line = (said: string, mode: ListenMode = 'decision'): Case => ({ name: said, mode, said: [said] });

// Finished lines on the core journey.
const FINISHED_LINES: Case[] = [
  line('next'), line('check my email'), line('what does she need'), line('read it back'), line('what did he say'),
  line('send it'), line('yes send it'), line('okay send it'), line('send it please'), line('yes send it please'),
  line('make it Friday'), line('who is it going to'),
];

// Sentences that go on after a pause. None of these may be cut.
const GOES_ON: Case[] = [
  { name: 'reply ..3s.. yes I can', said: ['reply', 3000, 'yes I can'] },
  { name: 'tell Sam I will ..4s.. be late', said: ['tell Sam I will', 4000, 'be late'] },
  { name: 'read the email from ..4s.. Sam', said: ['read the email from', 4000, 'Sam'] },
  { name: 'make it ..3s.. Friday', said: ['make it', 3000, 'Friday'] },
  { name: 'make it Friday ..2.5s.. at four', said: ['make it Friday', 2500, 'at four'] },
  { name: 'yes send it ..1.5s.. tomorrow', said: ['yes send it', 1500, 'tomorrow'] },
  { name: 'okay send it ..1.5s.. to Sam instead', said: ['okay send it', 1500, 'to Sam instead'] },
  // Why sends with "yes" or "please" round them are not hurried: what follows
  // can turn a send into one that must not happen, and a send can't be undone.
  { name: 'yes send it ..2.5s.. tomorrow', said: ['yes send it', 2500, 'tomorrow'] },
  { name: 'okay send it ..2.5s.. but not yet', said: ['okay send it', 2500, 'but not yet'] },
  { name: 'send it please ..1.5s.. on Monday', said: ['send it please', 1500, 'on Monday'] },
  { name: 'who is it going to ..1.5s.. and when', said: ['who is it going to', 1500, 'and when'] },
  { name: 'what did he say ..1.5s.. about parking', said: ['what did he say', 1500, 'about parking'] },
  { name: 'dictation ..2s..', mode: 'dictation', said: ['I will be there', 2000, 'at four'] },
  { name: 'dictation ..3s..', mode: 'dictation', said: ['thanks for the update', 3000, 'I will look tonight'] },
  { name: 'dictation ..4s..', mode: 'dictation', said: ['can we move it to', 4000, 'Friday'] },
  { name: 'slow speaker', said: ['what did Sam say about the parking'], slow: true },
  { name: 'slow speaker dictating', mode: 'dictation', said: ['I will be there at four'], slow: true },
];

const AWKWARD: Case[] = [
  { ...line('what does she need'), name: 'final never arrives', finals: 'none', finalDelay: null },
  { ...line('what does she need'), name: 'final 1s late', finals: 'none', finalDelay: 1000 },
  { ...line('yes send it'), name: 'send, final never arrives', finals: 'none', finalDelay: null },
  { name: 'isFinal early in a sentence', said: ['read the email from Sam about parking'], finals: 'early' },
  { name: 'partial shortens', said: ['what did Sam say about parking'], shortens: true },
  { name: 'noise never falls', said: ['what does she need'], noise: 5 },
  { name: 'noise never falls, unfinished', said: ['reply to', 3000, 'Sam'], noise: 5 },
  { name: 'dictation past the 60s limit', mode: 'dictation', said: [Array(200).fill('word').map((w, i) => `${w}${i}`).join(' ')], restartAt: 60_000 },
];

const table = (title: string, runs: Run[]) => {
  if (!process.env.SIM_TABLE) return;
  process.stdout.write(`${title}\n${runs.map((r) => `  ${r.name.padEnd(42)} decide ${String(r.decisionMs).padStart(6)}  act ${String(r.actMs).padStart(6)}  ${r.lost ? 'CUT/LOST' : 'whole'}`).join('\n')}\n`);
};
const all = async (cases: Case[]) => {
  const out: Run[] = [];
  for (const c of cases) out.push(await run(c));
  return out;
};

it('finished lines are taken whole, soon after the last word', async () => {
  const runs = await all(FINISHED_LINES);
  table('FINISHED', runs);
  expect(runs.filter((r) => r.lost)).toEqual([]);
  const limit: Record<string, number> = { 'send it': 3300, 'yes send it': 3300, 'okay send it': 3300, 'make it Friday': 3300, 'who is it going to': 2100 };
  for (const r of runs) expect({ name: r.name, soon: r.decisionMs <= (limit[r.name] ?? 2200) }).toEqual({ name: r.name, soon: true });
});

it('sentences that go on are never cut', async () => {
  const runs = await all(GOES_ON);
  table('GOES ON', runs);
  expect(runs.filter((r) => r.lost)).toEqual([]);
});

it('late, missing or odd recognizer behaviour loses nothing and always ends', async () => {
  const runs = await all(AWKWARD);
  table('AWKWARD', runs);
  expect(runs.filter((r) => r.lost)).toEqual([]);
  for (const r of runs) expect(r.actMs).toBeLessThan(12_000);
});
