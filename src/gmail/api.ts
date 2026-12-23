import { expireSession, getAccessToken, RefreshError, renewAccessTokenNextTime } from '../auth/google';
import { fetchWithTimeout } from '../lib/timeout';
import { buildRawMessage, OutgoingMessage } from './mime';
import { Address, cleanBody, extractAttachments, extractBody, GmailPart, parseAddress, parseAddressList } from './text';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

// Gmail sorts inbox mail into tabs, and labels it that way even for people who
// have the tabs turned off. Tyto reads the main (Primary) inbox first so
// newsletters don't bury real mail, but must always mention the rest: skipping
// it silently is how a tester with unread mail was told "you're all caught up".
// Most useful first: bills, deliveries and appointments land in Updates.
export const TABS = ['updates', 'forums', 'social', 'promotions'] as const;
export type Tab = (typeof TABS)[number];

const UNREAD_ANYWHERE = 'is:unread in:inbox';
export const UNREAD_QUERY = [UNREAD_ANYWHERE, ...TABS.map((t) => `-category:${t}`)].join(' ');

export interface MessageRef {
  id: string;
  threadId: string;
}

export interface MailSummary extends MessageRef {
  from: Address | null;
  subject: string;
  date: number; // epoch ms
  unread: boolean;
  labels?: string[]; // Gmail's own: INBOX, STARRED, UNREAD…
}

export interface MailMessage extends MailSummary {
  replyTo: Address | null;
  to: Address[];
  cc?: Address[];
  messageId: string;  // RFC 822 Message-ID, for threading replies
  references: string;
  body: string;       // cleaned plain text (quotes + signature removed)
  bulk?: boolean;     // the headers say it's a mailing list or automated mail
  attachments?: string[];
}

export type GmailErrorCode = 'signed_out' | 'auth' | 'permission' | 'rate' | 'server' | 'not_found' | 'bad_request' | 'no_gmail' | 'network' | 'in_flight' | 'unknown';

export class GmailError extends Error {
  // Certain that Gmail did not act on the request: it never left the phone, or
  // was turned away at the door.
  readonly notSent: boolean;
  // Turned away for an old token; still signed in, and asking again renews it.
  readonly renewable: boolean;

  constructor(readonly code: GmailErrorCode, readonly status: number, detail = '', known: { notSent?: boolean; renewable?: boolean } = {}) {
    super(`Gmail ${code} (${status}) ${detail}`.trim());
    this.notSent = !!known.notSent;
    this.renewable = !!known.renewable;
  }

  get spoken(): string {
    switch (this.code) {
      case 'signed_out':
      case 'auth':
        return "I've lost access to your Gmail. Tap the screen after this and I'll help you sign in again.";
      case 'permission':
        return "Google didn't give me permission for that. Signing out and back in usually fixes it.";
      case 'rate':
        return 'Gmail asked me to slow down. Give it a few seconds and try again.';
      case 'server':
        return "Gmail isn't responding right now. Try again in a minute.";
      case 'not_found':
        return "I can't find that email anymore. It may have been moved or deleted.";
      case 'bad_request':
        return "Gmail didn't accept that.";
      case 'no_gmail':
        return 'This Google account doesn\'t have Gmail. Say "sign out", then connect the account your email is in.';
      case 'network':
        return "I can't reach Gmail. Check your internet connection and try again.";
      case 'in_flight':
        return "I'm still sending your email. Please wait a moment.";
      default:
        return 'Something went wrong talking to Gmail. Try that again.';
    }
  }
}

function codeFor(status: number, body: string): GmailErrorCode {
  if (status === 401) return 'auth';
  if (status === 403) return /rate|quota/i.test(body) ? 'rate' : 'permission';
  if (status === 429) return 'rate';
  if (status === 404) return 'not_found';
  // Signed in to Google, but there is no mailbox behind the account.
  if (status === 400) return /mail service not enabled/i.test(body) ? 'no_gmail' : 'bad_request';
  if (status >= 500) return 'server';
  return 'unknown';
}

interface RequestOptions {
  allowAuthRetry?: boolean;
  requireJson?: boolean;
}

async function request(path: string, init: RequestInit = {}, retried = false, opts: RequestOptions = {}): Promise<any> {
  const token = await getAccessToken({ forceRefresh: retried }).catch((e) => {
    const status = e instanceof RefreshError ? e.status : 0;
    throw new GmailError(status ? 'server' : 'network', status, 'token refresh', { notSent: true });
  });
  if (!token) throw new GmailError('signed_out', 0, '', { notSent: true });
  let res: Response;
  try {
    res = await fetchWithTimeout(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch (e) {
    throw new GmailError('network', 0, e instanceof Error ? e.message : '');
  }
  if (res.status === 401 && !retried && opts.allowAuthRetry !== false) return request(path, init, true, opts);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    // A send is never repeated, so a 401 there hasn't had a renewed token yet.
    // That alone is no reason to sign them out: renew before the next request.
    const renewable = res.status === 401 && !retried && (await renewAccessTokenNextTime());
    if (res.status === 401 && !renewable) await expireSession();
    throw new GmailError(codeFor(res.status, body), res.status, body.slice(0, 200), { notSent: res.status === 401, renewable });
  }
  if (res.status === 204) {
    if (opts.requireJson) throw new GmailError('network', 204, 'empty response');
    return null;
  }
  if (opts.requireJson) {
    try {
      return await res.json();
    } catch (e) {
      throw new GmailError('network', res.status, e instanceof Error ? e.message : 'invalid response');
    }
  }
  return res.json().catch(() => null);
}

// Run async work over a list with bounded concurrency — firing 50 parallel
// metadata requests trips Gmail's per-user rate limit.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Header = { name: string; value: string };
const header = (headers: Header[], name: string) =>
  headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

function toSummary(msg: any): MailSummary {
  const headers: Header[] = msg.payload?.headers ?? [];
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: parseAddress(header(headers, 'From')),
    subject: header(headers, 'Subject'),
    date: Number(msg.internalDate) || Date.parse(header(headers, 'Date')) || 0,
    unread: (msg.labelIds ?? []).includes('UNREAD'),
    labels: msg.labelIds ?? [],
  };
}

function toMessage(msg: any): MailMessage {
  const headers: Header[] = msg.payload?.headers ?? [];
  const attachments = extractAttachments(msg.payload as GmailPart);
  return {
    ...toSummary(msg),
    replyTo: parseAddress(header(headers, 'Reply-To')),
    to: parseAddressList(header(headers, 'To')),
    cc: parseAddressList(header(headers, 'Cc')),
    messageId: header(headers, 'Message-ID') || header(headers, 'Message-Id'),
    references: header(headers, 'References'),
    body: cleanBody(extractBody(msg.payload as GmailPart), /^\s*(?:fwd?|tr|wg)\s*:/i.test(header(headers, 'Subject'))),
    bulk: !!header(headers, 'List-Unsubscribe') || !!header(headers, 'List-Id')
      || /^(?:bulk|list|junk)$/i.test(header(headers, 'Precedence'))
      || /^auto-(?:generated|replied)/i.test(header(headers, 'Auto-Submitted')),
    ...(attachments.length ? { attachments } : {}),
  };
}

async function listRefs(query: string, max: number): Promise<{ refs: MessageRef[]; hasMore: boolean }> {
  const params = new URLSearchParams({ q: query, maxResults: String(max) });
  // An unreadable answer must be an error: treated as an empty list it would
  // become "you're all caught up".
  const data = await request(`/messages?${params}`, {}, false, { requireJson: true });
  if (!data || typeof data !== 'object') throw new GmailError('network', 0, 'unreadable list');
  const seen = new Set<string>();
  const refs: MessageRef[] = [];
  // Several unread messages in one conversation should be one item in the list.
  for (const m of data?.messages ?? []) {
    if (seen.has(m.threadId)) continue;
    seen.add(m.threadId);
    refs.push({ id: m.id, threadId: m.threadId });
  }
  return { refs, hasMore: !!data?.nextPageToken };
}

let myAddressCache: string | null = null;
let accountEpoch = 0;
let sendInFlight = false;

export const gmail = {
  unread(max = 50) {
    return listRefs(UNREAD_QUERY, max);
  },

  unreadInTab(tab: Tab, max = 50) {
    return listRefs(`${UNREAD_ANYWHERE} category:${tab}`, max);
  },

  // Every tab at once: the final check before saying there's nothing new.
  unreadAnywhere(max = 50) {
    return listRefs(UNREAD_ANYWHERE, max);
  },

  async search(query: string, max = 10): Promise<MessageRef[]> {
    return (await listRefs(query, max)).refs;
  },

  async summaries(refs: MessageRef[]): Promise<MailSummary[]> {
    const fields = 'id,threadId,labelIds,internalDate,payload/headers';
    const found = await mapLimit(refs, 5, async (ref) => {
      try {
        return toSummary(await request(`/messages/${ref.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&fields=${encodeURIComponent(fields)}`, {}, false, { requireJson: true }));
      } catch (e) {
        // Deleted on another device since the list was loaded: skip just that one.
        if (e instanceof GmailError && e.code === 'not_found') return null;
        throw e;
      }
    });
    return found.filter((s): s is MailSummary => s !== null);
  },

  async headers(id: string, names: string[]): Promise<Header[]> {
    const qs = names.map((n) => `metadataHeaders=${n}`).join('&');
    const data = await request(`/messages/${id}?format=metadata&${qs}&fields=payload%2Fheaders`, {}, false, { requireJson: true });
    return data?.payload?.headers ?? [];
  },

  // Every message in a conversation, newest first.
  async thread(threadId: string): Promise<MailMessage[]> {
    const data = await request(`/threads/${threadId}?format=full`, {}, false, { requireJson: true });
    const found: MailMessage[] = (Array.isArray(data?.messages) ? data.messages : []).map(toMessage);
    return found.sort((a, b) => b.date - a.date);
  },

  async message(id: string): Promise<MailMessage> {
    return toMessage(await request(`/messages/${id}?format=full`, {}, false, { requireJson: true }));
  },

  async send(msg: OutgoingMessage, threadId?: string): Promise<void> {
    if (sendInFlight) {
      throw new GmailError('in_flight', 0, 'send already in progress');
    }
    sendInFlight = true;
    try {
      const data = await request(
        '/messages/send',
        {
          method: 'POST',
          body: JSON.stringify({ raw: buildRawMessage(msg), ...(threadId ? { threadId } : {}) }),
        },
        false,
        { allowAuthRetry: false, requireJson: true },
      );
      if (!data || typeof data.id !== 'string' || !data.id.trim()) {
        throw new GmailError('network', 0, 'unconfirmed send response');
      }
    } finally {
      sendInFlight = false;
    }
  },

  async markRead(id: string): Promise<void> {
    await request(`/messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ removeLabelIds: ['UNREAD'] }) });
  },

  async markUnread(id: string): Promise<void> {
    await request(`/messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: ['UNREAD'] }) });
  },

  async star(id: string, on: boolean): Promise<void> {
    await request(`/messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ [on ? 'addLabelIds' : 'removeLabelIds']: ['STARRED'] }) });
  },

  async archive(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/modify`, { method: 'POST', body: JSON.stringify({ removeLabelIds: ['INBOX'] }) });
  },

  async unarchive(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: ['INBOX'] }) });
  },

  // The one email they heard named, not the rest of its conversation.
  async trash(id: string): Promise<void> {
    await request(`/messages/${id}/trash`, { method: 'POST' });
  },

  async untrash(id: string): Promise<void> {
    await request(`/messages/${id}/untrash`, { method: 'POST' });
  },

  async myAddress(): Promise<string> {
    if (myAddressCache) return myAddressCache;
    const account = accountEpoch;
    const profile = await request('/profile');
    const address = String(profile?.emailAddress ?? '').toLowerCase();
    // The account changed while Google was answering: not theirs to keep.
    if (account !== accountEpoch) return '';
    myAddressCache = address;
    return address;
  },

  forgetAccount() {
    accountEpoch += 1;
    myAddressCache = null;
  },
};

export type Gmail = typeof gmail;
