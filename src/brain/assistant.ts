import type { AiClient } from '../ai/client';
import { PAYWALL_ENABLED } from '../billing/subscription';
import type { Gmail, MailMessage, MailSummary, MessageRef, Tab } from '../gmail/api';
import { GmailError, TABS } from '../gmail/api';
import { shortSubject, splitSentences, spokenName, spokenTime, toSpeakable } from '../gmail/text';
import { Command, matchCommand } from './commands';
import { Composer, ContactsDeps, ReadyDraft } from './compose';
import type { Turn } from './types';

export interface AssistantDeps {
  mail: Pick<Gmail, 'unread' | 'unreadInTab' | 'unreadAnywhere' | 'search' | 'summaries' | 'message' | 'send' | 'markRead' | 'archive' | 'unarchive' | 'trash' | 'untrash'>;
  ai: AiClient;
  contacts: ContactsDeps;
  voice: {
    faster(): Promise<number | null>;
    slower(): Promise<number | null>;
    nextVoice(): Promise<string | null>;
  };
  account: {
    canModify(): boolean;
    signOut(): Promise<void>;
    deleteEverything(): Promise<void>;
    manageSubscription(): Promise<void>;
  };
  now?: () => number;
}

const PAGE_SIZE = 5;
// Roughly two minutes of speech per part, so a long newsletter doesn't trap
// anyone in a ten-minute monologue.
const READ_PART_CHARS = 2600;

type Expectation = 'read_first' | 'read_tabs' | 'keep_reading' | 'delete_data' | 'check_inbox' | null;

interface TabUnread {
  tab: Tab;
  refs: MessageRef[];
  hasMore: boolean;
}

const TAB_NAME: Record<Tab, string> = { updates: 'Updates', forums: 'Forums', social: 'Social', promotions: 'Promotions' };

// Past the first page the exact number isn't known, and "more than 48" sounds
// like it is.
const countOf = (n: number, hasMore: boolean) => (hasMore ? `more than ${n > 10 ? Math.floor(n / 10) * 10 : n}` : String(n));

// "2 in Updates, 1 in Social and more than 50 in Promotions"
function describeTabs(tabs: TabUnread[], noun = ''): string {
  const items = tabs.map(({ tab, refs, hasMore }, i) => {
    const label = i === 0 && noun ? ` ${noun}${refs.length === 1 ? '' : 's'}` : '';
    return `${countOf(refs.length, hasMore)}${label} in ${TAB_NAME[tab]}`;
  });
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];
}

const isSingle = (tabs: TabUnread[]) => tabs.length === 1 && tabs[0].refs.length === 1 && !tabs[0].hasMore;

// Which local matches are trusted outright. Anything carrying free-form
// content (a message to send, a person described in words) goes to the AI.
function isConfident(cmd: Command): boolean {
  switch (cmd.kind) {
    case 'compose':
    case 'reply':
      return !cmd.body;
    case 'find':
      return !cmd.sender || cmd.sender.split(' ').length <= 3;
    default:
      return true;
  }
}

export class Assistant {
  readonly composer: Composer;
  private lastSaid = '';
  private expect: Expectation = null;

  // The list from the last "check my email" or search.
  private list: MessageRef[] = [];
  private listKind: 'unread' | 'search' = 'unread';
  private listHasMore = false;
  private listPlace = ''; // " in Updates": where the unread list came from, when it isn't the whole inbox
  private heardTabs = new Set<Tab>(); // tabs already listed since the last "check my email"
  private summaries = new Map<string, MailSummary>();
  private listedUpTo = 0;

  // The email being read.
  private open: MailMessage | null = null;
  private openIndex = -1; // position in `list`, or -1 if opened some other way
  private parts: string[] = [];
  private partIndex = 0;

  private lastAction: { kind: 'archive' | 'trash'; threadId: string } | null = null;
  private hintsGiven = 0;
  private conversations = 0;

  constructor(private deps: AssistantDeps) {
    this.composer = new Composer(deps.contacts, deps.ai);
  }

  private get now() {
    return this.deps.now?.() ?? Date.now();
  }

  // ─── Conversation hooks ────────────────────────────────────────────────────

  opener(): Turn {
    this.conversations += 1;
    const resume = this.composer.resumePrompt();
    if (resume) return this.remember(resume);
    if (this.conversations === 1) return this.remember({ say: "Hi. What would you like to do? You can say 'check my email'." });
    // After the first time, the chime alone says "go ahead".
    return { say: '' };
  }

  onSilence(count: number): Turn {
    if (count >= 2) {
      return {
        say: this.composer.active
          ? "I'll stop listening for now and keep your draft. Tap the screen when you're ready."
          : "I'll stop listening for now. Tap the screen when you need me.",
        then: 'end',
      };
    }
    if (this.composer.active) {
      const resume = this.composer.resumePrompt();
      return this.remember(resume ? { ...resume, say: `Take your time. ${resume.say}` } : { say: 'Take your time.' });
    }
    return this.remember({ say: "I'm still here. What would you like to do?" });
  }

  // What the AI needs to know to make sense of a follow-up. Deliberately
  // generic: no senders, subjects or email text ever leave the phone.
  situation(): string {
    const parts: string[] = [];
    if (this.list.length) {
      const what = this.listKind === 'unread' ? 'unread emails' : 'search results';
      parts.push(`Tyto has read out a list of ${what} (1 to ${this.listedUpTo} of ${this.list.length}${this.listHasMore ? '+' : ''}).`);
    }
    if (this.open) {
      const where = this.openIndex >= 0 ? `Email number ${this.openIndex + 1} in the list` : 'An email';
      parts.push(`${where} is open and has been read aloud${this.parts.length > 1 ? ` (part ${this.partIndex + 1} of ${this.parts.length})` : ''}.`);
    }
    const draft = this.composer.describe();
    if (draft) parts.push(draft);
    return parts.join(' ') || 'Nothing is open.';
  }

  private static ASKED: Record<Exclude<Expectation, null>, string> = {
    read_first: 'Tyto asked whether to read the first email in the list (or the next one).',
    read_tabs: 'Tyto asked whether to read the unread emails in the other inbox tabs.',
    keep_reading: 'Tyto asked whether to keep reading the rest of a long email.',
    delete_data: 'Tyto asked the user to confirm erasing all of their Tyto data.',
    check_inbox: 'Tyto asked whether to check their email.',
  };

  async handle(text: string): Promise<Turn> {
    try {
      return this.remember(await this.route(text));
    } catch (e) {
      if (e instanceof GmailError) {
        return this.remember({ say: e.spoken, then: e.code === 'signed_out' || e.code === 'auth' ? 'end' : 'listen' });
      }
      console.warn('[assistant]', e);
      return this.remember({ say: 'Sorry, something went wrong on my end. Try that again.' });
    }
  }

  private remember(turn: Turn): Turn {
    if (turn.say) this.lastSaid = turn.say;
    return turn;
  }

  // ─── Routing ───────────────────────────────────────────────────────────────

  private async route(text: string): Promise<Turn> {
    if (this.composer.active) {
      const outcome = await this.composer.handle(text);
      return 'send' in outcome ? this.send(outcome.send) : outcome.turn;
    }

    const expected = this.expect;
    this.expect = null;
    const local = matchCommand(text);
    if (local && isConfident(local)) return this.run(local, expected);

    const asked = expected ? Assistant.ASKED[expected] : '';
    const ai = await this.deps.ai.interpret(text, asked, this.situation());
    if (ai) {
      if (ai.say && ai.command.kind === 'unknown') return { say: ai.say };
      return this.run(ai.command, expected);
    }
    // AI unreachable: fall back to the local match even if it wasn't sure.
    return this.run(local ?? { kind: 'unknown' }, expected);
  }

  private async run(cmd: Command, expected: Expectation): Promise<Turn> {
    // "Want me to read them?" — "next", "more" and "read them" all mean yes.
    if (expected === 'read_tabs' && ['next', 'continue', 'open_current'].includes(cmd.kind)) return this.checkTabs();
    switch (cmd.kind) {
      case 'check_inbox': return this.checkInbox();
      case 'check_tabs': return this.checkTabs(cmd.tab);
      case 'continue': return this.continue();
      case 'open': return this.openAt(cmd.index);
      case 'find': return this.find(cmd.sender, cmd.about);
      case 'open_latest': return this.openLatest();
      case 'open_current':
        if (this.open) return this.readOpen(0);
        return this.list.length ? this.openAt(0) : this.checkInbox();
      case 'next': return this.next();
      case 'previous': return this.previous();
      case 'reread':
        return this.open ? this.readOpen(0) : { say: "There's no email open. Say 'check my email' to hear what's new." };
      case 'reply': return this.reply(cmd.to, cmd.body);
      case 'compose': return this.composer.start({ to: cmd.to, message: cmd.body });
      case 'archive': return this.archiveOrTrash('archive');
      case 'trash': return this.archiveOrTrash('trash');
      case 'undo': return this.undo();
      case 'repeat': return { say: this.lastSaid || "I haven't said anything yet." };
      case 'help': return this.help();
      case 'faster': {
        const speed = await this.deps.voice.faster();
        return { say: speed === null ? "That's as fast as I go." : 'Okay, is this better?' };
      }
      case 'slower': {
        const speed = await this.deps.voice.slower();
        return { say: speed === null ? "That's as slow as I go." : 'Okay, is this better?' };
      }
      case 'change_voice': {
        const name = await this.deps.voice.nextVoice();
        return {
          say: name
            ? `Hi, I'm ${name}. Say "change voice" again to hear another one.`
            : 'This iPhone only has one English voice installed. You can download better ones in Settings, under Accessibility, Spoken Content, Voices.',
        };
      }
      case 'sign_out':
        return {
          say: "Okay, I've signed you out of Gmail. Your email isn't affected. You can sign back in from the next screen.",
          then: 'end',
          after: () => this.deps.account.signOut(),
        };
      case 'delete_data':
        this.expect = 'delete_data';
        return { say: "This signs you out and erases everything Tyto keeps on this phone: your sign-in, your settings, and the names it remembers. Your emails aren't touched. Should I go ahead?" };
      case 'subscription':
        if (!PAYWALL_ENABLED) {
          return { say: "Tyto is currently free, so there's no subscription to manage. Anything else?" };
        }
        return {
          say: "I'll open your subscription settings. You can cancel or change your plan there.",
          then: 'end',
          after: () => this.deps.account.manageSubscription(),
        };
      case 'privacy':
        return { say: "Your email never leaves this phone. Tyto reads it only when you ask, and sends only after you say send. To understand you and tidy up what you dictate, only your own words go to Anthropic's Claude, which doesn't train on them. Nothing is sold or shared. Say 'delete my data' anytime to erase what Tyto keeps here." };
      case 'yes': return this.yes(expected);
      case 'no':
        if (expected === 'delete_data') return { say: 'Okay, nothing was deleted. What next?' };
        return { say: 'Okay. Anything else?' };
      case 'thanks': return { say: "You're welcome. Anything else?" };
      case 'goodbye': return { say: 'Okay, talk soon.', then: 'end' };
      case 'greeting':
        this.expect = 'check_inbox';
        return { say: 'Hi! Want me to check your email?' };
      case 'unknown':
      default:
        return { say: "Sorry, I didn't get that. You can say 'check my email', 'email' and someone's name, or 'help'." };
    }
  }

  private yes(expected: Expectation): Promise<Turn> | Turn {
    switch (expected) {
      case 'read_first': return this.openAt(this.openIndex >= 0 ? this.openIndex + 1 : 0);
      case 'read_tabs': return this.checkTabs();
      case 'keep_reading': return this.continue();
      case 'check_inbox': return this.checkInbox();
      case 'delete_data':
        return {
          say: "Done. I've signed you out and erased everything Tyto stored on this phone.",
          then: 'end',
          after: () => this.deps.account.deleteEverything(),
        };
      default:
        return { say: 'What would you like to do?' };
    }
  }

  private help(): Turn {
    if (this.open) {
      return { say: `You can say "reply", "next", "previous", "read it again", "archive", or "delete". Say "check my email" to go back to the list, or "goodbye" when you're done.` };
    }
    if (this.list.length) {
      return { say: `Say a number to hear that email, like "number two", or say "more" to hear the next ones. Say "other tabs" for Updates, Social, Forums and Promotions. You can also say "email" and a name to write a new message.` };
    }
    return { say: `Here's what I can do. Say "check my email" to hear what's new. Say "read the email from" and a name. Say "email" and a name to write a message, and I'll read it back before sending. Say "faster", "slower", or "change voice" to change how I sound, and "goodbye" when you're done.` };
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  // Main inbox first, but never "all caught up" while any inbox mail is
  // unread: what's waiting in Gmail's other tabs is always mentioned.
  private async checkInbox(): Promise<Turn> {
    this.heardTabs.clear();
    let tabsError: unknown = null;
    const [main, tabs] = await Promise.all([
      this.deps.mail.unread(50),
      this.unreadTabs().catch((e) => { tabsError = e; return [] as TabUnread[]; }),
    ]);
    if (main.refs.length) {
      const split = tabs.length > 0 || tabsError !== null;
      const where = split ? ' in your main inbox' : '';
      this.setList('unread', main.refs, main.hasMore, where);
      return this.listPage(this.countLine(main, `${where}${tabs.length ? `, plus ${describeTabs(tabs)}` : ''}`));
    }
    this.setList('unread', [], false);
    if (tabsError) throw tabsError;
    if (tabs.length) {
      this.expect = 'read_tabs';
      const pickOne = tabs.length > 1 ? ` Or say just one, like "${TAB_NAME[tabs[0].tab]}".` : '';
      return { say: `Nothing new in your main inbox, but you have ${describeTabs(tabs, 'unread email')}. Want me to read ${isSingle(tabs) ? 'it' : 'them'}?${pickOne}` };
    }
    // Last look, in case something is unread that Gmail filed under no tab.
    const rest = await this.deps.mail.unreadAnywhere(50);
    if (!rest.refs.length) return { say: "You're all caught up. No unread email." };
    this.setList('unread', rest.refs, rest.hasMore);
    return this.listPage(this.countLine(rest, ''));
  }

  private countLine({ refs, hasMore }: { refs: MessageRef[]; hasMore: boolean }, where: string): string {
    if (refs.length === 1 && !hasMore) return `You have one unread email${where}.`;
    return `You have ${countOf(refs.length, hasMore)} unread emails${where}.`;
  }

  private setList(kind: 'unread' | 'search', refs: MessageRef[], hasMore: boolean, place = '') {
    this.list = refs;
    this.listKind = kind;
    this.listHasMore = hasMore;
    this.listPlace = place;
    this.summaries.clear();
    this.listedUpTo = 0;
    this.openIndex = -1;
  }

  // Unread mail in the tabs not listed yet; tabs with none are left out.
  private async unreadTabs(): Promise<TabUnread[]> {
    const tabs = TABS.filter((t) => !this.heardTabs.has(t));
    const found = await Promise.all(tabs.map(async (tab) => ({ tab, ...(await this.deps.mail.unreadInTab(tab, 50)) })));
    return found.filter((t) => t.refs.length > 0);
  }

  // One tab by name, or everything in the tabs not listed yet.
  private async checkTabs(tab?: Tab): Promise<Turn> {
    if (tab) {
      const found = await this.deps.mail.unreadInTab(tab, 50);
      const place = ` in ${TAB_NAME[tab]}`;
      if (!found.refs.length) return { say: `No unread email${place}.` };
      this.heardTabs.add(tab);
      this.setList('unread', found.refs, found.hasMore, place);
      return this.listPage(this.countLine(found, place));
    }
    const tabs = await this.unreadTabs();
    if (!tabs.length) return { say: 'No more unread email in your other tabs.' };
    tabs.forEach((t) => this.heardTabs.add(t.tab));
    this.setList('unread', tabs.flatMap((t) => t.refs), tabs.some((t) => t.hasMore), ' in your other tabs');
    return this.listPage('From your other tabs:');
  }

  // The unread list ran out. Say so, and offer whatever other tabs still hold.
  private async endOfList(): Promise<Turn> {
    const done = this.listHasMore
      ? "That's the last one I loaded. Say 'check my email' to get the rest."
      : `That was the last unread email${this.listPlace}.`;
    let tabs: TabUnread[];
    try {
      tabs = await this.unreadTabs();
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth')) throw e;
      return { say: `${done} I couldn't check your other tabs just now.` };
    }
    if (!tabs.length) return { say: done };
    this.expect = 'read_tabs';
    return { say: `${done} You also have ${describeTabs(tabs)}. Want me to read ${isSingle(tabs) ? 'it' : 'them'}?` };
  }

  private async listPage(intro: string): Promise<Turn> {
    const start = this.listedUpTo;
    const page = this.list.slice(start, start + PAGE_SIZE);
    const fetched = await this.deps.mail.summaries(page.filter((r) => !this.summaries.has(r.id)));
    fetched.forEach((s) => this.summaries.set(s.id, s));
    const lines = page.map((ref, i) => {
      const s = this.summaries.get(ref.id);
      if (!s) return `${start + i + 1}, an email I couldn't load.`;
      return `${start + i + 1}, ${spokenName(s.from)}: ${shortSubject(s.subject)}, ${spokenTime(s.date, this.now)}.`;
    });
    this.listedUpTo = start + page.length;
    const remaining = this.list.length - this.listedUpTo;
    const more = remaining > 0 ? `, or "more" for the next ${Math.min(PAGE_SIZE, remaining)}` : '';
    let tail: string;
    if (start === 0) {
      this.expect = 'read_first';
      tail = this.list.length === 1 ? 'Want me to read it?' : `Want me to read the first one? Or say a number${more}.`;
    } else {
      tail = `Say a number to hear one${more}.`;
    }
    return { say: `${intro} ${lines.join(' ')} ${tail}`.trim() };
  }

  private async continue(): Promise<Turn> {
    if (this.open && this.partIndex < this.parts.length - 1) return this.readOpen(this.partIndex + 1);
    if (this.list.length && this.listedUpTo < this.list.length) return this.listPage('');
    if (this.open && this.openIndex >= 0 && this.openIndex < this.list.length - 1) return this.next();
    if (!this.list.length) return { say: "Say 'check my email' to hear what's new." };
    return this.listKind === 'unread' ? this.endOfList() : { say: "That's everything in the list." };
  }

  private async openAt(index: number): Promise<Turn> {
    if (!this.list.length) {
      // "Number three" without a list: check the inbox first, then open it.
      const listed = await this.checkInbox();
      if (!this.list.length) return listed;
    }
    if (index < 0) return { say: "That's the first one." };
    if (index >= this.list.length) {
      return { say: this.list.length === 1 ? 'There is only one email in the list.' : `There are only ${this.list.length} in the list.` };
    }
    return this.openMessage(this.list[index], index);
  }

  private async openMessage(ref: MessageRef, index: number): Promise<Turn> {
    const message = await this.deps.mail.message(ref.id);
    this.open = message;
    this.openIndex = index;
    const body = toSpeakable(message.body) || 'This email has no text I can read. It may be just pictures.';
    this.parts = this.splitParts(body);
    if (message.unread && this.deps.account.canModify()) {
      this.deps.mail.markRead(message.id).catch(() => {});
    }
    return this.readOpen(0);
  }

  private splitParts(body: string): string[] {
    const sentences = splitSentences(body, 400);
    const parts: string[] = [];
    let current = '';
    for (const s of sentences) {
      if (current && current.length + s.length > READ_PART_CHARS) {
        parts.push(current);
        current = s;
      } else {
        current = current ? `${current} ${s}` : s;
      }
    }
    if (current) parts.push(current);
    return parts.length ? parts : [body];
  }

  private readOpen(part: number): Turn {
    const m = this.open!;
    this.partIndex = part;
    const header = part === 0
      ? `From ${spokenName(m.from)}, ${spokenTime(m.date, this.now)}. Subject: ${shortSubject(m.subject, 20)}. `
      : '';
    const isLast = part >= this.parts.length - 1;
    let tail = '';
    if (!isLast) {
      this.expect = 'keep_reading';
      tail = ' That\'s part of a long email. Want me to keep going?';
    } else if (this.hintsGiven < 2) {
      this.hintsGiven += 1;
      tail = this.openIndex >= 0 && this.openIndex < this.list.length - 1
        ? ' You can say reply, archive, or next.'
        : ' You can say reply or archive.';
    }
    return { say: `${header}${this.parts[part]}${tail}` };
  }

  private async next(): Promise<Turn> {
    if (!this.open || this.openIndex < 0) {
      if (this.list.length) return this.openAt(this.openIndex >= 0 ? this.openIndex + 1 : 0);
      return this.checkInbox();
    }
    if (this.openIndex >= this.list.length - 1) {
      if (this.listKind === 'search') return { say: "That was the last one I found." };
      return this.endOfList();
    }
    return this.openAt(this.openIndex + 1);
  }

  private async previous(): Promise<Turn> {
    if (!this.open || this.openIndex <= 0) return { say: this.list.length ? "That's the first one." : "There's nothing before this." };
    return this.openAt(this.openIndex - 1);
  }

  // "The email from Sarah" opens her latest. Anything with a topic ("emails
  // from Sarah about dinner", "the lease") searches all mail and reads the
  // matches out as a numbered list — or opens the one match directly.
  private async find(sender?: string, about?: string): Promise<Turn> {
    const from = sender ? `from:${/\s/.test(sender) ? `"${sender}"` : sender}` : '';
    const query = [from, about ?? '', '{in:inbox -in:sent} -in:chats'].filter(Boolean).join(' ');
    const describe = [about ? `about ${about}` : '', sender ? `from ${sender}` : ''].filter(Boolean).join(' ');
    if (!about) {
      const [ref] = await this.deps.mail.search(query, 1);
      if (!ref) return { say: `I couldn't find any email ${describe}.` };
      return this.openMessage(ref, this.list.findIndex((r) => r.threadId === ref.threadId));
    }
    const refs = await this.deps.mail.search(query, 20);
    if (!refs.length) return { say: `I couldn't find any email ${describe}.` };
    if (refs.length === 1) return this.openMessage(refs[0], -1);
    this.setList('search', refs, refs.length >= 20);
    const count = this.listHasMore ? 'at least 20' : String(refs.length);
    return this.listPage(`I found ${count} emails ${describe}, newest first.`);
  }

  private async openLatest(): Promise<Turn> {
    const [ref] = await this.deps.mail.search('in:inbox', 1);
    if (!ref) return { say: 'Your inbox is empty.' };
    return this.openMessage(ref, this.list.findIndex((r) => r.threadId === ref.threadId));
  }

  // ─── Acting ────────────────────────────────────────────────────────────────

  private async reply(to?: string, body?: string): Promise<Turn> {
    if (to) {
      const [ref] = await this.deps.mail.search(`from:${/\s/.test(to) ? `"${to}"` : to} -in:sent`, 1);
      if (ref) return this.composer.start({ replyTo: await this.deps.mail.message(ref.id), message: body });
      return this.composer.start({ to, message: body });
    }
    if (!this.open) {
      return { say: "Open an email first, then say reply. Or say 'email' and a name to write a new one." };
    }
    return this.composer.start({ replyTo: this.open, message: body });
  }

  private async send(draft: ReadyDraft): Promise<Turn> {
    try {
      await this.deps.mail.send(
        {
          to: draft.to,
          subject: draft.subject,
          body: draft.body,
          inReplyTo: draft.reply?.messageId,
          references: draft.reply?.references,
        },
        draft.reply?.threadId,
      );
    } catch (e) {
      this.composer.restore(draft);
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth')) {
        return { say: `${e.spoken} I've kept your draft.`, then: 'end' };
      }
      // The request may have reached Gmail before the connection dropped; say
      // so, rather than let someone send the same email twice unknowingly.
      if (e instanceof GmailError && e.code === 'network') {
        return { say: `The connection dropped while I was sending, so I can't tell if it went out. I've kept your draft. Say "send" to send it again, or "cancel".` };
      }
      const why = e instanceof GmailError ? e.spoken : "That didn't go through.";
      return { say: `${why} Your draft is safe. Say "send" to try again, or "cancel".` };
    }
    return { say: draft.reply ? `Sent your reply to ${draft.toName}.` : `Sent to ${draft.toName}.` };
  }

  private async archiveOrTrash(kind: 'archive' | 'trash'): Promise<Turn> {
    if (!this.open) return { say: `Open an email first, then say ${kind === 'archive' ? 'archive' : 'delete'}.` };
    if (!this.deps.account.canModify()) {
      return { say: "I don't have permission to change your inbox yet. Say 'sign out', then sign back in and allow Tyto to manage your email." };
    }
    const { threadId } = this.open;
    if (kind === 'archive') await this.deps.mail.archive(threadId);
    else await this.deps.mail.trash(threadId);
    this.lastAction = { kind, threadId };
    const done = kind === 'archive' ? 'Archived.' : 'Moved to the trash.';
    const hasNext = this.openIndex >= 0 && this.openIndex < this.list.length - 1;
    if (hasNext) this.expect = 'read_first';
    return { say: `${done}${hasNext ? ' Want to hear the next one?' : ''} Say undo if that was a mistake.` };
  }

  private async undo(): Promise<Turn> {
    const action = this.lastAction;
    if (!action) return { say: "There's nothing to undo." };
    if (action.kind === 'archive') await this.deps.mail.unarchive(action.threadId);
    else await this.deps.mail.untrash(action.threadId);
    this.lastAction = null;
    return { say: "Okay, it's back in your inbox." };
  }

  // For the recognizer: words it should expect next.
  hints(): string[] {
    const names = new Set<string>();
    if (this.open?.from) names.add(spokenName(this.open.from));
    for (const s of this.summaries.values()) if (s.from) names.add(spokenName(s.from));
    return Array.from(names).slice(0, 20);
  }
}
