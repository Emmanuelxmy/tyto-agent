// Daily caps on AI requests: one per person and, optionally, one for the whole
// service. They exist to stop a runaway client, not to be exact. The real
// ceiling on spend is the monthly limit set on the Anthropic account.
//
// On their own, the counts live in memory: each server instance keeps its own,
// and they start again when it recycles. With a Redis REST store configured
// they are shared between instances. If the store is slow or fails, the request
// goes ahead on this instance's own counts (both caps still apply, instance by
// instance): losing the store must not leave somebody without their email.
import { createHmac } from 'node:crypto';

// A blank or mistyped setting means the default, not "one a day" or "none".
const setting = (value: string | undefined): number | undefined => {
  const n = value?.trim() ? Number(value) : NaN;
  return n >= 0 ? n : undefined;
};
const DAILY_LIMIT = setting(process.env.DAILY_REQUEST_LIMIT) ?? 400;
// No ceiling unless one is set.
const TOTAL_LIMIT = setting(process.env.DAILY_TOTAL_LIMIT) ?? Infinity;

// For both calls to the store together. It comes out of the request's deadline.
const STORE_TIMEOUT_MS = 1000;
// Keys carry their UTC day, so this only clears them up afterwards.
const KEEP_SECONDS = 2 * 24 * 60 * 60;

function storeFrom(url: string | undefined, token: string | undefined) {
  return url?.trim() && token?.trim() ? { url: url.trim().replace(/\/+$/, ''), token: token.trim() } : null;
}
const STORE =
  storeFrom(process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN) ??
  storeFrom(process.env.KV_REST_API_URL, process.env.KV_REST_API_TOKEN);

// The store never sees a Google account id. A plain hash would let anyone who
// knows an id look for it, so the hash is keyed with a secret the store doesn't
// have. Changing the secret only starts that day's counts again.
const nameFor = (sub: string): string =>
  createHmac('sha256', process.env.RATE_LIMIT_SALT?.trim() || process.env.ANTHROPIC_API_KEY || 'tyto')
    .update(sub)
    .digest('hex')
    .slice(0, 32);

const today = () => new Date().toISOString().slice(0, 10);

const counts = new Map<string, { day: string; n: number }>();
let total = { day: '', n: 0 };

export function allowRequest(sub: string): boolean {
  const day = today();
  let entry = counts.get(sub);
  if (!entry || entry.day !== day) counts.set(sub, (entry = { day, n: 0 }));
  entry.n += 1;
  // Someone over their own limit takes nothing from everybody else's.
  if (entry.n > DAILY_LIMIT) return false;
  if (total.day !== day) total = { day, n: 0 };
  total.n += 1;
  return total.n <= TOTAL_LIMIT;
}

// Adds one and sets the expiry in a single transaction; returns the new count.
async function increment(store: { url: string; token: string }, key: string, signal: AbortSignal): Promise<number> {
  const res = await fetch(`${store.url}/multi-exec`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${store.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([['INCR', key], ['EXPIRE', key, String(KEEP_SECONDS)]]),
    signal,
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const reply = (await res.json().catch(() => null)) as { result?: unknown }[] | null;
  const n = Array.isArray(reply) ? reply[0]?.result : undefined;
  if (typeof n !== 'number' || !(n > 0)) throw new Error('bad_reply');
  return n;
}

// allowRequest, counted in the store when there is one.
export async function takeRequest(sub: string): Promise<boolean> {
  // Kept up even while the store answers, so there is a count to fall back on.
  const here = allowRequest(sub);
  if (!STORE) return here;
  const signal = AbortSignal.timeout(STORE_TIMEOUT_MS);
  const day = today();
  try {
    if ((await increment(STORE, `tyto:${day}:person:${nameFor(sub)}`, signal)) > DAILY_LIMIT) return false;
    return TOTAL_LIMIT === Infinity || (await increment(STORE, `tyto:${day}:total`, signal)) <= TOTAL_LIMIT;
  } catch (e) {
    // The kind of failure only: a store's message can carry its address.
    const { name, message } = e as Error;
    const reason = signal.aborted ? 'timeout' : /^(http_\d+|bad_reply)$/.test(message) ? message : name;
    console.warn(JSON.stringify({ at: 'limits', store: 'fallback', reason }));
    return here;
  }
}
