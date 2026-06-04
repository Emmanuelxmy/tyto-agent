import { NextRequest } from 'next/server';
import { checkAuth } from '../_lib/auth';

// Transparent passthrough proxy for Anthropic Messages API. The iOS app sends
// the exact same body it would send to api.anthropic.com — the proxy just
// injects the API key (server-only) and forwards. Response is returned as-is.
//
// This is the chokepoint that lets us:
//   - Keep ANTHROPIC_API_KEY off every shipped iOS bundle (the key is on
//     Vercel only — physically absent from the device).
//   - Rotate the key without touching app code: change one Vercel env var, done.
//   - Later: add per-user metering for the $15/mo paid tier (requires swapping
//     the shared-secret auth for Google access-token validation).
export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return new Response(JSON.stringify({ error: { type: 'proxy_auth', message: 'Unauthorized' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: { type: 'proxy_misconfig', message: 'ANTHROPIC_API_KEY missing' } }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: { type: 'proxy_bad_request', message: 'Invalid JSON' } }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });

  // Forward whatever Anthropic said, status + body, untouched. The app's
  // existing rate-limit / error handling reads { error: { type } } shapes.
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
