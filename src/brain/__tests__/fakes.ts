import type { AiClient } from '../../ai/client';
import type { MailMessage, MailSummary, MessageRef, Tab } from '../../gmail/api';
import { GmailError } from '../../gmail/api';
import type { OutgoingMessage } from '../../gmail/mime';
import type { Contact } from '../../gmail/contacts';
import { parseAddress } from '../../gmail/text';
import type { AssistantDeps } from '../assistant';

export const NOW = new Date(2026, 9, 18, 15, 0).getTime();

export interface FakeEmail {
  id: string;
  from: string;
  subject: string;
  body: string;
  minutesAgo: number;
  unread?: boolean;
  replyTo?: string;
  tab?: Tab; // Gmail inbox tab; Primary when left out
}

export function makeMail(emails: FakeEmail[]) {
  const sent: { msg: OutgoingMessage; threadId?: string }[] = [];
  const actions: string[] = [];
  let sendError: Error | null = null;
  let tabsDown = false;
  const toMessage = (e: FakeEmail): MailMessage => ({
    id: e.id,
    threadId: `t-${e.id}`,
    from: parseAddress(e.from),
    subject: e.subject,
    date: NOW - e.minutesAgo * 60000,
    unread: e.unread ?? true,
    replyTo: e.replyTo ? parseAddress(e.replyTo) : null,
    to: [{ name: 'Me', email: 'me@example.com' }],
    messageId: `<${e.id}@mail.example.com>`,
    references: '',
    body: e.body,
  });
  const ref = (e: FakeEmail): MessageRef => ({ id: e.id, threadId: `t-${e.id}` });
  const isUnread = (e: FakeEmail) => (e.unread ?? true) && !actions.includes(`read:${e.id}`);
  const page = (list: FakeEmail[], max: number) => ({ refs: list.slice(0, max).map(ref), hasMore: list.length > max });
  const mail: AssistantDeps['mail'] = {
    async unread(max = 50) {
      return page(emails.filter((e) => isUnread(e) && !e.tab), max);
    },
    async unreadInTab(tab, max = 50) {
      if (tabsDown) throw new GmailError('network', 0);
      return page(emails.filter((e) => isUnread(e) && e.tab === tab), max);
    },
    async unreadAnywhere(max = 50) {
      return page(emails.filter(isUnread), max);
    },
    async search(query: string, max = 10) {
      const m = query.match(/from:(?:"([^"]+)"|(\S+))/);
      const from = (m?.[1] ?? m?.[2])?.toLowerCase();
      const words = query
        .replace(/from:(?:"[^"]+"|\S+)/, '')
        .split(/\s+/)
        .filter((w) => w && !w.startsWith('-') && !w.includes(':'))
        .map((w) => w.toLowerCase());
      const hits = emails.filter((e) =>
        (!from || e.from.toLowerCase().includes(from)) &&
        words.every((w) => `${e.subject} ${e.body}`.toLowerCase().includes(w)));
      return hits.slice(0, max).map(ref);
    },
    async summaries(refs: MessageRef[]): Promise<MailSummary[]> {
      return refs.map((r) => {
        const { body, replyTo, to, messageId, references, ...summary } = toMessage(emails.find((e) => e.id === r.id)!);
        return summary;
      });
    },
    async message(id: string) {
      return toMessage(emails.find((e) => e.id === id)!);
    },
    async send(msg: OutgoingMessage, threadId?: string) {
      if (sendError) {
        const e = sendError;
        sendError = null;
        throw e;
      }
      sent.push({ msg, threadId });
    },
    async markRead(id: string) { actions.push(`read:${id}`); },
    async archive(threadId: string) { actions.push(`archive:${threadId}`); },
    async unarchive(threadId: string) { actions.push(`unarchive:${threadId}`); },
    async trash(threadId: string) { actions.push(`trash:${threadId}`); },
    async untrash(threadId: string) { actions.push(`untrash:${threadId}`); },
  };
  return { mail, sent, actions, failSendOnce: (e: Error = new Error('network down')) => { sendError = e; }, breakTabs: () => { tabsDown = true; } };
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
