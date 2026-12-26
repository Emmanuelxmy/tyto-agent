import Anthropic from '@anthropic-ai/sdk';
import { errorFields } from '../lib/errorFields';
import { verifyGoogleIdToken } from '../lib/google';
import { takeRequest } from '../lib/limits';
import { SERVER_BUDGET_MS } from '../lib/route';
import { RefusedError, runTask, TaskRequest } from '../lib/tasks';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// POST /api/ai — the app's only door to Claude. It accepts five narrow tasks
// (interpret, confirm, draft, review, revise), never arbitrary prompts.
export async function POST(request: Request): Promise<Response> {
  // Counted from here, so a slow sign-in check comes out of the models' time.
  const deadline = Date.now() + SERVER_BUDGET_MS;
  const caller = await verifyGoogleIdToken(request.headers.get('authorization'));
  if (!caller) return json(401, { ok: false, error: 'unauthorized' });

  const raw = await request.json().catch(() => null);
  // Tyto has just been opened. The sign-in check above is now remembered, so
  // their first sentence doesn't wait for it. No AI, and nothing counted.
  if (raw?.task === 'warm') return json(200, { ok: true });
  if (!(await takeRequest(caller.sub))) return json(429, { ok: false, error: 'daily_limit' });

  const parsed = TaskRequest.safeParse(raw);
  if (!parsed.success) return json(400, { ok: false, error: 'bad_request' });

  const started = Date.now();
  try {
    const result = await runTask(parsed.data, undefined, undefined, deadline);
    console.log(JSON.stringify({ at: 'task', task: parsed.data.task, ms: Date.now() - started }));
    return json(200, { ok: true, result });
  } catch (e) {
    if (e instanceof RefusedError) return json(200, { ok: false, error: 'refused' });
    if (e instanceof Anthropic.RateLimitError) return json(503, { ok: false, error: 'busy' });
    if (e instanceof Anthropic.APIError) {
      console.error(JSON.stringify({ at: 'anthropic', task: parsed.data.task, ...errorFields(e) }));
      return json(502, { ok: false, error: 'upstream' });
    }
    console.error(JSON.stringify({ at: 'task_error', task: parsed.data.task, ...errorFields(e) }));
    return json(500, { ok: false, error: 'internal' });
  }
}
