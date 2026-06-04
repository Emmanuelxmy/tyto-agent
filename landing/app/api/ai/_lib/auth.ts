import { NextRequest } from 'next/server';

// Shared secret gate. The secret is also in the shipped iOS bundle, so it's
// NOT cryptographically secret — it's a rotatable speed-bump. The actual
// protection is:
//   1. The Anthropic / Gemini keys NEVER leave Vercel (set as Vercel env vars,
//      not EXPO_PUBLIC_*, so they're physically absent from the iOS bundle).
//   2. Anthropic monthly spend cap on the console — caps blast radius if the
//      shared secret leaks and someone abuses the proxy.
//   3. Rotation is one Vercel env-var change + one OTA, vs. the old world where
//      a key leak required a full Anthropic key rotation across all callers.
//
// Future hardening (not needed for cohort 1): swap this for Google access-token
// validation against tokeninfo, so the proxy gates per real Gmail identity
// — that unlocks per-user metering for the $15/mo paid tier.
export function checkAuth(req: NextRequest): boolean {
  const provided = req.headers.get('x-tyto-proxy-key');
  const expected = process.env.TYTO_PROXY_KEY;
  if (!expected) return false; // misconfigured deploy — fail closed
  if (!provided) return false;
  // Constant-time compare to avoid timing oracles. JS lacks a stdlib version,
  // so we roll a length-prefixed equality.
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
