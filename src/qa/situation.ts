// Every situation in the suite is declared here, so the count is a count of
// things that happen to people, not of assertions.
import { appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { NOW, type Phone } from './phone';

export type Evidence =
  | 'code'          // follows from app code given these inputs, whatever the phone's timing
  | 'timing-model'  // depends on assumed recognizer, voice or VoiceOver timing
  | 'scripted-ai'   // depends on an assumed answer from the AI
  | 'read-only';    // seen in the source, not run (used in the register, not in tests)

export interface Situation {
  id: string;           // 'A1-001', journeys 'A1-J01'
  kind: 'situation' | 'journey';
  title: string;        // what happens to the person, in one plain sentence
  distinct: string;     // what this one tests that no other one does
  evidence: Exclude<Evidence, 'read-only'>;
  firstTen?: boolean;   // likely in someone's first ten minutes
  defect?: string;      // 'A1-D03': fails today because of this defect
}

export interface Bench { track(phone: Phone): Phone }

const OUT = process.env.QA_OUT;
const STRICT = process.env.QA_STRICT === '1';
const seen = new Set<string>();

// Normally a situation tagged with a defect passes while that defect is
// present, and is recorded as 'fails'. QA_STRICT=1 makes it fail for real,
// which is how to check a fix. A tagged one that has started to pass is
// recorded as 'fixed'. An untagged failure always fails the run.
export function situation(s: Situation, run: (b: Bench) => Promise<void> | void): void {
  if (seen.has(s.id)) throw new Error(`situation ${s.id} is declared twice`);
  if (!/^A[1-8]-(?:\d{3}|J\d{2})$/.test(s.id) || s.id.includes('-J') !== (s.kind === 'journey')) throw new Error(`bad situation id ${s.id}`);
  seen.add(s.id);
  it(`${s.id} ${s.title}`, async () => {
    const phones: Phone[] = [];
    let problem = '';
    try {
      await run({ track: (p) => { phones.push(p); return p; } });
      for (const p of phones) p.check();
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
      if (phones.length && !problem.includes('Tyto:')) problem += `\n\n${phones.map((p) => p.transcript()).join('\n---\n')}`;
    }
    const result = problem ? 'fails' : s.defect ? 'fixed' : 'passes';
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      appendFileSync(join(OUT, `${s.id.slice(0, 2)}.jsonl`), `${JSON.stringify({ ...s, result, inputs: phones.flatMap((p) => p.inputs), sends: phones.reduce((n, p) => n + p.sent.length, 0), aiCalls: phones.reduce((n, p) => n + p.aiCalls.length, 0), unscripted: phones.flatMap((p) => p.unscripted), problem: problem.slice(0, 6000) })}\n`);
    }
    if (problem && (!s.defect || STRICT)) throw new Error(problem);
  }, 300_000); // fake time is quick; the shared Mac may not be
}

// Call once at the top of each file.
export function simulatedPhone(): void {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); });
}
