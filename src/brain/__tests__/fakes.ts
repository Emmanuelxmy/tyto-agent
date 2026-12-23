import type { AiClient } from '../../ai/client';
import type { MailMessage, MailSummary, MessageRef, Tab } from '../../gmail/api';
import { GmailError } from '../../gmail/api';
import { stripAngleBrackets, type OutgoingMessage } from '../../gmail/mime';
import type { Contact } from '../../gmail/contacts';
import { parseAddress } from '../../gmail/text';
import type { AssistantDeps } from '../assistant';

export const NOW = new Date(2026, 9, 18, 15, 0).getTime();

export interface FakeEmail {
  id: string;
  from: string;
  to?: string;
  cc?: string;
  subject: string;
  body: string;
  minutesAgo: number;
  unread?: boolean;
  replyTo?: string;
  tab?: Tab; // Gmail inbox tab; Primary when left out
  sent?: boolean;
  messageId?: string;
  sendAttemptId?: string;
  attachments?: string[];
  threadId?: string;
}

export function makeMail(emails: FakeEmail[]) {
  const sent: { msg: OutgoingMessage; threadId?: string }[] = [];
  const sentFolder: FakeEmail[] = emails.filter((e) => e.sent);
  const inboxEmails: FakeEmail[] = emails.filter((e) => !e.sent);
  const actions: string[] = [];
  let sendError: Error | null = null;
  let sendImpl: ((msg: OutgoingMessage, threadId?: string) => Promise<void>) | null = null;
  let tabsDown = false;
  const brokenTabs = new Set<Tab>();
  const allEmails = () => [...inboxEmails, ...sentFolder];
  const toMessage = (e: FakeEmail): MailMessage => ({
    id: e.id,
    threadId: e.threadId ?? `t-${e.id}`,
    from: parseAddress(e.from),
    subject: e.subject,
    date: NOW - e.minutesAgo * 60000,
    unread: e.unread ?? true,
    replyTo: e.replyTo ? parseAddress(e.replyTo) : null,
    to: (e.to ?? 'Me <me@example.com>').split(/,(?=[^,]*<)/).map((a) => parseAddress(a.trim())).filter((a): a is NonNullable<typeof a> => !!a),
    ...(e.cc ? { cc: e.cc.split(/,(?=[^,]*<)/).map((a) => parseAddress(a.trim())).filter((a): a is NonNullable<typeof a> => !!a) } : {}),
    messageId: e.messageId ?? `<${e.id}@mail.example.com>`,
    references: '',
    body: e.body,
    ...(e.attachments?.length ? { attachments: e.attachments } : {}),
  });
  const ref = (e: FakeEmail): MessageRef => ({ id: e.id, threadId: e.threadId ?? `t-${e.id}` });
  const threadOf = (id: string) => ref(allEmails().find((e) => e.id === id)!).threadId;
  const isUnread = (e: FakeEmail) => (e.unread ?? true) && !actions.includes(`read:${e.id}`);
  // One per conversation, the newest, as Gmail's list is used in the app.
  const perThread = (list: FakeEmail[]) => list.filter((e, i) => !e.threadId || list.findIndex((o) => o.threadId === e.threadId) === i);
  const page = (found: FakeEmail[], max: number) => { const list = perThread(found); return { refs: list.slice(0, max).map(ref), hasMore: list.length > max }; };
  const mail: AssistantDeps['mail'] = {
    async unread(max = 50) {
      return page(inboxEmails.filter((e) => isUnread(e) && !e.tab), max);
    },
    async unreadInTab(tab, max = 50) {
      if (tabsDown || brokenTabs.has(tab)) throw new GmailError('network', 0);
      return page(inboxEmails.filter((e) => isUnread(e) && e.tab === tab), max);
    },
    async unreadAnywhere(max = 50) {
      return page(inboxEmails.filter(isUnread), max);
    },
    async search(query: string, max = 10) {
      const inSent = /(?:^|\s)in:sent\b/.test(query);
      const fromMatch = query.match(/from:(?:"([^"]+)"|(\S+))/);
      const from = (fromMatch?.[1] ?? fromMatch?.[2])?.toLowerCase();
      const toMatch = query.match(/to:(?:"([^"]+)"|\(([^)]+)\)|(\S+))/);
      const to = (toMatch?.[1] ?? toMatch?.[2] ?? toMatch?.[3])?.toLowerCase();
      const msgIdMatch = query.match(/rfc822msgid:(\S+)/i);
      const rfcMsgId = msgIdMatch ? stripAngleBrackets(msgIdMatch[1]).toLowerCase() : undefined;
      const after = query.match(/(?:^|\s)after:(\d+)/);
      const before = query.match(/(?:^|\s)before:(\d+)/);
      const subject = query.match(/(?:^|\s)subject:(\S+)/)?.[1].toLowerCase();
      const words = query
        .replace(/(?:from|to|rfc822msgid):(?:"[^"]+"|\([^)]+\)|\S+)/gi, '')
        .split(/\s+/)
        .filter((w) => w && !w.startsWith('-') && !w.includes(':'))
        .map((w) => w.toLowerCase());
      const pool = inSent ? sentFolder : inboxEmails;
      const hits = pool.filter((e) => {
        const storedMsgId = stripAngleBrackets(e.messageId ?? `<${e.id}@mail.example.com>`).toLowerCase();
        return (
          (!from || e.from.toLowerCase().includes(from)) &&
          (!after || NOW - e.minutesAgo * 60000 >= Number(after[1]) * 1000) &&
          (!before || NOW - e.minutesAgo * 60000 < Number(before[1]) * 1000) &&
          (!subject || e.subject.toLowerCase().includes(subject)) &&
          (!to || (e.to ?? '').toLowerCase().includes(to)) &&
          (!rfcMsgId || storedMsgId === rfcMsgId) &&
          words.every((w) => `${e.subject} ${e.body}`.toLowerCase().includes(w))
        );
      });
      return perThread(hits).slice(0, max).map(ref);
    },
    async headers(id: string) {
      const e = allEmails().find((item) => item.id === id);
      if (!e) return [];
      return [
        { name: 'Message-ID', value: e.messageId ?? `<${e.id}@mail.example.com>` },
        ...(e.sendAttemptId ? [{ name: 'X-Tyto-Send-Id', value: e.sendAttemptId }] : []),
        { name: 'To', value: e.to ?? 'me@example.com' },
        { name: 'Subject', value: e.subject },
      ];
    },
    async summaries(refs: MessageRef[]): Promise<MailSummary[]> {
      return refs.map((r) => {
        const { body, replyTo, to, messageId, references, attachments, ...summary } = toMessage(allEmails().find((e) => e.id === r.id)!);
        void attachments;
        return summary;
      });
    },
    async message(id: string) {
      return toMessage(allEmails().find((e) => e.id === id)!);
    },
    async send(msg: OutgoingMessage, threadId?: string) {
      if (sendImpl) {
        return sendImpl(msg, threadId);
      }
      if (sendError) {
        const e = sendError;
        sendError = null;
        throw e;
      }
      sent.push({ msg, threadId });
      sentFolder.unshift({
        id: `sent-${sent.length}`,
        from: 'Me <me@example.com>',
        to: msg.to,
        subject: msg.subject,
        body: msg.body,
        minutesAgo: 0,
        unread: false,
        sent: true,
        messageId: msg.clientMessageId,
        sendAttemptId: msg.sendAttemptId,
      });
    },
    async thread(threadId: string): Promise<MailMessage[]> {
      return allEmails().filter((e) => (e.threadId ?? `t-${e.id}`) === threadId).map(toMessage).sort((a, b) => b.date - a.date);
    },
    async markRead(id: string) { actions.push(`read:${id}`); },
    async markUnread(id: string) { actions.push(`unread:${id}`); },
    async star(id: string, on: boolean) { actions.push(`${on ? 'star' : 'unstar'}:${id}`); },
    async archive(threadId: string) { actions.push(`archive:${threadId}`); },
    async unarchive(threadId: string) { actions.push(`unarchive:${threadId}`); },
    // One message at a time. Recorded by its conversation so tests can name it.
    async trash(id: string) { actions.push(`trash:${threadOf(id)}`); },
    async untrash(id: string) { actions.push(`untrash:${threadOf(id)}`); },
  };
  return {
    mail,
    sent,
    sentFolder,
    actions,
    failSendOnce: (e: Error = new Error('network down')) => { sendError = e; },
    onSend: (fn: ((msg: OutgoingMessage, threadId?: string) => Promise<void>) | null) => { sendImpl = fn; },
    recordServerAccepted: (msg: OutgoingMessage, threadId?: string) => {
      sent.push({ msg, threadId });
      sentFolder.unshift({
        id: `sent-${sent.length}`,
        from: 'Me <me@example.com>',
        to: msg.to,
        subject: msg.subject,
        body: msg.body,
        minutesAgo: 0,
        unread: false,
        sent: true,
        messageId: msg.clientMessageId,
        sendAttemptId: msg.sendAttemptId,
      });
    },
    breakTabs: () => { tabsDown = true; },
    breakTab: (tab: Tab) => { brokenTabs.add(tab); },
  };
}

// AI stand-in. By default it's "offline" (returns null) so tests exercise the
// local fallbacks; individual tests override the pieces they need.
export function makeAi(overrides: Partial<AiClient> = {}): AiClient {
  return {
    interpret: async () => null,
    decideOnDraft: async () => null,
    draftEmail: async ({ dictation }) => ({ subject: 'Drafted subject', body: `Polished: ${dictation}` }),
    reviseEmail: async (draft, instruction) => ({ subject: draft.subject, body: `${draft.body} [${instruction}]` }),
    ...overrides,
  };
}

export function makeContacts(people: Record<string, Contact[]>) {
  const remembered: Record<string, Contact> = {};
  return {
    remembered,
    deps: {
      find: async (name: string) => people[name.toLowerCase()] ?? [],
      cached: async (name: string) => remembered[name.toLowerCase()] ?? null,
      remember: async (name: string, c: Contact) => { remembered[name.toLowerCase()] = c; },
    },
  };
}

export function makeDeps(opts: { emails?: FakeEmail[]; ai?: Partial<AiClient>; people?: Record<string, Contact[]>; canModify?: boolean } = {}) {
  const mail = makeMail(opts.emails ?? []);
  const contacts = makeContacts(opts.people ?? {});
  const account = { signedOut: false, wiped: false };
  const voice = { speed: 1 };
  const deps: AssistantDeps = {
    mail: mail.mail,
    ai: makeAi(opts.ai),
    contacts: contacts.deps,
    voice: {
      faster: async () => (voice.speed >= 2 ? null : (voice.speed += 0.25)),
      slower: async () => (voice.speed <= 0.75 ? null : (voice.speed -= 0.25)),
      nextVoice: async () => 'Ava',
    },
    account: {
      canModify: () => opts.canModify ?? true,
      signOut: async () => { account.signedOut = true; },
      deleteEverything: async () => { account.wiped = true; },
      manageSubscription: async () => {},
    },
    now: () => NOW,
  };
  return { deps, mail, contacts, account, voice };
}

export const INBOX: FakeEmail[] = [
  { id: 'a', from: 'Sarah Jones <sarah@example.com>', subject: 'Coffee Thursday?', body: 'Want to grab coffee Thursday at 3?', minutesAgo: 120 },
  { id: 'b', from: '"Lee, Alex" <alex@work.com>', subject: 'Re: Budget', body: 'Approved. Ship it.', minutesAgo: 300 },
  { id: 'c', from: 'Mom <mom@family.net>', subject: 'Dinner', body: 'Call me when you can.\n\nLove, Mom', minutesAgo: 60 * 30 },
];
