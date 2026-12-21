// Every AI request carries the caller's Google ID token. Checking it with
// Google proves the request comes from someone signed into Tyto (the token's
// audience is our OAuth client). An ID token identifies the user but grants
// no access to their Gmail — this server never holds anything that can open
// a mailbox, which is the case for Google not requiring a server security
// assessment (its decision, made during verification).

export interface Caller {
  sub: string; // stable Google account id — used for per-person rate limits, never logged
}

interface CacheEntry {
  caller: Caller;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

async function sha256(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Buffer.from(digest).toString('hex');
}

export function allowedClientIds(): string[] {
  return (process.env.GOOGLE_CLIENT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function verifyGoogleIdToken(authorization: string | null): Promise<Caller | null> {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return null;
  const allowed = allowedClientIds();
  if (!allowed.length) return null;

  const key = await sha256(token);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.caller;

  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`, {
    // The phone gives up at 12 seconds; a stuck check must not use them all.
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const info = (await res.json().catch(() => null)) as { aud?: string; iss?: string; sub?: string; exp?: string | number } | null;
  if (!info?.sub || !allowed.includes(info.aud ?? '') || !ISSUERS.has(info.iss ?? '')) return null;
  const expiresAt = Number(info.exp ?? 0) * 1000;
  if (expiresAt <= Date.now()) return null;

  const caller = { sub: info.sub };
  cache.set(key, { caller, expiresAt });
  if (cache.size > 5000) cache.clear();
  return caller;
}
