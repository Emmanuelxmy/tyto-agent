const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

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
    throw new Error(`Gmail API error ${res.status}: ${text}`);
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

function extractBody(payload: any): string {
  if (payload?.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (payload?.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  return '';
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

function parseFromName(from: string): string {
  // "John Doe <john@example.com>" → "John Doe"
  const match = from.match(/^"?([^"<]+)"?\s*</);
  if (match) return match[1].trim();
  return from.replace(/<.*>/, '').trim() || from;
}

// ─── API calls ───────────────────────────────────────────────────────────────

export async function listEmails(
  accessToken: string,
  filter: 'unread' | 'all' | string = 'unread',
  maxResults = 5,
): Promise<EmailSummary[]> {
  let query = '';
  if (filter === 'unread') query = 'is:unread';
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

  return details.map((msg: any) => {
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

export async function sendEmail(
  accessToken: string,
  params: SendEmailParams,
): Promise<void> {
  const headers = [
    `To: ${params.to}`,
    `Subject: ${params.subject}`,
    'Content-Type: text/plain; charset=utf-8',
    ...(params.replyToMessageId
      ? [`In-Reply-To: ${params.replyToMessageId}`, `References: ${params.replyToMessageId}`]
      : []),
  ].join('\r\n');

  const raw = btoa(unescape(encodeURIComponent(`${headers}\r\n\r\n${params.body}`)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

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
}

// ─── Voice response builder ───────────────────────────────────────────────────

export function buildReadEmailsResponse(emails: EmailSummary[]): string {
  if (emails.length === 0) return "You're all caught up — no unread emails.";

  const count = emails.length;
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
