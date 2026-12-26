import { errorFields } from '../lib/errorFields';
import { allowedClientIds } from '../lib/google';
import { checkModels, FAST_MODEL, runTask, SMART_MODEL } from '../lib/tasks';

// GET /api/health — is the deployment configured? Reveals nothing secret.
// GET /api/health?deep=1 — also runs one real "interpret" request end to end
// (a fraction of a cent), at most once a minute per instance.
let lastDeepCheck = 0;

export async function GET(request: Request): Promise<Response> {
  const anthropicKey = !!process.env.ANTHROPIC_API_KEY;
  const reachable = anthropicKey ? await checkModels() : { fast: false, smart: false };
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

  if (new URL(request.url).searchParams.get('deep') === '1' && modelReachable) {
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
