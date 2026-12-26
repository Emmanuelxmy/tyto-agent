import { createHash, timingSafeEqual } from 'node:crypto';
import { errorFields } from '../lib/errorFields';
import { allowedClientIds } from '../lib/google';
import { checkModels, FAST_MODEL, runTask, SMART_MODEL } from '../lib/tasks';

// GET /api/health — is the deployment configured? Reveals nothing secret.
// The answer about the models is kept for a minute, so checking often does not
// mean asking the provider often.
// GET /api/health?deep=1 with "Authorization: Bearer <HEALTH_CHECK_TOKEN>" also
// runs one real "interpret" request end to end (a fraction of a cent), at most
// once a minute per instance. Otherwise deep=1 is a plain check.
let lastDeepCheck = 0;

const FRESH_MS = 60_000;
// A failed lookup is asked again sooner, so recovery shows.
const RETRY_MS = 10_000;
let lookup: { until: number; models: ReturnType<typeof checkModels> } | null = null;

function models(): ReturnType<typeof checkModels> {
  if (lookup && Date.now() < lookup.until) return lookup.models;
  // Until it has answered, everyone who asks waits for the same lookup.
  const mine = { until: Infinity, models: checkModels() };
  lookup = mine;
  void mine.models.then((m) => { mine.until = Date.now() + (m.fast && m.smart ? FRESH_MS : RETRY_MS); });
  return mine.models;
}

function mayRunDeep(request: Request): boolean {
  const secret = process.env.HEALTH_CHECK_TOKEN?.trim();
  const given = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!secret || !given) return false;
  // Hashed first, so the comparison takes as long whatever was sent.
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

export async function GET(request: Request): Promise<Response> {
  const anthropicKey = !!process.env.ANTHROPIC_API_KEY;
  const reachable = anthropicKey ? await models() : { fast: false, smart: false };
  const modelReachable = reachable.fast;
  const googleClients = allowedClientIds().length;
  const body: Record<string, unknown> = {
    model: FAST_MODEL,
    smartModel: SMART_MODEL,
    anthropicKey,
    modelReachable,
    // Reported, but not part of `ok`: without it the fast model answers alone.
    smartModelReachable: reachable.smart,
    googleClients,
  };

  if (new URL(request.url).searchParams.get('deep') === '1' && mayRunDeep(request) && modelReachable) {
    if (Date.now() - lastDeepCheck < 60_000) {
      body.deep = 'skipped (ran less than a minute ago)';
    } else {
      lastDeepCheck = Date.now();
      try {
        const result = (await runTask({ task: 'interpret', text: 'shoot sarah a note saying I am running late', asked: '', situation: '' })) as { kind?: string; name?: string | null };
        body.deep = { ok: result?.kind === 'compose', kind: result?.kind, name: result?.name ?? null };
      } catch (e) {
        // Status only: a provider's message can name the account.
        body.deep = { ok: false, error: (e as { status?: number } | null)?.status ?? 'failed' };
        console.error(JSON.stringify({ at: 'health', task: 'interpret', ...errorFields(e) }));
      }
    }
  }

  const ok = anthropicKey && modelReachable && googleClients > 0;
  return new Response(JSON.stringify({ ok, ...body }), {
    status: ok ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
