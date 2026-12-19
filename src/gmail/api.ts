import { expireSession, getAccessToken, RefreshError } from '../auth/google';
import { fetchWithTimeout } from '../lib/timeout';
import { buildRawMessage, OutgoingMessage } from './mime';
import { Address, cleanBody, extractBody, GmailPart, parseAddress, parseAddressList } from './text';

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
}

export interface MailMessage extends MailSummary {
  replyTo: Address | null;
  to: Address[];
  messageId: string;  // RFC 822 Message-ID, for threading replies
  references: string;
  body: string;       // cleaned plain text (quotes + signature removed)
  bulk?: boolean;     // the headers say it's a mailing list or automated mail
}

export type GmailErrorCode = 'signed_out' | 'auth' | 'permission' | 'rate' | 'server' | 'not_found' | 'bad_request' | 'network' | 'unknown';

export class GmailError extends Error {
  constructor(readonly code: GmailErrorCode, readonly status: number, detail = '') {
    super(`Gmail ${code} (${status}) ${detail}`.trim());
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
      case 'network':
        return "I can't reach Gmail. Check your internet connection and try again.";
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
  if (status === 400) return 'bad_request';
  if (status >= 500) return 'server';
  return 'unknown';
}

async function request(path: string, init: RequestInit = {}, retried = false): Promise<any> {
  const token = await getAccessToken({ forceRefresh: retried }).catch((e) => {
    const status = e instanceof RefreshError ? e.status : 0;
    throw new GmailError(status ? 'server' : 'network', status, 'token refresh');
  });
  if (!token) throw new GmailError('signed_out', 0);
  let res: Response;
  try {
    res = await fetchWithTimeout(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch (e) {
    throw new GmailError('network', 0, e instanceof Error ? e.message : '');
  }
  if (res.status === 401 && !retried) return request(path, init, true);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) await expireSession();
    throw new GmailError(codeFor(res.status, body), res.status, body.slice(0, 200));
  }
  return res.status === 204 ? null : res.json().catch(() => null);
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
  };
}

async function listRefs(query: string, max: number): Promise<{ refs: MessageRef[]; hasMore: boolean }> {
  const params = new URLSearchParams({ q: query, maxResults: String(max) });
  const data = await request(`/messages?${params}`);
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
        return toSummary(await request(`/messages/${ref.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&fields=${encodeURIComponent(fields)}`));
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
    const data = await request(`/messages/${id}?format=metadata&${qs}&fields=payload%2Fheaders`);
    return data?.payload?.headers ?? [];
  },

  async message(id: string): Promise<MailMessage> {
    const msg = await request(`/messages/${id}?format=full`);
    const headers: Header[] = msg.payload?.headers ?? [];
    return {
      ...toSummary(msg),
      replyTo: parseAddress(header(headers, 'Reply-To')),
      to: parseAddressList(header(headers, 'To')),
      messageId: header(headers, 'Message-ID') || header(headers, 'Message-Id'),
      references: header(headers, 'References'),
      body: cleanBody(extractBody(msg.payload as GmailPart)),
      bulk: !!header(headers, 'List-Unsubscribe') || !!header(headers, 'List-Id')
        || /^(?:bulk|list|junk)$/i.test(header(headers, 'Precedence'))
        || /^auto-(?:generated|replied)/i.test(header(headers, 'Auto-Submitted')),
    };
  },

  async send(msg: OutgoingMessage, threadId?: string): Promise<void> {
    await request('/messages/send', {
      method: 'POST',
      body: JSON.stringify({ raw: buildRawMessage(msg), ...(threadId ? { threadId } : {}) }),
    });
  },

  async markRead(id: string): Promise<void> {
    await request(`/messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ removeLabelIds: ['UNREAD'] }) });
  },

  async archive(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/modify`, { method: 'POST', body: JSON.stringify({ removeLabelIds: ['INBOX'] }) });
  },

  async unarchive(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: ['INBOX'] }) });
  },

  async trash(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/trash`, { method: 'POST' });
  },

  async untrash(threadId: string): Promise<void> {
    await request(`/threads/${threadId}/untrash`, { method: 'POST' });
  },

  async myAddress(): Promise<string> {
    if (!myAddressCache) {
      const profile = await request('/profile');
      myAddressCache = String(profile?.emailAddress ?? '').toLowerCase();
    }
    return myAddressCache;
  },

  forgetAccount() {
    myAddressCache = null;
  },
};

export type Gmail = typeof gmail;
