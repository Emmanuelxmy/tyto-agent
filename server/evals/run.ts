import { spawn } from 'node:child_process';
import { z } from 'zod';
import { CASES } from './cases';
import { NATURAL_CASES } from './natural';
import { MODEL, runTask, TaskRequest } from '../lib/tasks';

// Checks the prompts against the real model. Never runs by itself:
//   npm run eval              check the cases are valid, no requests
//   npm run eval -- --live    send them with ANTHROPIC_API_KEY (a few cents)
//   npm run eval -- --claude  send them through the Claude Code sign-in instead
//   ... --only=word           just the cases whose id contains it
const live = process.argv.includes('--live');
const cli = process.argv.includes('--claude');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '';
const AT_ONCE = 4;

type Via = NonNullable<Parameters<typeof runTask>[1]>;
const viaClaude = ((system: string, user: string, schema: z.ZodType, { model }: { model: string }) => new Promise((resolve, reject) => {
  const { $schema, ...shape } = z.toJSONSchema(schema) as Record<string, unknown>;
  void $schema;
  const p = spawn('claude', ['-p', '--model', model, '--effort', 'low', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
    '--output-format', 'json', '--system-prompt', system, '--json-schema', JSON.stringify(shape)], { cwd: process.env.TMPDIR ?? '/tmp', env: { ...process.env, ANTHROPIC_API_KEY: undefined } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('error', reject);
  p.on('close', () => {
    try {
      const data = JSON.parse(out);
      const found = data.structured_output;
      if (!found) throw new Error(String(data.result ?? 'no answer').slice(0, 200));
      resolve(schema.parse(found));
    } catch (e) { reject(e); }
  });
  p.stdin.end(user);
})) as unknown as Via;

async function main() {
  const cases = [...CASES, ...NATURAL_CASES].filter((c) => c.id.includes(only));
  const requests = cases.map((c) => TaskRequest.parse(c.req));
  if (!live && !cli) {
    console.log(`${cases.length} cases are valid. Add --live or --claude to send them to ${MODEL}.`);
    return;
  }
  let failed = 0;
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      try {
        const result = (await (cli ? runTask(requests[i], viaClaude) : runTask(requests[i]))) as Record<string, unknown>;
        const ok = c.ok(result);
        if (!ok) failed += 1;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.id}${ok && !result.say ? '' : ` ${JSON.stringify(result)}`}`);
      } catch (e) {
        failed += 1;
        console.log(`FAIL ${c.id} ${e instanceof Error ? e.message : e}`);
      }
    }
  }));
  console.log(`${cases.length - failed} of ${cases.length} passed on ${MODEL}`);
  if (failed) process.exitCode = 1;
}

main();
