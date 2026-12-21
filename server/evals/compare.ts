import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { type Policy } from '../lib/route';
import { FAST_MODEL, runTask, SMART_MODEL, TaskRequest } from '../lib/tasks';
import { SCENARIOS, type Outcome, type Scenario } from './scenarios';

// Compares three ways of running Tyto's AI on the same synthetic
// conversations, step by step, feeding each draft into the next remark:
//   A  production today: Haiku first (legacy routing), current prompts,
//      a draft remark is classified, then edited in a second call.
//   B  Sonnet first, the same current prompts.
//   C  Sonnet first with the new prompts: interpret v4, the writer
//      (draft v2) and the one-call review.
//
//   npx tsx evals/compare.ts            check every scenario, estimate cost, send nothing
//   npx tsx evals/compare.ts --live     run A, B and C (needs ANTHROPIC_API_KEY; costs money)
//   ... --arch=C --only=word --repeat=2
//
// Synthetic text only. Never point this at real mail.

type Arch = 'A' | 'B' | 'C';
const ARCHES: Record<Arch, { policy: Policy; modern: boolean; allSmart: boolean }> = {
  A: { policy: 'legacy', modern: false, allSmart: false },
  B: { policy: 'sonnet-first', modern: false, allSmart: true },
  C: { policy: 'sonnet-first', modern: true, allSmart: false },
};

// USD per million tokens, from platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-20).
export const PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number }> = {
  'claude-sonnet-5-6': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

interface Call { model: string; task: string; ms: number; input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; ok: boolean }

const client = new Anthropic({ timeout: 20_000, maxRetries: 1 });

// Same request shape as tasks.ts's ask(), but it keeps the numbers.
function recorder(calls: Call[], forceSmart: boolean) {
  return (async (system: string, user: string, schema: z.ZodType, o: { model: string; effort: 'low' | 'medium'; task: string; timeoutMs?: number; signal?: AbortSignal }) => {
    const model = forceSmart ? SMART_MODEL : o.model;
    const started = Date.now();
    try {
      const message = await client.messages.parse(
        { model, max_tokens: 4000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: user }], output_config: { effort: forceSmart ? 'low' : o.effort, format: zodOutputFormat(schema) } },
        { signal: o.signal, ...(o.timeoutMs === undefined ? {} : { timeout: o.timeoutMs, maxRetries: 0 }) },
      );
      const u = message.usage;
      const p = PRICES[model] ?? PRICES[SMART_MODEL];
      const cacheRead = u.cache_read_input_tokens ?? 0;
      const cacheWrite = u.cache_creation_input_tokens ?? 0;
      const usd = (u.input_tokens * p.in + u.output_tokens * p.out + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite) / 1e6;
      calls.push({ model, task: o.task, ms: Date.now() - started, input: u.input_tokens, output: u.output_tokens, cacheRead, cacheWrite, usd, ok: true });
      if (message.parsed_output == null) throw new Error('no output');
      return message.parsed_output;
    } catch (e) {
      // An aborted backup (legacy routing) still costs what it used; the SDK can't say, so it is counted as a failed call.
      calls.push({ model, task: o.task, ms: Date.now() - started, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, ok: false });
      throw e;
    }
  }) as unknown as NonNullable<Parameters<typeof runTask>[1]>;
}

// One scenario on one architecture. Draft remarks follow the app: C makes one
// review call; A and B classify (confirm) and then, for a change, revise.
async function play(s: Scenario, arch: Arch, send: (req: unknown, calls: Call[]) => Promise<any>) {
  const { modern } = ARCHES[arch];
  const calls: Call[] = [];
  const recent: string[] = [];
  let draft = { subject: '', body: '', isReply: false };
  let said: string[] = [];
  const failures: string[] = [];
  const turns: { step: string; ms: number }[] = [];
  for (const [i, step] of s.steps.entries()) {
    const before = calls.length;
    const t0 = Date.now();
    let outcome: Outcome;
    try {
      if ('hear' in step) {
        const req = { task: 'interpret', v: modern ? 4 : 3, text: step.hear, situation: step.situation ?? '', asked: step.asked ?? '', recent: recent.slice(modern ? -6 : -3) };
        const r = await send(req, calls);
        recent.push(step.hear);
        outcome = { kind: r.kind, name: r.name, text: r.text, say: r.say, then: r.then?.kind ?? null };
      } else if ('write' in step) {
        const req = modern
          ? { task: 'draft', v: 2, dictation: step.write, isReply: !!step.reply, ...(step.greet ? { greet: true } : {}) }
          : { task: 'draft', dictation: step.write, isReply: !!step.reply };
        const r = await send(req, calls);
        draft = { subject: r.subject, body: r.body, isReply: !!step.reply };
        said = [step.write];
        outcome = { kind: 'draft', body: r.body };
      } else {
        const subject = draft.isReply ? '' : draft.subject;
        if (modern) {
          const r = await send({ task: 'review', text: step.say, subject, body: draft.body, isReply: draft.isReply, said, ...(s.greet ? { greet: true } : {}) }, calls);
          if (r.kind === 'revise' && r.body) { draft = { ...draft, body: r.body, subject: r.subject || draft.subject }; said.push(step.say); }
          outcome = { kind: r.kind === 'revise' && r.missing ? 'missing' : r.kind, body: draft.body, say: r.say, missing: r.missing, remember: r.remember, proposed: r.kind === 'suggest' ? r.body : null };
        } else {
          const d = await send({ task: 'confirm', text: step.say, subject, body: draft.body }, calls);
          if (d.kind === 'revise') {
            const r = await send({ task: 'revise', v: 2, subject, body: draft.body, instruction: d.instruction ?? step.say, isReply: draft.isReply, said }, calls);
            if (r.missing) outcome = { kind: 'missing', body: draft.body, missing: r.missing };
            else { draft = { ...draft, body: r.body, subject: r.subject || draft.subject }; said.push(step.say); outcome = { kind: 'revise', body: draft.body }; }
          } else outcome = { kind: d.kind, body: draft.body };
        }
      }
    } catch (e) {
      outcome = { kind: 'error', say: e instanceof Error ? e.message : String(e) };
    }
    turns.push({ step: `${i}`, ms: Date.now() - t0 });
    void before;
    const problem = step.ok(outcome);
    if (problem !== true) failures.push(`step ${i + 1} (${'hear' in step ? step.hear : 'write' in step ? step.write : step.say}): ${problem === false ? 'wrong' : problem} → ${JSON.stringify(outcome).slice(0, 240)}`);
  }
  return { id: s.id, category: s.category, arch, ok: failures.length === 0, failures, calls, turns };
}

const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function main() {
  const live = process.argv.includes('--live');
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '';
  const archArg = process.argv.find((a) => a.startsWith('--arch='))?.slice(7);
  const repeat = Number(process.argv.find((a) => a.startsWith('--repeat='))?.slice(9) ?? 1);
  const arches = (archArg ? archArg.split(',') : ['A', 'B', 'C']) as Arch[];
  const scenarios = SCENARIOS.filter((s) => s.id.includes(only) || s.category.includes(only));

  // --mock: the whole run with canned answers, to check the plumbing for free.
  if (process.argv.includes('--mock')) {
    const canned: Record<string, unknown> = {
      interpret: { kind: 'unknown', number: null, name: null, text: null, say: 'Hm?', then: null },
      draft: { subject: 'Hi', body: 'Hello there.' },
      review: { kind: 'unclear', subject: null, body: null, missing: null, say: null },
      confirm: { kind: 'revise', instruction: 'x' },
      revise: { subject: '', body: 'Changed.', missing: null },
    };
    const rs = [];
    for (const arch of arches) for (const s of scenarios) rs.push(await play(s, arch, async (req) => { TaskRequest.parse(req); return canned[(req as { task: string }).task]; }));
    console.log(rs.filter((r) => r.ok && r.arch === "C").map((r) => r.id).join(" "));
    console.log(`mock: ${rs.length} runs, ${rs.filter((r) => r.ok).length} passed (canned answers should mostly fail).`);
    return;
  }
  if (!live) {
    // Validate every request the run would make and estimate its cost.
    let steps = 0;
    for (const s of scenarios) steps += s.steps.length;
    const reviewSteps = scenarios.reduce((n, s) => n + s.steps.filter((st) => 'say' in st).length, 0);
    // Estimate, not measured: ~1,700 input tokens a call (system prompt plus
    // context); ~180 output tokens, or ~450 for writing at medium effort,
    // where reasoning counts as output.
    const writeShare = reviewSteps / Math.max(1, steps);
    const perSonnet = (1700 * 2 + (180 * (1 - writeShare) + 450 * writeShare) * 10) / 1e6;
    const perHaiku = (1700 * 0.1 + 180 * 0.5) / 1e6;
    const callsA = steps + reviewSteps * 0.6; // classify, then revise most remarks; smart backups add a little
    const callsB = callsA;
    const callsC = steps;
    const usd = (callsA * (perHaiku + perSonnet * 0.3)) + callsB * perSonnet + callsC * perSonnet;
    console.log(`${scenarios.length} scenarios, ${steps} steps (${reviewSteps} about a draft) in ${new Set(scenarios.map((s) => s.category)).size} categories.`);
    console.log(`A live run of A, B and C x${repeat} would make about ${Math.round((callsA + callsB + callsC) * repeat)} calls and cost about $${(usd * repeat).toFixed(2)} before caching (less with it).`);
    // Every request shape must be one the server accepts.
    TaskRequest.parse({ task: 'interpret', v: 4, text: 'x', recent: ['a', 'b', 'c', 'd', 'e', 'f'] });
    TaskRequest.parse({ task: 'review', text: 'x', subject: '', body: 'b', said: ['a'], greet: true });
    TaskRequest.parse({ task: 'draft', v: 2, dictation: 'x', greet: true });
    return;
  }

  const results: Awaited<ReturnType<typeof play>>[] = [];
  for (const arch of arches) {
    const { policy, allSmart } = ARCHES[arch];
    for (let r = 0; r < repeat; r += 1) {
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < scenarios.length) {
          const s = scenarios[next++];
          const res = await play(s, arch, (req, calls) => runTask(TaskRequest.parse(req), recorder(calls, allSmart), policy));
          results.push(res);
          if (!res.ok) console.log(`FAIL ${arch} ${res.id}\n  ${res.failures.join('\n  ')}`);
        }
      }));
    }
  }

  console.log('\narch | tasks done | median ms/turn | p95 ms/turn | calls/task | in tok/task | out tok/task | $/task | $/successful task');
  for (const arch of arches) {
    const rs = results.filter((r) => r.arch === arch);
    const ms = rs.flatMap((r) => r.turns.map((t) => t.ms));
    const calls = rs.flatMap((r) => r.calls);
    const usd = calls.reduce((a, c) => a + c.usd, 0);
    const done = rs.filter((r) => r.ok).length;
    console.log([arch, `${done}/${rs.length} (${Math.round((100 * done) / rs.length)}%)`, pct(ms, 50), pct(ms, 95), (calls.length / rs.length).toFixed(2),
      Math.round(calls.reduce((a, c) => a + c.input + c.cacheRead + c.cacheWrite, 0) / rs.length), Math.round(calls.reduce((a, c) => a + c.output, 0) / rs.length),
      (usd / rs.length).toFixed(5), done ? (usd / done).toFixed(5) : '-'].join(' | '));
  }
  console.log('\nby category (A / B / C done)');
  for (const cat of Array.from(new Set(scenarios.map((s) => s.category)))) {
    console.log(`${cat}: ${arches.map((a) => { const rs = results.filter((r) => r.arch === a && r.category === cat); return `${rs.filter((r) => r.ok).length}/${rs.length}`; }).join(' / ')}`);
  }
  console.log(`\nModels: smart ${SMART_MODEL}, fast ${FAST_MODEL}. Latency is server-to-Anthropic from this machine, not the phone.`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
