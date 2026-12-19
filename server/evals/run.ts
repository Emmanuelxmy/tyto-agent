import { CASES } from './cases';
import { MODEL, runTask, TaskRequest } from '../lib/tasks';

// Checks the prompts against the real model. It spends money (well under a
// cent a run) on whichever ANTHROPIC_API_KEY is set, so it never runs by itself:
//   npm run eval            check the cases are valid, no requests
//   npm run eval -- --live  send them
const live = process.argv.includes('--live');

async function main() {
  let failed = 0;
  for (const c of CASES) {
    const req = TaskRequest.parse(c.req);
    if (!live) continue;
    const started = Date.now();
    try {
      const result = (await runTask(req)) as Record<string, unknown>;
      const ok = c.ok(result);
      if (!ok) failed += 1;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.id} ${Date.now() - started}ms ${ok ? '' : JSON.stringify(result)}`);
    } catch (e) {
      failed += 1;
      console.log(`FAIL ${c.id} ${e instanceof Error ? e.message : e}`);
    }
  }
  console.log(live ? `${CASES.length - failed} of ${CASES.length} passed on ${MODEL}` : `${CASES.length} cases are valid. Add --live to send them to ${MODEL}.`);
  if (failed) process.exitCode = 1;
}

main();
