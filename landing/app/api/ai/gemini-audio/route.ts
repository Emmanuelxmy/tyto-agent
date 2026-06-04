import { NextRequest } from 'next/server';
import { checkAuth } from '../_lib/auth';

// Transparent passthrough for Gemini's generateContent endpoint (audio
// transcription / intent fallback path). Same model as the Anthropic proxy:
// the app sends the body it would send to generativelanguage.googleapis.com,
// the proxy injects the API key (as a query string, per Google's auth scheme)
// and forwards. Keeps GEMINI_API_KEY off the device.
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return new Response(JSON.stringify({ error: { code: 401, message: 'Unauthorized' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: { code: 500, message: 'GEMINI_API_KEY missing' } }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: { code: 400, message: 'Invalid JSON' } }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const res = await fetch(`${GEMINI_ENDPOINT}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
