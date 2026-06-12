import * as SecureStore from 'expo-secure-store';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailApiError extends Error {
  status: number;
  spoken: string;
  constructor(status: number, body: string) {
    super(`Gmail API ${status}: ${body}`);
    this.status = status;
    this.spoken = humanizeGmailError(status, body);
  }
}

// Turn raw Gmail API errors into something safe to speak aloud.
function humanizeGmailError(status: number, body: string): string {
  const lower = body.toLowerCase();
  if (status === 401) return "Your Gmail sign-in expired. Say 'connect Gmail' to reconnect.";
  if (status === 403) {
    if (lower.includes('gmail api has not been used') || lower.includes('disabled')) {
      return "The Gmail API isn't enabled for this project. The developer needs to enable it.";
    }
    if (lower.includes('insufficient') || lower.includes('scope')) {
      return "Tyto doesn't have permission to access your Gmail. Try reconnecting Gmail.";
    }
    return "Gmail blocked the request. The account or app may need approval.";
  }
  if (status === 429) return "Gmail needs a breather — too many requests. Try again in a moment.";
  if (status >= 500) return "Gmail is having trouble right now. Try again shortly.";
  if (status === 400) return "Gmail couldn't accept that message. Try sending it again.";
  if (status === 404) return "Gmail couldn't find that one — it may have been moved or deleted.";
  return "Gmail returned an unexpected error. Try that again.";
}

async function gmailFetch(
  path: string,
  accessToken: string,
  options: RequestInit = {},
): Promise<Response> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new GmailApiError(res.status, text);
  }
  return res;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface EmailSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  date: string;
  isUnread: boolean;
}

export interface EmailThread {
  id: string;
  messages: EmailMessage[];
}

export interface EmailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  date: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getHeader(headers: { name: string; value: string }[], name: string): string {
  return headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

function decodeBase64Url(str: string): string {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  try {
    return decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join(''),
    );
  } catch {
    return '';
  }
}

// Recursively find the first part anywhere in the MIME tree matching the
// given mimeType. Lets us prefer text/plain across nested multipart structures
// (Apple Mail / Outlook often nest a plain alternative deeper than text/html).
function findPart(payload: any, mimeType: string): any | null {
  if (payload?.mimeType === mimeType && payload?.body?.data) return payload;
  if (Array.isArray(payload?.parts)) {
    for (const part of payload.parts) {
      const found = findPart(part, mimeType);
      if (found) return found;
    }
  }
  return null;
}

function extractBody(payload: any): string {
  // 1. Always prefer text/plain anywhere in the tree.
  const plain = findPart(payload, 'text/plain');
  if (plain) return decodeBase64Url(plain.body.data);

  // 2. Fall back to text/html, stripped to readable text. Many senders
  //    (especially Apple Mail) only include text/html in replies — without
  //    stripping, TTS reads raw <html> tags + &nbsp; entities out loud.
  const html = findPart(payload, 'text/html');
  if (html) return stripHtml(decodeBase64Url(html.body.data));

  // 3. Last resort: any payload body at the top level (singlepart message).
  if (payload?.body?.data) {
    const raw = decodeBase64Url(payload.body.data);
    // If the singlepart body looks HTML-ish, strip it.
    return /<\/?[a-z][\s\S]*?>/i.test(raw) ? stripHtml(raw) : raw;
  }

  return '';
}

// Convert HTML to readable plain text for TTS. Removes tags and common
// entities while preserving paragraph + line breaks so the speech has
// natural pauses.
function stripHtml(html: string): string {
  let s = html;
  // Drop non-content blocks entirely
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<head[\s\S]*?<\/head>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  // Block-level → newlines so the cleaned text reads with natural pauses
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n');
  s = s.replace(/<(p|div|li|tr|h[1-6]|blockquote)[^>]*>/gi, '\n');
  // Strip remaining tags
  s = s.replace(/<[^>]+>/g, '');
  // Decode the most common HTML entities
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&hellip;/gi, '…')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&copy;/gi, '©')
    .replace(/&reg;/gi, '®')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = parseInt(n, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    // Strip anything else that looks like a named entity we missed
    .replace(/&[a-z]+;/gi, '');
  // Collapse whitespace runs but preserve paragraph breaks
  s = s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function cleanEmailBody(raw: string): string {
  const lines = raw.split('\n');
  const cleaned: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimEnd();

    // RFC 3676 signature delimiter "-- " or bare "--"
    if (trimmed === '-- ' || trimmed === '--') break;

    // Quoted reply lines ("> text" or ">> text")
    if (/^>+\s?/.test(trimmed)) break;

    // "On [date/time], [name] wrote:" — start of quoted reply header
    if (/^On .{5,100}wrote:$/i.test(trimmed)) break;

    // Gmail-style "From: ... Sent: ... To: ... Subject:" forwarded block
    if (/^-{3,}\s*(Forwarded message|Original Message)\s*-{3,}/i.test(trimmed)) break;

    cleaned.push(trimmed);
  }

  // Collapse 3+ blank lines to 2, then trim
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins} minute${diffMins === 1 ? '' : 's'} ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function parseFromName(from: string): string {
  // "John Doe <john@example.com>" → "John Doe"
  const match = from.match(/^"?([^"<]+)"?\s*</);
  if (match) return match[1].trim();
  return from.replace(/<.*>/, '').trim() || from;
}

function parseEmailHeader(raw: string): { name: string; email: string } | null {
  // "John Doe <john@example.com>" → { name: "John Doe", email: "john@example.com" }
  // "john@example.com" → { name: "", email: "john@example.com" }
  const angled = raw.match(/^"?([^"<]*)"?\s*<([^>]+)>/);
  if (angled) return { name: angled[1].trim(), email: angled[2].trim().toLowerCase() };
  const bare = raw.match(/([^\s,;]+@[^\s,;]+)/);
  if (bare) return { name: '', email: bare[1].trim().toLowerCase() };
  return null;
}

// ─── API calls ───────────────────────────────────────────────────────────────

// The "unread" triage query: exclude every Gmail category that's almost always
// noise for a voice-first user — promotions (newsletters), social
// (LinkedIn/Twitter notifications), updates (receipts/shipping), and forums
// (mailing-list chatter). Leaves only Primary-category mail. Shared by
// listEmails + countUnread so the fetched list and the spoken count agree.
const UNREAD_QUERY = 'is:unread -category:promotions -category:social -category:updates -category:forums';

export async function listEmails(
  accessToken: string,
  filter: 'unread' | 'all' | string = 'unread',
  maxResults = 5,
): Promise<EmailSummary[]> {
  let query = '';
  if (filter === 'unread') query = UNREAD_QUERY;
  else if (filter.startsWith('from:')) query = filter;

  const params = new URLSearchParams({
    maxResults: String(maxResults),
    ...(query ? { q: query } : {}),
  });

  const listRes = await gmailFetch(`/messages?${params}`, accessToken);
  const listData = await listRes.json();

  if (!listData.messages?.length) return [];

  const details = await Promise.all(
    listData.messages.map(async (msg: { id: string }) => {
      const detailRes = await gmailFetch(
        `/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        accessToken,
      );
      return detailRes.json();
    }),
  );

  const summaries: EmailSummary[] = details.map((msg: any) => {
    const headers = msg.payload?.headers ?? [];
    const isUnread = (msg.labelIds ?? []).includes('UNREAD');
    return {
      id: msg.id,
      threadId: msg.threadId,
      from: getHeader(headers, 'From'),
      subject: getHeader(headers, 'Subject'),
      snippet: msg.snippet ?? '',
      date: formatRelativeTime(getHeader(headers, 'Date')),
      isUnread,
    };
  });

  // Drop relay/notification senders even if they slipped past the category
  // filter — e.g. "Cedric via TestFlight" lives in Primary because Apple's
  // domain isn't categorized.
  return summaries.filter((s) => {
    const parsed = parseEmailHeader(s.from);
    if (!parsed) return true; // can't parse → keep, let downstream handle
    return !isLikelySystemEmail(parsed.email, parsed.name);
  });
}

// Estimated count of Primary-category unread mail (same query as listEmails'
// 'unread'). Uses Gmail's resultSizeEstimate from a single maxResults=1 call —
// no per-message detail fetches, so it's cheap. Lets us tell the user "you have
// 40 unread" instead of "5" (we only fetch the top few for the readback).
// Note: it's an estimate and doesn't subtract the JS system-sender filter, so
// it can be off by a small amount — fine for a spoken "roughly this many".
export async function countUnread(accessToken: string): Promise<number> {
  const params = new URLSearchParams({ maxResults: '1', q: UNREAD_QUERY });
  const res = await gmailFetch(`/messages?${params}`, accessToken);
  const data = await res.json();
  return typeof data.resultSizeEstimate === 'number' ? data.resultSizeEstimate : 0;
}

export async function getThread(
  accessToken: string,
  threadId: string,
): Promise<EmailThread> {
  const res = await gmailFetch(`/threads/${threadId}?format=full`, accessToken);
  const data = await res.json();

  const messages: EmailMessage[] = (data.messages ?? []).map((msg: any) => {
    const headers = msg.payload?.headers ?? [];
    return {
      id: msg.id,
      from: getHeader(headers, 'From'),
      to: getHeader(headers, 'To'),
      subject: getHeader(headers, 'Subject'),
      body: cleanEmailBody(extractBody(msg.payload)) || 'This email has no readable text — it may be image-only.',
      date: formatRelativeTime(getHeader(headers, 'Date')),
    };
  });

  return { id: threadId, messages };
}

export interface SendEmailParams {
  to: string;
  subject: string;
  body: string;
  replyToMessageId?: string;
  threadId?: string;
}

// UTF-8 → base64 (standard). The RN runtime's btoa is Latin1-only, so we
// round-trip through encodeURIComponent/unescape to turn UTF-8 into a byte
// string first. Shared by the body encoder and the RFC 2047 header encoder.
function utf8ToBase64(s: string): string {
  return btoa(unescape(encodeURIComponent(s)));
}

// A header value must be a single line of ASCII. Strip CR/LF (also closes a
// header-injection hole) and collapse whitespace.
function sanitizeHeader(v: string): string {
  return (v ?? '').replace(/[\r\n\t]+/g, ' ').trim();
}

// RFC 2047 "encoded-word" for header values that contain non-ASCII. Gmail
// rejects raw non-ASCII bytes in headers as a malformed message — and
// AI-drafted subjects routinely include em-dashes (—) and curly quotes (’ “ ”),
// while real contacts have accented names. Pure-ASCII values pass through
// untouched so normal subjects stay human-readable on the wire.
function encodeHeaderWord(v: string): string {
  const clean = sanitizeHeader(v);
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${utf8ToBase64(clean)}?=`;
}

// Reduce any recipient string to a single deliverable, bare address. Accepts
// "Name <a@b.com>", "a@b.com", stray quotes/whitespace, or a raw From header
// (the reply path uses the original sender verbatim, and the full-history
// contact search can surface display-name-laden values). Guarantees the To
// header is a clean address Gmail will accept.
function bareAddress(to: string): string {
  const angled = to.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1] : to).trim();
  const m = candidate.match(/[^\s,;<>"]+@[^\s,;<>"]+/);
  return (m ? m[0] : candidate).trim();
}

// Diagnostic: persist the constructed MIME + base64url payload (capped) so a
// failed send can be inspected from a tester's device. Best-effort.
const SEND_DEBUG_KEY = 'tyto_last_send_debug';
async function recordSendDebug(mime: string, raw: string, error?: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(
      SEND_DEBUG_KEY,
      JSON.stringify({ at: Date.now(), error: error ?? null, mime: mime.slice(0, 1500), raw: raw.slice(0, 1500) }),
    );
  } catch {}
}
export async function getLastSendDebug(): Promise<string | null> {
  try { return await SecureStore.getItemAsync(SEND_DEBUG_KEY); } catch { return null; }
}
export async function clearSendDebug(): Promise<void> {
  try { await SecureStore.deleteItemAsync(SEND_DEBUG_KEY); } catch {}
}

export async function sendEmail(
  accessToken: string,
  params: SendEmailParams,
): Promise<void> {
  const to = bareAddress(params.to);
  const headerLines = [
    `To: ${to}`,
    `Subject: ${encodeHeaderWord(params.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    ...(params.replyToMessageId
      ? [
          `In-Reply-To: ${sanitizeHeader(params.replyToMessageId)}`,
          `References: ${sanitizeHeader(params.replyToMessageId)}`,
        ]
      : []),
  ];

  // Body goes out base64-encoded (declared via Content-Transfer-Encoding), so
  // apostrophes, em-dashes, accents — anything voice dictation or the AI
  // produces — can never break the message. Wrapped at 76 cols per RFC 2045.
  const bodyB64 = utf8ToBase64(params.body).replace(/(.{76})/g, '$1\r\n');
  const mime = `${headerLines.join('\r\n')}\r\n\r\n${bodyB64}`;

  // The whole MIME is ASCII now (headers encoded, body base64), but keep the
  // UTF-8-safe transform for belt-and-suspenders, then make it base64url.
  const raw = utf8ToBase64(mime)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  try {
    await gmailFetch(
      '/messages/send',
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          raw,
          ...(params.threadId ? { threadId: params.threadId } : {}),
        }),
      },
    );
  } catch (e) {
    // Capture the exact payload Gmail rejected so we can diagnose from a
    // tester's device if "malformed" recurs.
    await recordSendDebug(mime, raw, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

// ─── Voice response builder ───────────────────────────────────────────────────

// ─── Contact resolution ──────────────────────────────────────────────────────

export interface GmailContact {
  name: string;
  email: string;
  // Populated by resolveContact: how many distinct messages this contact
  // appeared in for the matched name query. Drives auto-pick — the
  // most-corresponded-with person for a name wins disambiguation,
  // and a "clear winner" (count >= 2 with strictly more than the runner-up)
  // skips the "which one?" question entirely. Optional so older callers
  // / cached entries without it still type-check.
  count?: number;
}

// Filter out relay / notification / automated senders that pretend to be a
// real person (e.g. "Cedric Yansouni via TestFlight" <testflight_no_reply@…>).
// Without this, the contact resolver matches the display name and returns the
// no-reply address as if it were the actual person's email — and Tyto then
// tries to send a real reply to Apple's no-reply mailbox.
function isLikelySystemEmail(email: string, displayName: string): boolean {
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const name = displayName.toLowerCase();

  // Local-part patterns common to automated senders
  if (/^(noreply|no-reply|donotreply|do-not-reply|notification|notifications|alerts?|mailer|mailer-daemon|postmaster|automated|system|news|newsletter|hello|info|support)([._-]|$)/.test(local)) return true;
  if (/_no_reply|_noreply|_donotreply|notifications?$|alerts?$/.test(local)) return true;

  // Display-name "via X" pattern — TestFlight, LinkedIn, Twitter, Slack,
  // GitHub, Quora, Medium, etc. all use this for relay notifications.
  if (/\bvia\s+\w/.test(name)) return true;

  // Notification subdomains
  if (/^(email|notifications?|alerts?|mailer|noreply|no-reply)\./.test(domain)) return true;

  return false;
}

// Search recent messages for any whose From/To contains the given name.
// Returns up to `max` raw message metadata. Uses Gmail's `q` parameter
// which does substring + header search.
async function searchMessages(
  accessToken: string,
  query: string,
  max = 20,
): Promise<{ id: string }[]> {
  const params = new URLSearchParams({ maxResults: String(max), q: query });
  const res = await gmailFetch(`/messages?${params}`, accessToken);
  const data = await res.json();
  return data.messages ?? [];
}

// Resolve a name like "Sarah" to all distinct contacts across the user's FULL
// Gmail history (sent + received) matching it. Uses Gmail's `q` search across
// From and To — no time window, so a contact you exchanged with two years ago
// still resolves. Returns contacts sorted by message frequency descending, so
// matches[0] is the most-corresponded-with person for that name (drives
// auto-pick in the compose flow — Mike Fish flagged that the old 20-result
// cap surfaced random unrelated Sarahs and missed the one he meant).
export async function resolveContact(
  accessToken: string,
  name: string,
): Promise<GmailContact[]> {
  const cleaned = name.trim();
  if (!cleaned) return [];
  // Gmail's search is case-insensitive and matches substrings in From/To.
  const query = `from:${cleaned} OR to:${cleaned}`;
  // Was 20 — too low for common first names; 20 unrelated hits would push the
  // real target out of the window for someone like "Mike" or "Sarah". 100
  // keeps per-call latency reasonable (one ~250-400ms search) while giving
  // frequency ranking enough signal to converge on the right person.
  const messages = await searchMessages(accessToken, query, 100);
  if (messages.length === 0) return [];

  const detailHeaders = ['From', 'To'];
  const headerQuery = detailHeaders.map((h) => `metadataHeaders=${h}`).join('&');

  // Bucket per email: keep the best display name we saw + a count of
  // distinct messages this contact appeared in. Frequency wins ranking.
  type Bucket = { contact: GmailContact; count: number };
  const buckets = new Map<string, Bucket>();
  const lowerQuery = cleaned.toLowerCase();

  await Promise.all(
    messages.map(async (m) => {
      try {
        const res = await gmailFetch(
          `/messages/${m.id}?format=metadata&${headerQuery}`,
          accessToken,
        );
        const data = await res.json();
        const headers: { name: string; value: string }[] = data.payload?.headers ?? [];
        // Same contact appearing in BOTH From and To of one message (group
        // threads) should still count as +1, not +2.
        const seenInMessage = new Set<string>();
        for (const h of headers) {
          if (h.name.toLowerCase() !== 'from' && h.name.toLowerCase() !== 'to') continue;
          for (const part of h.value.split(/[,;]/)) {
            const parsed = parseEmailHeader(part);
            if (!parsed) continue;
            if (isLikelySystemEmail(parsed.email, parsed.name)) continue;
            const localPart = parsed.email.split('@')[0];
            const lowerName = parsed.name.toLowerCase();
            if (lowerName.includes(lowerQuery) || localPart.includes(lowerQuery)) {
              if (seenInMessage.has(parsed.email)) continue;
              seenInMessage.add(parsed.email);
              const existing = buckets.get(parsed.email);
              if (existing) {
                existing.count += 1;
                // Upgrade an empty display name if we now have one.
                if (!existing.contact.name && parsed.name) {
                  existing.contact.name = parsed.name;
                }
              } else {
                buckets.set(parsed.email, {
                  contact: {
                    name: parsed.name || parseFromName(part),
                    email: parsed.email,
                  },
                  count: 1,
                });
              }
            }
          }
        }
      } catch {
        // Skip messages we can't fetch; resolution is best-effort.
      }
    }),
  );

  return Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .map((b) => ({ ...b.contact, count: b.count }));
}

// ─── Voice response builder ───────────────────────────────────────────────────

export function buildReadEmailsResponse(emails: EmailSummary[], totalUnread?: number): string {
  if (emails.length === 0) return "You're all caught up — no unread emails.";

  // Prefer the true unread total when supplied — the emails array is capped at
  // the few we fetch for the readback, so its length under-reports the inbox.
  const count = totalUnread && totalUnread > emails.length ? totalUnread : emails.length;
  const summary = emails
    .slice(0, 3)
    .map((e, i) => {
      const from = parseFromName(e.from);
      const subject = e.subject || 'no subject';
      if (i === 0) return `The latest is from ${from}, about "${subject}", ${e.date}.`;
      return `Then ${from}, "${subject}", ${e.date}.`;
    })
    .join(' ');

  const intro =
    count === 1
      ? 'You have 1 unread email.'
      : `You have ${count} unread email${count > 3 ? `, here are the top 3` : 's'}.`;

  return `${intro} ${summary}`;
}
