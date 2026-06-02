/**
 * mass-email.mjs — Send a broadcast to all confirmed waitlist signups via Resend.
 *
 * Dry-run by default (just prints recipients + payload, sends nothing).
 * Pass --send to actually send.
 *
 * Usage:
 *   node scripts/mass-email.mjs                        # dry run (confirmed only)
 *   node scripts/mass-email.mjs --send                 # real send to all confirmed
 *   node scripts/mass-email.mjs --to you@email.com     # test send to one address
 *   node scripts/mass-email.mjs --all --send           # send to everyone, confirmed or not
 *
 * Required env vars (add to .env.local):
 *   RESEND_API_KEY            — from resend.com/api-keys
 *   SUPABASE_SERVICE_ROLE_KEY — from supabase.com → project → Settings → API
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// ── Load .env.local manually (no dotenv dependency needed) ────────────────
const __dir = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dir, '..', '.env.local');
try {
  const raw = readFileSync(envPath, 'utf8');
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
} catch {
  console.error('Could not read .env.local — make sure you run this from the landing/ directory.');
  process.exit(1);
}

// ── Config ────────────────────────────────────────────────────────────────
const RESEND_API_KEY         = process.env.RESEND_API_KEY;
const SUPABASE_URL           = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SERVICE_KEY   = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DRY_RUN                = !process.argv.includes('--send') && !process.argv.includes('--to');
const SEND_ALL               = process.argv.includes('--all');
const TO_FLAG_IDX            = process.argv.indexOf('--to');
const SINGLE_TO              = TO_FLAG_IDX !== -1 ? process.argv[TO_FLAG_IDX + 1] : null;

// ── Email content — edit these before sending ─────────────────────────────
const FROM    = 'Tyto <onboarding@resend.dev>'; // resend.dev works without domain verification; swap for your verified domain before real launch
const SUBJECT = "You're on the Tyto waitlist 🎉";
const html = (email) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="dark" />
  <meta name="supported-color-schemes" content="dark" />
</head>
<body style="margin:0;padding:0;background:#0A0A0F;">
  <!--[if mso]><table width="100%" bgcolor="#0A0A0F"><tr><td><![endif]-->
  <table width="100%" cellpadding="0" cellspacing="0" border="0"
         style="background:#0A0A0F;min-width:100%;">
    <tr>
      <td align="center" style="padding:48px 20px;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0"
               style="max-width:520px;background:#0A0A0F;">
          <tr>
            <td style="padding-bottom:32px;">
              <span style="font-family:system-ui,sans-serif;font-size:13px;font-weight:600;
                           letter-spacing:0.15em;text-transform:uppercase;color:#00FF88;">
                TYTO
              </span>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:20px;">
              <h1 style="font-family:system-ui,sans-serif;font-size:32px;font-weight:700;
                         letter-spacing:-0.02em;line-height:1.1;margin:0;color:#F0F0FF;">
                You're on the list.
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:16px;">
              <p style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.6;
                        margin:0;color:rgba(240,240,255,0.7);">
                Thanks for signing up. We're building Tyto carefully — a voice-first email app
                designed from the ground up for blind and low-vision users. No interface to
                navigate. Tap, speak, done.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:32px;">
              <p style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.6;
                        margin:0;color:rgba(240,240,255,0.7);">
                We'll email you the moment TestFlight opens. That's the only email you'll
                get until then.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:48px;">
              <a href="https://tyto-landing.vercel.app"
                 style="display:inline-block;background:#00FF88;color:#0A0A0F;
                        font-family:system-ui,sans-serif;font-size:15px;font-weight:600;
                        padding:14px 28px;text-decoration:none;">
                Learn more →
              </a>
            </td>
          </tr>
          <tr>
            <td style="border-top:1px solid #1E1E2E;padding-top:24px;">
              <p style="font-family:system-ui,sans-serif;font-size:12px;line-height:1.6;
                        margin:0;color:#3A3A52;">
                You're receiving this because you signed up at
                <a href="https://tyto-landing.vercel.app"
                   style="color:#3A3A52;">tyto-landing.vercel.app</a>.<br />
                Questions? Reply to this email or reach me at
                <a href="mailto:emmanuel.maclaren.yansouni@gmail.com"
                   style="color:#3A3A52;">emmanuel.maclaren.yansouni@gmail.com</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
  <!--[if mso]></td></tr></table><![endif]-->
</body>
</html>
`;

// ── Validate env ──────────────────────────────────────────────────────────
function checkEnv() {
  const missing = [];
  if (!RESEND_API_KEY)       missing.push('RESEND_API_KEY');
  if (!SUPABASE_URL)         missing.push('NEXT_PUBLIC_SUPABASE_URL');
  if (!SUPABASE_SERVICE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (missing.length) {
    console.error(`\n❌ Missing env vars:\n  ${missing.join('\n  ')}\n`);
    console.error('Add them to landing/.env.local and retry.\n');
    process.exit(1);
  }
}

// ── Fetch waitlist emails from Supabase ───────────────────────────────────
async function fetchEmails() {
  const filter = SEND_ALL ? '' : '&confirmed=eq.true';
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/waitlist?select=email${filter}`,
    {
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      },
    },
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Supabase error ${res.status}: ${body}`);
  }
  const rows = await res.json();
  return rows.map((r) => r.email).filter(Boolean);
}

// ── Send via Resend batch API (max 100 per call) ──────────────────────────
async function sendBatch(emails) {
  // Resend batch: array of individual email objects
  const batch = emails.map((to) => ({
    from: FROM,
    to,
    subject: SUBJECT,
    html: html(to),
  }));

  const res = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(batch),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(`Resend error ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  checkEnv();

  let emails;
  if (SINGLE_TO) {
    emails = [SINGLE_TO];
    console.log(`\n🎯  Single-address test mode → ${SINGLE_TO}`);
  } else {
    const label = SEND_ALL ? 'all' : 'confirmed';
    console.log(`\n📋  Fetching ${label} waitlist emails from Supabase…`);
    emails = await fetchEmails();
    if (emails.length === 0) {
      console.log(`⚠️   No ${label} emails found in the waitlist table.\n`);
      return;
    }
  }

  console.log(`\n✅  Found ${emails.length} confirmed subscriber(s):`);
  for (const e of emails) console.log(`    • ${e}`);

  console.log(`\n📧  Subject : ${SUBJECT}`);
  console.log(`    From    : ${FROM}`);

  if (DRY_RUN) {
    console.log('\n🔍  DRY RUN — no emails sent. Run with --send to actually send.\n');
    return;
  }

  // Resend batch limit is 100; chunk if needed
  const CHUNK = 100;
  for (let i = 0; i < emails.length; i += CHUNK) {
    const chunk = emails.slice(i, i + CHUNK);
    console.log(`\n🚀  Sending batch ${Math.floor(i / CHUNK) + 1} (${chunk.length} emails)…`);
    const result = await sendBatch(chunk);
    console.log(`    ✅  Batch sent. IDs: ${result.data?.map((r) => r.id).join(', ')}`);
  }

  console.log('\n🎉  Done!\n');
}

main().catch((err) => {
  console.error('\n❌', err.message);
  process.exit(1);
});
