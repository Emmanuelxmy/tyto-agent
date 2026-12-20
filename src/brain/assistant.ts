import type { AiClient } from '../ai/client';
import { PAYWALL_ENABLED } from '../billing/subscription';
import type { Gmail, MailMessage, MailSummary, MessageRef, Tab } from '../gmail/api';
import { GmailError, TABS } from '../gmail/api';
import { around, clip, dateSentences } from '../gmail/digest';
import { stripAngleBrackets } from '../gmail/mime';
import { shortSubject, splitSentences, spokenName, spokenTime, toSpeakable } from '../gmail/text';
import { about, alsoFrom, highlights, nameThem, note, Noted, pointLine } from './briefing';
import { Command, isPauseRequest, matchCommand, normalize } from './commands';
import type { DraftStore } from './draftStore';
import { asSpoken, Composer, ContactsDeps, ReadyDraft, SendIdentifiers } from './compose';
import type { PendingSendRecord, PendingSendStore } from './pendingSend';
import { differentSenders, isFrom, pick } from './references';
import type { InputMeta, Turn } from './types';
import type { SendEvent, TaskView } from './view';

export interface AssistantDeps {
  mail: Pick<Gmail, 'unread' | 'unreadInTab' | 'unreadAnywhere' | 'search' | 'summaries' | 'message' | 'send' | 'markRead' | 'archive' | 'unarchive' | 'trash' | 'untrash'> & {
    headers?: Gmail['headers'];
  };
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
    // Left out means whatever this build is set to.
    subscriptionsOn?(): boolean;
    id?: () => Promise<string | null>;
  };
  // "Always read in full", remembered between launches.
  reading?: { inFull(): boolean; setInFull(full: boolean): Promise<void> };
  pendingSend?: PendingSendStore;
  drafts?: DraftStore;
  version?: () => string;
  onSendAccepted?: () => void;
  // Facts about each send attempt, for the screen and the haptics. Raised at
  // the same points as the spoken outcome; never from a timer or a guess.
  onSendEvent?: (event: SendEvent) => void;
  now?: () => number;
}

// Few enough to keep in mind, then Tyto stops and asks.
const PAGE_SIZE = 3;
// Roughly two minutes of speech per part, so a long newsletter doesn't trap
// anyone in a ten-minute monologue.
const READ_PART_CHARS = 2600;

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

// Where to pick a text up again: the start of the sentence that was cut off.
function sentenceStart(text: string, word: number): number {
  const words = text.split(/\s+/).filter(Boolean);
  let i = Math.min(word, words.length - 1);
  while (i > 0 && !/[.!?…]["')\]”’]*$/.test(words[i - 1])) i -= 1;
  return Math.max(0, i);
}

// How many of the newest emails a briefing looks inside. Bodies come straight
// from Gmail to the phone and cost no AI requests, only a moment's wait.
const BRIEF_SAMPLE = 8;
const PARALLEL = 4;
// Silence is all a listener gets while emails load, so a briefing goes ahead
// with the ones that have arrived by then and says how many that was.
const BRIEF_PATIENCE_MS = 4000;
// Short enough that the gist of an email is the email.
const SHORT_EMAIL = 240;

type Expectation = 'read_first' | 'read_full' | 'reply_open' | 'sign_out' | 'archive' | 'trash' | 'read_tabs' | 'keep_reading' | 'delete_data' | 'check_inbox' | null;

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

function describeTabNames(tabs: Tab[]): string {
  const names = tabs.map((t) => TAB_NAME[t]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

const isSingle = (tabs: TabUnread[]) => tabs.length === 1 && tabs[0].refs.length === 1 && !tabs[0].hasMore;

// Which local matches are trusted outright. Anything carrying free-form
// content (a message to send, a person described in words) goes to the AI.
function isConfident(cmd: Command): boolean {
  switch (cmd.kind) {
    case 'compose':
      return !cmd.body;
    // "Tell him three's fine" is complete as it stands: the reply is drafted
    // from those words and read back, so there's nothing for the AI to work out.
    case 'reply':
      return !cmd.body || !cmd.to;
    case 'find':
      return !cmd.sender || cmd.sender.split(' ').length <= 3;
    default:
      return true;
  }
}

// Things only a person may trigger. If the AI proposes one, their own words
// have to ask for it too; otherwise Tyto checks first.
const ASKED_FOR: Partial<Record<Command['kind'], RegExp>> = {
  archive: /\b(?:archive|file|put (?:it |this |that )?away|clear)\b/,
  trash: /\b(?:delete|trash|bin|junk|toss|throw|get rid|remove|dump)\b/,
  sign_out: /\b(?:sign|log|logged|signed) (?:me )?out\b|\bdisconnect\b/,
};

// The AI can't see the inbox or do anything, so it must never sound as though it did.
const CLAIMS = /\b(?:sent|archived|deleted|trashed|moved|forwarded|replied|scheduled|saved|marked|i(?:'ve| have) (?:just )?\w+ed)\b|\byou(?:'ve| have) (?:got )?(?:\d+|an?|one|two|three|no|new|unread)\b|\b(?:your|the) (?:e-?mail|message|inbox) (?:says|is from|has)\b/i;

const READ_ORIGINAL = /^(?:read|hear|play)(?: me)? (?:his|her|their|the|that|the original|\S+'s|\S+ \S+'s) (?:original )?(?:e-?mail|message)(?: again| back)?(?: to me)?$/;
const ASK_AGAIN = /^(?:wait |sorry |hang on |hold on )?(?:what did .+ (?:say|ask|want)(?: for)? again|what was the question(?: again)?|remind me what .+ (?:said|asked|wanted))$/;
const INSTEAD = /^(?:(?:no|wait|actually|sorry|oh) )*(?:(?:reply|respond|answer)(?: to)?|(send|e-?mail|address)(?: (?:it|this|that))?(?: to)?) (.+?) instead$/;

const KEEPS_PACE = new Set<Command['kind']>(['continue', 'read_all', 'resume', 'pause', 'volume', 'version', 'repeat', 'faster', 'slower', 'change_voice', 'ask', 'meaning', 'reply', 'archive', 'trash', 'undo', 'yes', 'no', 'thanks', 'unknown', 'help']);

// Never carried across a pause: "yes" has to answer a question just asked.
const NEEDS_FRESH_YES = new Set<Expectation>(['delete_data', 'sign_out', 'archive', 'trash']);

interface Choice {
  options: MailSummary[];
  act: (chosen: MailSummary) => Promise<Turn>;
  asked: number;
}

// Something said first. The reading position is counted from the turn's own words.
function after(intro: string, turn: Turn): Turn {
  const { onSpoken } = turn;
  return {
    ...turn,
    say: `${intro} ${turn.say}`.trim(),
    ...(onSpoken ? { onSpoken: (outcome, words) => onSpoken(outcome, words === undefined ? words : Math.max(0, words - countWords(intro))) } : {}),
  };
}

function unreadableBody(m: MailMessage): string {
  const files = m.attachments ?? [];
  if (!files.length) return "This email has no readable text. It may be empty or pictures only. I've left it unread.";
  const count = files.length === 1 ? 'an attachment' : `${files.length} attachments`;
  const names = files.slice(0, 3).map((n) => n.replace(/\./g, ' dot ')).join(', ');
  return `This email has no readable text. It has ${count} (${names}), which I can't read yet. I've left it unread.`;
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
  private openHasReadableText = false;
  private openMarkedRead = false;
  private openInterrupted = false;
  private openResumePart = 0;
  private openResumeWord = 0;
  // Opened, but Tyto was paused before a word of it was read.
  private openUnheard = false;
  // Cut off by a pause or a call rather than by a tap to say something.
  private openPaused = false;
  // Reading one email after another. Only after "read them all", and over as
  // soon as anything interrupts.
  private nonStop = false;
  // They tapped to ask something in the middle of that; "keep going" picks it
  // up. A pause ends it for good.
  private heldStream = false;
  private leadIn = '';
  // "Sent" was never spoken because Tyto was paused: say it first on return,
  // or the person may send the same thing twice.
  private unheardReceipt = '';
  private savedDraft = ''; // what the draft store holds, as JSON
  private draftWrites: Promise<void> = Promise.resolve();

  private lastAction: { kind: 'archive' | 'trash'; threadId: string } | null = null;
  private hintsGiven = 0;
  private consecutiveFailures = 0;
  private handleSeq = 0;
  private conversations = 0;
  private sendInFlight = false;
  private unresolvedPendingSend: PendingSendRecord | null = null;
  private pendingSendAnnounced = false;

  // What the conversation is about, so "him", "that one" and "go back" work.
  private cache = new Map<string, MailMessage>(); // emails already fetched, in memory only
  private mentioned: string[] = [];  // emails just singled out, in the order spoken
  private visited: MessageRef[] = []; // emails discussed before the open one
  private gistOf: string | null = null; // told the main point, not yet the rest
  private choice: Choice | null = null;
  private replyingTo: MailMessage | null = null;
  private recent: string[] = [];     // their own last few requests, never email text

  private inFull: boolean | null = null;

  constructor(private deps: AssistantDeps) {
    this.composer = new Composer(deps.contacts, deps.ai, () => this.now);
  }

  async loadPendingSend(): Promise<PendingSendRecord | null> {
    if (!this.deps.pendingSend) return null;
    const accountId = await this.currentAccountId();
    if (!accountId) return null;
    this.unresolvedPendingSend = await this.deps.pendingSend.get(accountId).catch(() => null);
    this.pendingSendAnnounced = false;
    await this.loadDraft(accountId);
    return this.unresolvedPendingSend;
  }

  // A draft left behind when iOS closed Tyto. If a send was also left hanging,
  // this may already have gone out, so it comes back with that warning.
  private async loadDraft(accountId: string): Promise<void> {
    const saved = await this.deps.drafts?.get(accountId).catch(() => null);
    if (!saved || this.composer.active) return;
    const pending = this.unresolvedPendingSend;
    if (pending) {
      saved.duplicateRisk = true;
      if (pending.clientMessageId && pending.sendAttemptId) {
        saved.attempt = { clientMessageId: pending.clientMessageId, sendAttemptId: pending.sendAttemptId };
      }
    }
    this.composer.load(saved);
    this.savedDraft = JSON.stringify(this.composer.save());
  }

  private keepDraft(): Promise<void> {
    const store = this.deps.drafts;
    if (!store) return Promise.resolve();
    const saved = this.composer.save();
    const json = saved ? JSON.stringify(saved) : '';
    if (json === this.savedDraft) return this.draftWrites;
    this.savedDraft = json;
    this.draftWrites = this.draftWrites.then(async () => {
      const accountId = await this.currentAccountId();
      if (saved && accountId) await store.set(accountId, saved);
      else await store.clear();
    }).catch(() => {});
    return this.draftWrites;
  }

  private async currentAccountId(): Promise<string | null> {
    if (this.deps.account.id) return this.deps.account.id().catch(() => null);
    return this.deps.pendingSend ? 'default' : null;
  }

  private async recordPendingSend(
    state: PendingSendRecord['state'],
    isReply: boolean,
    identifiers?: SendIdentifiers | null,
  ): Promise<void> {
    if (!this.deps.pendingSend) return;
    const accountId = await this.currentAccountId();
    if (!accountId) return;
    const record: PendingSendRecord = {
      accountId,
      startedAt: this.now,
      state,
      isReply,
      ...(identifiers?.clientMessageId ? { clientMessageId: identifiers.clientMessageId } : {}),
      ...(identifiers?.sendAttemptId ? { sendAttemptId: identifiers.sendAttemptId } : {}),
    };
    this.unresolvedPendingSend = record;
    await this.deps.pendingSend.set(record).catch(() => {});
  }

  private async clearPendingSend(): Promise<void> {
    this.unresolvedPendingSend = null;
    if (!this.deps.pendingSend) return;
    const accountId = await this.currentAccountId();
    await this.deps.pendingSend.clear(accountId ?? undefined).catch(() => {});
  }

  private get now() {
    return this.deps.now?.() ?? Date.now();
  }

  // What the screen may show about the current task. Read-only.
  view(): TaskView {
    const unresolvedSend = !!this.unresolvedPendingSend || this.composer.hasDuplicateRisk;
    const draft = this.composer.view();
    if (draft) return { kind: 'draft', draft, unresolvedSend };
    if (this.open) {
      return { kind: 'message', from: spokenName(this.open.from), subject: this.open.subject, unresolvedSend };
    }
    return { kind: 'none', unresolvedSend };
  }

  private emitSend(status: SendEvent['status'], draft: ReadyDraft, identifiers: SendIdentifiers): void {
    try {
      this.deps.onSendEvent?.({
        status,
        attempt: identifiers.sendAttemptId,
        recipient: draft.toName,
        draftKept: status === 'pending' || this.composer.active,
      });
    } catch (e) {
      console.warn('[assistant] send event', e);
    }
  }

  // ─── Conversation hooks ────────────────────────────────────────────────────

  opener(resumed = false): Turn {
    this.conversations += 1;
    if (this.sendInFlight) return this.remember({ say: "I'm still sending your email. Please wait a moment." });
    if (this.unheardReceipt) return this.receipt(this.unheardReceipt);
    const resume = this.composer.resumePrompt();
    if (resume) return this.remember(resume);
    if (this.unresolvedPendingSend && !this.pendingSendAnnounced) {
      this.pendingSendAnnounced = true;
      return this.remember({
        say: 'An earlier send was not confirmed by Gmail, so I can\'t tell if it went out. Say "check sent" or "dismiss".',
      });
    }
    // A tap after a pause carries on from where the reading stopped.
    if (resumed && this.open && (this.openPaused || this.openUnheard)) {
      this.leadIn = this.openUnheard ? '' : `Back to the email from ${spokenName(this.open.from)}. `;
      return this.remember(this.readOpen(this.openResumePart, this.openResumeWord));
    }
    if (this.open && this.openInterrupted) {
      this.expect = 'keep_reading';
      return this.remember({
        say: `You were reading an email from ${spokenName(this.open.from)}. Say "continue" to pick up where you left off, or "read again".`,
      });
    }
    if (resumed) {
      const place = this.place();
      if (place) return this.unhurried({ say: `${place} What would you like to do?` });
    }
    if (this.conversations === 1) return this.remember({ say: "Hi. What would you like to do? You can say 'check my email'." });
    // After the first time, the chime alone says "go ahead".
    return { say: '' };
  }

  onSessionEnd(): void {
    this.composer.invalidateReview();
    this.nonStop = false;
    this.heldStream = false;
    this.choice = null;
    // "Yes" after a break must never be the answer to "erase everything?".
    if (this.expect && NEEDS_FRESH_YES.has(this.expect)) this.expect = null;
  }

  // Words dictated before a pause or a call.
  onPartial(text: string): void {
    if (isPauseRequest(text)) return;
    this.composer.hold(text);
    this.keepDraft();
  }

  private place(): string {
    if (this.open) return `You're on the email from ${spokenName(this.open.from)}, ${shortSubject(this.open.subject)}.`;
    if (this.list.length) {
      const what = this.listKind === 'unread' ? 'unread emails' : 'search results';
      return `You're in your list of ${what}. Say a number, or "repeat" to hear them again.`;
    }
    return '';
  }

  // Once there is mail or a draft to decide about, leave time to think.
  private unhurried(turn: Turn): Turn {
    if (turn.listen || turn.then === 'end' || turn.then === 'pause') return turn;
    return this.open || this.list.length || this.composer.active ? { ...turn, listen: 'decision' } : turn;
  }

  private receipt(say: string): Turn {
    this.unheardReceipt = say;
    return this.remember({
      say,
      onSpoken: (outcome) => {
        // A tap over it means it was heard starting; a pause or a call doesn't.
        if (outcome === 'done' || outcome === 'stopped') this.unheardReceipt = '';
      },
    });
  }

  onSilence(_count: number): Turn {
    // A quiet gap never means yes, cancel, next, or send. Never nag someone who
    // is thinking: preserve context/draft, invalidate any pending send approval,
    // and transition silently to paused (mic off) with one end cue.
    this.composer.invalidateReview();
    return { say: '', then: 'pause', quiet: true };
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
      parts.push(`${where} is open${this.parts.length > 1 ? ` (part ${this.partIndex + 1} of ${this.parts.length})` : ''}.`);
    }
    if (!this.open && this.mentioned.length) parts.push(`Tyto has just mentioned ${this.mentioned.length === 1 ? 'one email' : `${this.mentioned.length} emails`} but not read ${this.mentioned.length === 1 ? 'it' : 'them'}.`);
    if (this.open && this.gistOf === this.open.id) parts.push('Only its main point has been given so far.');
    if (this.composer.parkedName) parts.push('A draft email is set aside.');
    const draft = this.composer.describe();
    if (draft) parts.push(draft);
    return parts.join(' ') || 'Nothing is open.';
  }

  private static ASKED: Record<Exclude<Expectation, null>, string> = {
    read_full: 'Tyto gave the main point of an email and asked whether to read all of it.',
    reply_open: 'Tyto asked whether they want to reply to the open email.',
    sign_out: 'Tyto asked the user to confirm signing out.',
    archive: 'Tyto asked the user to confirm archiving the open email.',
    trash: 'Tyto asked the user to confirm moving the open email to the trash.',
    read_first: 'Tyto asked whether to read the first email in the list (or the next one).',
    read_tabs: 'Tyto asked whether to read the unread emails in the other inbox tabs.',
    keep_reading: 'Tyto asked whether to keep reading the rest of a long email.',
    delete_data: 'Tyto asked the user to confirm erasing all of their Tyto data.',
    check_inbox: 'Tyto asked whether to check their email.',
  };

  async handle(text: string, meta?: InputMeta): Promise<Turn> {
    if (meta?.signal?.aborted) return { say: '', quiet: true };
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    const seq = ++this.handleSeq;
    if (this.nonStop) this.heldStream = true;
    this.nonStop = false;
    // Keeps the place, and any question Tyto was asking.
    if (isPauseRequest(text)) return this.pauseTurn();
    const turn = await this.guard(() => this.route(text, meta, seq));
    if (meta?.signal?.aborted) {
      return { say: '', quiet: true };
    }
    if (this.handleSeq === seq) {
      this.keepDraft();
    }
    return turn;
  }

  // The next email in non-stop reading, or the end of it. Null, with nothing
  // changed, if they tapped while it was loading.
  async advance(wanted: () => boolean = () => true): Promise<Turn | null> {
    if (!this.nonStop) return null;
    let dropped = false;
    const turn = await this.guard(async () => {
      if (this.open && this.partIndex < this.parts.length - 1) return this.readOpen(this.partIndex + 1);
      const ref = this.list[this.openIndex + 1];
      if (ref) {
        await this.fetch(ref);
        if (wanted()) return this.openAt(this.openIndex + 1);
      } else {
        const expected = this.expect;
        const done = this.listKind === 'unread' ? await this.endOfList() : { say: 'That was the last one I found.' };
        if (wanted()) {
          this.nonStop = false;
          return done;
        }
        this.expect = expected;
      }
      dropped = true;
      return { say: '' };
    });
    return dropped ? null : turn;
  }

  private pauseTurn(): Turn {
    // Remain quiet when stopped/paused by voice ("wait", "stop", "pause").
    this.composer.invalidateReview();
    return { say: '', then: 'pause', quiet: true };
  }

  private async guard(work: () => Promise<Turn>): Promise<Turn> {
    try {
      return this.remember(await work());
    } catch (e) {
      this.nonStop = false;
      this.leadIn = '';
      if (e instanceof GmailError) {
        return this.remember({ say: e.spoken, then: e.code === 'signed_out' || e.code === 'auth' ? 'end' : 'listen' });
      }
      console.warn('[assistant]', e);
      return this.remember({ say: 'Sorry, something went wrong on my end. Try that again.' });
    }
  }

  private remember(turn: Turn): Turn {
    if (turn.say && turn.then !== 'pause') this.lastSaid = turn.say;
    return this.unhurried(turn);
  }

  // ─── Routing ───────────────────────────────────────────────────────────────

  private async route(text: string, meta?: InputMeta, seq = this.handleSeq): Promise<Turn> {
    const aborted = () => Boolean(meta?.signal?.aborted);
    const stale = () => aborted() || this.handleSeq !== seq;
    if (aborted()) return { say: '', quiet: true };
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    const said = normalize(text);
    if (this.composer.active) {
      const aside = await this.aside(text, said);
      if (aborted()) return { say: '', quiet: true };
      if (aside) {
        this.consecutiveFailures = 0;
        return aside;
      }
      const hadDuplicateRisk = this.composer.hasDuplicateRisk;
      const outcome = await this.composer.handle(text, meta);
      if (aborted() && !('send' in outcome)) return { say: '', quiet: true };
      this.consecutiveFailures = 0;
      if ('checkSent' in outcome) return this.checkSent(outcome.checkSent.draft, outcome.checkSent.identifiers);
      const turn = 'send' in outcome ? await this.send(outcome.send, outcome.identifiers) : outcome.turn;
      if (this.composer.active) return turn;
      if (hadDuplicateRisk && !('send' in outcome)) await this.clearPendingSend();
      return turn.then === 'end' || turn.then === 'pause' ? turn : this.mentionParked(turn);
    }

    const expected = this.expect;
    this.expect = null;
    const local = matchCommand(text);
    if (local?.kind === 'pause') {
      this.expect = expected;
      return this.pauseTurn();
    }

    const choice = this.choice;
    this.choice = null;
    if (choice) {
      const answered = await this.answerChoice(choice, said, local);
      if (stale()) return { say: '', quiet: true };
      if (answered) {
        this.consecutiveFailures = 0;
        return answered;
      }
    }
    // A draft that was set aside is read out again before it can be sent.
    if (this.composer.isSend(said)) {
      this.consecutiveFailures = 0;
      return this.composer.unpark() ?? { say: "There's no draft to send." };
    }

    // "Want to hear either of those?" — "David", or "the school one".
    if (!local && this.list.length && said.split(' ').length <= 5) {
      const known = this.known();
      const named = pick(known, said.replace(/^(?:yes|yeah|ok|okay|sure|um|uh|maybe)\s+/, ''), true);
      if (named >= 0) {
        this.consecutiveFailures = 0;
        return this.openMessage(known[named], this.list.findIndex((r) => r.id === known[named].id), false, stale);
      }
    }

    const told = await this.tellByName(text, said);
    if (stale()) return { say: '', quiet: true };
    if (told) {
      this.consecutiveFailures = 0;
      return told;
    }

    if (local && isConfident(local)) {
      if (local.kind !== 'unknown') this.consecutiveFailures = 0;
      return this.run(this.inTheirWords(local, text), expected, undefined, stale);
    }

    const asked = expected ? Assistant.ASKED[expected] : '';
    // Only requests that already went to the AI are repeated as context. What
    // was understood on the phone ("email Sarah") stays on the phone.
    const recent = this.recent;
    this.recent = [...recent, text].slice(-3);
    const ai = await this.deps.ai.interpret(text, asked, this.situation(), recent);
    if (stale()) {
      this.recent = recent;
      return { say: '', quiet: true };
    }
    if (ai) {
      if (ai.command.kind === 'unknown') {
        return ai.say && !CLAIMS.test(ai.say) ? { say: ai.say } : this.run({ kind: 'unknown' }, expected, undefined, stale);
      }
      this.consecutiveFailures = 0;
      return this.run(ai.command, expected, said, stale);
    }
    // AI unreachable: fall back to the local match even if it wasn't sure.
    if (local && local.kind !== 'unknown') this.consecutiveFailures = 0;
    return this.run(local ? this.inTheirWords(local, text) : { kind: 'unknown' }, expected, undefined, stale);
  }

  // Keep the capitals and punctuation of a message they spoke.
  private inTheirWords(cmd: Command, text: string): Command {
    return (cmd.kind === 'reply' || cmd.kind === 'compose') && cmd.body ? { ...cmd, body: asSpoken(text, cmd.body) } : cmd;
  }

  // "Tell David three's fine", when David is someone whose email is being
  // discussed: a reply to that email. Any other name is left to the AI.
  private async tellByName(text: string, said: string): Promise<Turn | null> {
    const m = said.match(/^(?:(?:ok|okay|please|can you|could you|just) )*(?:tell|let) (\S+) (?:know )?(?:that )?(.+)$/);
    if (!m || /^(?:him|her|them|me|you|it|everyone)$/.test(m[1])) return null;
    const known = this.known().filter((x) => isFrom(x, m[1]));
    if (!known.length) return null;
    return this.reply(m[1], asSpoken(text, m[2]));
  }

  // ─── While a draft is open ─────────────────────────────────────────────────

  // Some remarks aren't about the draft's wording: a question about the email
  // being answered, a different email to answer, or something else entirely.
  // Null means it belongs to the draft. While they're dictating, only phrases
  // nobody would put in an email count.
  private async aside(text: string, said: string): Promise<Turn | null> {
    const stage = this.composer.stage;
    const instead = said.match(INSTEAD);
    if (instead && stage !== 'recipient') {
      const toPerson = !!instead[1];
      const who = instead[2];
      const position = /^(?:the |that )?(?:first|second|third|fourth|fifth|\d{1,2}|number \w+|last)(?: one| email| message)?$/.test(who) || /^(?:that|this|that one|this one|that email|the other(?: one| email)?|him|her|them)$/.test(who);
      if (!toPerson || position) {
        const found = await this.emailFor(who);
        if (found) return this.switchReply(found);
        return after("I'm not sure which email you mean.", this.composer.resumePrompt() ?? { say: '' });
      }
      return this.composer.redirectToPerson(who);
    }

    if (this.replyingTo && this.composer.isReply && stage !== 'recipient' && !this.composer.owns(said)) {
      const cmd = matchCommand(text);
      const wholeThing = READ_ORIGINAL.test(said);
      const about = cmd && (cmd.kind === 'meaning' || cmd.kind === 'ask' || (cmd.kind === 'gist' && (!cmd.sender || isFrom(this.replyingTo, cmd.sender))));
      if (wholeThing || ASK_AGAIN.test(said) || (stage === 'review' && about)) return this.aboutOriginal(wholeThing ? { kind: 'reread' } : cmd ?? { kind: 'gist' });
    }

    if (stage !== 'review' || this.composer.owns(said)) return null;
    const cmd = matchCommand(text);
    if (!cmd) return null;
    if (cmd.kind === 'resume_draft') return this.composer.resumePrompt();
    const elsewhere = ['check_inbox', 'list_inbox', 'next', 'open', 'open_latest', 'find', 'other', 'read_all'].includes(cmd.kind)
      || (cmd.kind === 'gist' && !!cmd.sender) || ((cmd.kind === 'compose' || cmd.kind === 'reply') && !!cmd.to);
    if (!elsewhere) return null;
    this.composer.park();
    const name = this.composer.parkedName;
    this.expect = null;
    const turn = await this.run(this.inTheirWords(cmd, text), null);
    return after(`I'll keep your draft to ${name}.`, turn);
  }

  private async emailFor(who: string): Promise<MailSummary | null> {
    const current = this.replyingTo?.id;
    const others = this.known().filter((m) => m.id !== current);
    const i = this.list.length ? pick(this.list.slice(0, 4).map((r) => this.summaryOf(r.id)).filter((m): m is MailSummary => !!m), who) : -1;
    if (/\b(?:first|second|third|fourth|number|\d)\b/.test(who)) return i >= 0 ? this.summaryOf(this.list[i].id) : null;
    if (/^(?:that|this|him|her|them|that one|this one|that email|the other(?: one| email)?)$/.test(who)) {
      const candidates = this.mentioned.filter((id) => id !== current);
      const last = this.visited[this.visited.length - 1]?.id;
      const id = candidates.length === 1 ? candidates[0] : last !== current ? last : undefined;
      return id ? this.summaryOf(id) : null;
    }
    const named = others.filter((m) => isFrom(m, who));
    if (named.length && named.every((m) => !differentSenders(m, named[0], who))) return named[0];
    const chosen = pick(others, who);
    return chosen >= 0 ? others[chosen] : null;
  }

  private async switchReply(to: MailSummary): Promise<Turn> {
    const message = await this.fetch(to);
    this.enter(message, this.list.findIndex((r) => r.id === to.id));
    this.replyingTo = message;
    return this.composer.redirectTo(message);
  }

  private aboutOriginal(cmd: Command): Turn {
    const original = note(this.replyingTo!);
    const answer = cmd.kind === 'reread' ? `${this.headerOf(original.message)}${toSpeakable(original.message.body)}`
      : cmd.kind === 'ask' ? this.answerAbout(original, cmd.aspect)
      : cmd.kind === 'meaning' ? this.meaningOf(original)
      : this.mainPoint(original).say.replace(/ That's (?:one line from a longer email|the whole message)\.$/, '');
    const dictating = this.composer.stage === 'dictating';
    // Other words have been spoken since the draft was: read it again first.
    this.composer.invalidateReview();
    return { say: `${answer} ${dictating ? 'So, what would you like to say?' : `That's from their email. Your draft is still here. Say "read it back", tell me what to change, or cancel.`}`, listen: dictating ? 'dictation' : 'command' };
  }

  private mentionParked(turn: Turn): Turn {
    const name = this.composer.parkedName;
    return name ? { ...turn, say: `${turn.say} You still have a draft to ${name}. Say "back to my draft" when you want it.` } : turn;
  }

  // `fromAi` holds their words when the AI chose the command.
  private async run(cmd: Command, expected: Expectation, fromAi?: string, stale: () => boolean = () => false): Promise<Turn> {
    if (fromAi !== undefined) {
      const evidence = ASKED_FOR[cmd.kind];
      if (evidence && !evidence.test(fromAi)) return this.confirmFirst(cmd.kind as 'archive' | 'trash' | 'sign_out');
      // Erasing data takes a plain yes, not the AI's reading of one.
      if (cmd.kind === 'yes' && expected && NEEDS_FRESH_YES.has(expected)) {
        this.expect = expected;
        return { say: 'Just to be sure, please say "yes" or "no".' };
      }
    }
    // Choosing a particular email ends straight-through reading. A question, a
    // reply or a change of speed doesn't: "keep going" picks it up again.
    if (!KEEPS_PACE.has(cmd.kind)) this.heldStream = false;
    // "Want the whole email?" — "more", "read it" and "go on" all mean yes.
    if (this.gistOf && this.gistOf === this.open?.id && ['continue', 'open_current', 'reread'].includes(cmd.kind)) return this.readOpen(0);
    // "Want me to read them?" — "next", "more" and "read them" all mean yes.
    if (expected === 'read_tabs' && ['next', 'continue', 'open_current'].includes(cmd.kind)) return this.checkTabs();
    switch (cmd.kind) {
      case 'check_inbox': return this.checkInbox();
      case 'list_inbox': return this.listInbox();
      case 'gist': return this.gist(cmd.sender);
      case 'meaning': return this.withFocus(async (n) => ({ say: this.meaningOf(n) }));
      case 'ask': return this.withFocus(async (n) => ({ say: this.answerAbout(n, cmd.aspect) }));
      case 'other': return this.other();
      case 'one_at_a_time':
        return { say: "Okay, I'll stop after each one." };
      case 'prefer':
        this.inFull = cmd.full;
        await this.deps.reading?.setInFull(cmd.full).catch(() => {});
        return { say: cmd.full ? "Okay. I'll read emails in full, word for word." : "Okay. I'll start with the main point and offer the rest." };
      case 'resume_draft': return this.composer.unpark() ?? this.composer.recover() ?? { say: "You don't have a draft open." };
      case 'check_sent': return this.checkSent();
      case 'dismiss_pending_send': return this.dismissPendingSend();
      case 'check_tabs': return this.checkTabs(cmd.tab);
      case 'continue': return this.continue();
      case 'open': return this.openAt(cmd.index);
      case 'find': return this.find(cmd.sender, cmd.about, stale);
      case 'open_latest': return this.openLatest();
      case 'open_current':
        if (this.open) return this.readOpen(0);
        if (this.mentioned.length) return this.withFocus(async () => this.readOpen(0));
        return this.list.length ? this.openAt(0) : this.checkInbox();
      case 'read_all': return this.readAll();
      case 'resume': return this.resume();
      case 'pause': return this.pauseTurn();
      case 'volume':
        return { say: "My voice is already as loud as I can make it, so use your iPhone's volume buttons while I'm talking. If VoiceOver makes me quieter, open Settings, Accessibility, VoiceOver, Audio, and change Audio Ducking." };
      case 'version': return { say: this.deps.version?.() ?? "I can't tell which version this is." };
      case 'next': return this.next();
      case 'previous': return this.previous();
      case 'reread':
        return this.open ? this.readOpen(0) : { say: "There's no email open. Say 'check my email' to hear what's new." };
      case 'mark_read': return this.markOpenRead();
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
        if (!(this.deps.account.subscriptionsOn?.() ?? PAYWALL_ENABLED)) {
          return { say: "Tyto is currently free, so there's nothing to pay or cancel. If you subscribed before, you'll find it in iPhone Settings, under your name, in Subscriptions." };
        }
        return {
          say: "I'll open your subscription settings. You can cancel or change your plan there.",
          then: 'end',
          after: () => this.deps.account.manageSubscription(),
        };
      case 'privacy':
        return { say: "Your email never leaves this phone. Tyto reads it only when you ask, and sends only after you say send. To understand you and tidy up what you dictate, only your own words go to Anthropic's Claude, which doesn't train on them. An email you haven't finished is kept on this phone until you send or cancel it. Nothing is sold or shared. Say 'delete my data' anytime to erase what Tyto keeps here." };
      case 'yes': return this.yes(expected);
      case 'no':
        if (expected === 'delete_data') return { say: 'Okay, nothing was deleted.' };
        return { say: 'Okay.' };
      case 'thanks': return { say: "You're welcome." };
      case 'goodbye': {
        const draft = this.composer.parkedName;
        return { say: draft ? `Okay, talk soon. I'm keeping your draft to ${draft}.` : 'Okay, talk soon.', then: 'end' };
      }
      case 'greeting':
        return { say: 'Hi.' };
      case 'unknown':
      default: {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= 2) {
          return { say: "Still didn't catch that. Tap Help for options, say repeat, or spell a name." };
        }
        return { say: "I didn't catch that. Say it again, or say help." };
      }
    }
  }

  private yes(expected: Expectation): Promise<Turn> | Turn {
    switch (expected) {
      case 'read_full': return this.open ? this.readOpen(0) : this.checkInbox();
      case 'reply_open': return this.reply();
      case 'archive': case 'trash': return this.archiveOrTrash(expected);
      case 'sign_out': return this.run({ kind: 'sign_out' }, null);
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

  private confirmFirst(kind: 'archive' | 'trash' | 'sign_out'): Turn {
    if (kind !== 'sign_out' && !this.open) return { say: "I'm not sure what you'd like me to do. Can you say it another way?" };
    this.expect = kind;
    if (kind === 'sign_out') return { say: 'Do you want me to sign you out of Gmail?' };
    const whose = `${spokenName(this.open!.from)}'s email`;
    return { say: kind === 'archive' ? `Do you want me to archive ${whose}?` : `Do you want me to move ${whose} to the trash?` };
  }

  private help(): Turn {
    if (this.open) {
      return { say: `You can ask "what do they need?", "when is it?" or "read it all". Or say "reply", "next", "previous", "archive", or "delete". Say "pause" to stop me for a while. Say "check my email" to go back to the list, or "goodbye" when you're done.` };
    }
    if (this.list.length) {
      return { say: `Say a name or a number to hear that email, or "list them" to hear what's there. Say "read them all" to hear one after another, or "other tabs" for Updates, Social, Forums and Promotions. You can also say "email" and a name to write a new message.` };
    }
    return { say: `Here's what I can do. Say "check my email" to hear what's new. Say "read the email from" and a name. Say "email" and a name to write a message, and I'll read it back before sending. Say "faster", "slower", or "change voice" to change how I sound, "pause" to stop me for a while, and "goodbye" when you're done.` };
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  // What a person would tell you about your inbox: how many, then whichever
  // emails ask for something, in the sender's own words.
  private async checkInbox(): Promise<Turn> {
    const found = await this.findUnread();
    if ('say' in found) return found;
    const turn = await this.brief(found.refs, found.count);
    return { ...turn, say: `${turn.say}${found.missed}` };
  }

  private async brief(refs: MessageRef[], count: string): Promise<Turn> {
    const sample = refs.slice(0, BRIEF_SAMPLE);
    const { messages, looked: seen } = await this.newest(sample);
    const notes = messages.map(note);
    if (!notes.length) return this.listPage(count);
    const top = highlights(notes);
    const named = top.length ? top : refs.length <= 3 ? notes : notes.slice(0, 1);
    const first = new Set(named.map((n) => n.message.id));
    // Put what's mentioned first, so "the second one" is the second one spoken.
    this.list = [...named.map((n) => ({ id: n.message.id, threadId: n.message.threadId })), ...refs.filter((r) => !first.has(r.id))];
    this.listedUpTo = named.length;
    this.mentioned = named.map((n) => n.message.id);
    this.expect = 'read_first';

    if (refs.length === 1) {
      this.expect = null;
      const turn = await this.gist();
      return after(count, turn);
    }
    const rest = refs.length - named.length;
    const looked = refs.length > seen || this.listHasMore ? `the newest ${seen === 1 ? 'one' : seen}` : '';
    const others = notes.filter((n) => !first.has(n.message.id));
    if (!top.length) {
      const quick = `I didn't spot a question or a deadline${looked ? ` in ${looked}` : ''}.`;
      if (!rest) return { say: `${count} ${nameThem(named.map((n) => n.message))}. ${quick} Where would you like to start?` };
      return { say: `${count} ${quick} The newest is from ${nameThem([named[0].message])}.${alsoFrom(others)} Want to hear the newest, or the whole list?` };
    }
    const lines = top.map((n) => pointLine(n, n.digest.points[0], this.now)).join(' ');
    const also = !rest ? '' : rest <= 2 && others.length === rest ? ` There's also ${nameThem(others.map((n) => n.message))}.` : `${alsoFrom(others)}${looked ? ` That's from ${looked}.` : ''}`;
    return { say: `${count} ${lines}${also} Want to hear ${top.length > 1 ? 'either of those' : 'that one'} first?` };
  }

  private async listInbox(): Promise<Turn> {
    // Already told them about these: keep the same order and numbers.
    if (this.listKind === 'unread' && this.mentioned.length) {
      this.listedUpTo = 0;
      return this.listPage('');
    }
    const found = await this.findUnread();
    if ('say' in found) return found;
    const turn = await this.listPage(found.count);
    return { ...turn, say: `${turn.say}${found.missed}` };
  }

  // Main inbox first, but never "all caught up" while any inbox mail is
  // unread or any category failed to load. `missed` says which weren't checked.
  private async findUnread(): Promise<{ refs: MessageRef[]; count: string; missed: string } | Turn> {
    this.heardTabs.clear();
    const [main, tabCheck] = await Promise.all([
      this.deps.mail.unread(50),
      this.unreadTabs(),
    ]);
    const { tabs, failed, authError, firstError } = tabCheck;
    if (authError) throw authError;
    if (main.refs.length) {
      const split = tabs.length > 0 || failed.length > 0;
      const where = split ? ' in your main inbox' : '';
      this.setList('unread', main.refs, main.hasMore, where);
      const missed = failed.length > 0 && failed.length < TABS.length ? ` I couldn't check ${describeTabNames(failed)} right now.` : '';
      return { refs: main.refs, count: this.countLine(main, `${where}${tabs.length ? `, plus ${describeTabs(tabs)}` : ''}`), missed };
    }
    this.setList('unread', [], false);
    if (tabs.length) {
      this.expect = 'read_tabs';
      const pickOne = tabs.length > 1 ? ` Or say just one, like "${TAB_NAME[tabs[0].tab]}".` : '';
      const unavailable = failed.length ? ` I couldn't check ${describeTabNames(failed)} right now.` : '';
      return { say: `Nothing new in your main inbox, but you have ${describeTabs(tabs, 'unread email')}.${unavailable} Want me to read ${isSingle(tabs) ? 'it' : 'them'}?${pickOne}` };
    }
    if (failed.length === TABS.length && firstError) throw firstError;
    if (failed.length > 0) {
      return { say: `Nothing new in your main inbox, but I couldn't check ${describeTabNames(failed)} right now, so the check isn't complete. Try again in a moment.` };
    }
    // Last look, in case something is unread that Gmail filed under no tab.
    const rest = await this.deps.mail.unreadAnywhere(50);
    if (!rest.refs.length) return { say: "You're all caught up. No unread email." };
    this.setList('unread', rest.refs, rest.hasMore);
    return { refs: rest.refs, count: this.countLine(rest, ''), missed: '' };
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
    // "Reply" after hearing a new list must not go to the email from before it.
    this.leave();
    this.mentioned = [];
  }

  // ─── What we're talking about ──────────────────────────────────────────────

  private leave(): void {
    if (this.open) this.visited.push({ id: this.open.id, threadId: this.open.threadId });
    this.visited = this.visited.slice(-20);
    this.open = null;
    this.openIndex = -1;
    this.gistOf = null;
  }

  // Make an email the subject of the conversation, read or not.
  private enter(message: MailMessage, index: number, goingBack = false): void {
    if (this.open?.id !== message.id) {
      if (goingBack) this.open = null;
      this.leave();
    }
    this.open = message;
    this.openIndex = index;
    const speakable = toSpeakable(message.body);
    const count = message.attachments?.length ?? 0;
    this.openHasReadableText = Boolean(speakable);
    this.parts = speakable
      ? this.splitParts(count ? `${speakable} This email also has ${count === 1 ? 'an attachment' : `${count} attachments`}, which I can't read yet.` : speakable)
      : [unreadableBody(message)];
    this.partIndex = 0;
    this.openMarkedRead = !message.unread;
    this.openInterrupted = false;
    this.openResumePart = 0;
    this.openResumeWord = 0;
    this.openPaused = false;
    this.openUnheard = false;
  }

  private summaryOf(id: string): MailSummary | null {
    return this.cache.get(id) ?? this.summaries.get(id) ?? null;
  }

  // Every email whose sender Tyto has already loaded, mentioned ones first.
  private known(): MailSummary[] {
    const ids = [...(this.open ? [this.open.id] : []), ...this.mentioned, ...this.list.map((r) => r.id), ...this.visited.map((r) => r.id)];
    return Array.from(new Set(ids)).map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
  }

  private async fetch(ref: MessageRef): Promise<MailMessage> {
    const message = this.cache.get(ref.id) ?? (await this.deps.mail.message(ref.id));
    this.cache.set(message.id, message);
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value!);
    return message;
  }

  // A few at a time. One that has since been deleted is skipped.
  private async fetchAll(refs: MessageRef[], out: (MailMessage | null | undefined)[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < refs.length) {
        const i = next++;
        try {
          out[i] = await this.fetch(refs[i]);
        } catch (e) {
          if (!(e instanceof GmailError && e.code === 'not_found')) throw e;
          out[i] = null;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, refs.length) }, worker));
  }

  // The newest emails that arrive in time, with no gaps, so "the newest five"
  // is true. One that fails to load shortens the briefing; it doesn't end it.
  private async newest(refs: MessageRef[]): Promise<{ messages: MailMessage[]; looked: number }> {
    const out: (MailMessage | null | undefined)[] = refs.map(() => undefined);
    let failure: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.fetchAll(refs, out).catch((e) => { failure = e; }),
      new Promise<void>((done) => { timer = setTimeout(done, BRIEF_PATIENCE_MS); }),
    ]);
    clearTimeout(timer);
    if (failure instanceof GmailError && (failure.code === 'signed_out' || failure.code === 'auth')) throw failure;
    const gap = out.indexOf(undefined);
    const loaded = gap < 0 ? out : out.slice(0, gap);
    return { messages: loaded.filter((m): m is MailMessage => !!m), looked: loaded.length };
  }

  // Do something with the email under discussion; if it isn't clear which that
  // is, ask rather than guess.
  private async withFocus(act: (n: Noted) => Promise<Turn>): Promise<Turn> {
    if (this.open) return act(note(this.open));
    const options = this.mentioned.map((id) => this.summaryOf(id)).filter((m): m is MailSummary => !!m);
    const go = async (m: MailSummary) => {
      const message = await this.fetch(m);
      this.enter(message, this.list.findIndex((r) => r.id === m.id));
      return act(note(message));
    };
    if (options.length === 1) return go(options[0]);
    if (options.length > 1) return this.askWhich(options, go);
    return { say: "I'm not sure which email you mean. Say a name, or 'check my email' to hear what's new." };
  }

  private askWhich(options: MailSummary[], act: Choice['act'], asked = 0): Turn {
    this.choice = { options, act, asked };
    const names = options.map((m) => `${spokenName(m.from)}${about(m) ? `, about ${about(m)}` : ''}`);
    return { say: `Do you mean ${names.slice(0, -1).join('; ')}; or ${names[names.length - 1]}?` };
  }

  private async answerChoice(choice: Choice, said: string, local: Command | null): Promise<Turn | null> {
    if (local && !['open', 'find', 'gist', 'other', 'yes', 'check_tabs'].includes(local.kind)) return null;
    const i = pick(choice.options, said);
    if (i >= 0) return choice.act(choice.options[i]);
    // Neither of those, but one Tyto knows about.
    const known = this.known();
    const j = local?.kind === 'yes' ? -1 : pick(known, said);
    if (j >= 0) return choice.act(known[j]);
    if (local?.kind === 'yes' && !choice.asked) return this.askWhich(choice.options, choice.act, 1);
    return null;
  }

  // The newest email from someone, or a question if two people fit the name.
  private async bySender(name: string, act: Choice['act']): Promise<Turn | null> {
    const among = (found: MailSummary[]): Promise<Turn> | Turn => {
      const people = found.filter((m, i) => found.findIndex((o) => !differentSenders(o, m, name)) === i);
      return people.length > 1 ? this.askWhich(people.slice(0, 4), act) : act(found[0]);
    };
    const known = this.known().filter((m) => isFrom(m, name));
    const talkedAbout = known.filter((m) => m.id === this.open?.id || this.mentioned.includes(m.id));
    if (talkedAbout.length) return among(talkedAbout);
    if (known.length) return among(known);
    const refs = await this.deps.mail.search(`from:${/\s/.test(name) ? `"${name}"` : name} -in:sent`, 5);
    if (!refs.length) return null;
    const found = await this.deps.mail.summaries(refs);
    return found.length ? among(found) : null;
  }

  // ─── Saying what an email is about ─────────────────────────────────────────

  private async gist(sender?: string): Promise<Turn> {
    if (!sender) return this.withFocus((n) => this.tellGist(n));
    const turn = await this.bySender(sender, async (m) => {
      const message = await this.fetch(m);
      this.enter(message, this.list.findIndex((r) => r.id === m.id));
      return this.tellGist(note(message));
    });
    return turn ?? { say: `I couldn't find any email from ${sender}.` };
  }

  private async tellGist(n: Noted): Promise<Turn> {
    if (this.readsInFull || this.gistOf === n.message.id) return this.readOpen(0);
    const { say, whole } = this.mainPoint(n);
    if (whole) {
      // Hearing all of it counts as reading it; being cut off doesn't.
      const id = n.message.id;
      const readable = this.openHasReadableText;
      return { say, onSpoken: (outcome) => { if (outcome === 'done' && readable && this.open?.id === id) this.markHeard(); } };
    }
    this.gistOf = n.message.id;
    this.expect = 'read_full';
    return { say: `${say} Want the whole email?` };
  }

  private get readsInFull(): boolean {
    return this.inFull ?? this.deps.reading?.inFull() ?? false;
  }

  private mainPoint(n: Noted): { say: string; whole: boolean } {
    const { message, digest } = n;
    const body = toSpeakable(message.body);
    const when = spokenTime(message.date, this.now);
    const files = message.attachments?.length ?? 0;
    if (!body) return { say: `From ${spokenName(message.from)}, ${when}. ${unreadableBody(message)}`, whole: true };
    if (body.length <= SHORT_EMAIL) {
      const also = files ? ` It also has ${files === 1 ? 'an attachment' : `${files} attachments`}, which I can't read yet.` : '';
      return { say: `${spokenName(message.from)} wrote, ${when}: “${body}” That's the whole message.${also}`, whole: true };
    }
    const point = digest.points[0];
    if (point) return { say: `${pointLine(n, point, this.now, false)} That's one line from a longer email.`, whole: false };
    const start = clip(digest.sentences[0] ?? body);
    const what = digest.bulk ? `This looks like an automated email from ${spokenName(message.from)}${about(message) ? `, about ${about(message)}` : ''}.` : `${spokenName(message.from)} wrote a longer email, ${when}${about(message) ? `, about ${about(message)}` : ''}.`;
    return { say: `${what} I didn't spot a question or a deadline in it. It starts: “${start.text}”`, whole: false };
  }

  // Tyto can quote an email; it can't know what someone had in mind.
  private meaningOf({ message, digest }: Noted): string {
    const point = digest.points[0];
    const name = spokenName(message.from);
    if (!point) return `I can't tell you what ${name} meant, only what they wrote, and no one line stands out. I can read it again, or you could ask them.`;
    return `I can't be sure what ${name} meant, but this is the line that stands out, with what's around it: “${around(digest, point.index)}” If it's still unclear, you could reply and ask.`;
  }

  private answerAbout(n: Noted, aspect: 'when' | 'need' | 'who'): string {
    const { message, digest } = n;
    const name = spokenName(message.from);
    const sent = spokenTime(message.date, this.now);
    if (aspect === 'who') return `It's from ${name}${message.from?.name ? `, at ${message.from.email}` : ''}, sent ${sent}.`;
    const quotes = aspect === 'when'
      ? dateSentences(digest).slice(0, 2)
      : digest.points.filter((p) => p.kind !== 'change').slice(0, 2).map((p) => p.quote);
    if (!quotes.length) {
      return aspect === 'when'
        ? `I don't see a date or time in ${name}'s email. It was sent ${sent}.`
        : `I don't see a question or a request in ${name}'s email, but I could be missing something. I can read it all if you like.`;
    }
    // "Tomorrow" only means something if you know when it was written.
    return `${name} wrote, ${sent}: ${quotes.map((q) => `“${q}”`).join(' And: ')}`;
  }

  private async other(): Promise<Turn> {
    const current = this.open?.id;
    const others = this.mentioned.filter((id) => id !== current);
    const id = current && others.length === 1 ? others[0] : undefined;
    const back = !id && current ? this.visited[this.visited.length - 1] : undefined;
    const ref = id ? (this.list.find((r) => r.id === id) ?? this.summaryOf(id)) : back;
    if (ref) return this.openMessage(ref, this.list.findIndex((r) => r.id === ref.id));
    if (!current) return this.withFocus(async () => this.readOpen(0));
    return { say: "I'm not sure which other one you mean. Say a name or a number." };
  }

  // Unread mail in the tabs not listed yet; partial failures are reported rather
  // than hiding available tabs or claiming the inbox is empty.
  private async unreadTabs(): Promise<{ tabs: TabUnread[]; failed: Tab[]; authError: GmailError | null; firstError: unknown }> {
    const remaining = TABS.filter((t) => !this.heardTabs.has(t));
    const settled = await Promise.allSettled(
      remaining.map(async (tab) => ({ tab, ...(await this.deps.mail.unreadInTab(tab, 50)) })),
    );
    const tabs: TabUnread[] = [];
    const failed: Tab[] = [];
    let authError: GmailError | null = null;
    let firstError: unknown = null;
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        if (result.value.refs.length > 0) tabs.push(result.value);
      } else {
        failed.push(remaining[i]);
        if (firstError === null) firstError = result.reason;
        if (result.reason instanceof GmailError && (result.reason.code === 'signed_out' || result.reason.code === 'auth')) {
          authError ??= result.reason;
        }
      }
    });
    return { tabs, failed, authError, firstError };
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
    const { tabs, failed, authError } = await this.unreadTabs();
    if (authError) throw authError;
    if (!tabs.length) {
      if (failed.length) {
        return { say: `I couldn't check ${describeTabNames(failed)} right now. Try again in a moment.` };
      }
      return { say: 'No more unread email in your other tabs.' };
    }
    tabs.forEach((t) => this.heardTabs.add(t.tab));
    this.setList('unread', tabs.flatMap((t) => t.refs), tabs.some((t) => t.hasMore), ' in your other tabs');
    const turn = await this.listPage('From your other tabs:');
    if (failed.length) {
      return { ...turn, say: `${turn.say} I couldn't check ${describeTabNames(failed)} right now.` };
    }
    return turn;
  }

  // The unread list ran out. Say so, and offer whatever other tabs still hold.
  private async endOfList(): Promise<Turn> {
    const done = this.listHasMore
      ? "That's the last one I loaded. Say 'check my email' to get the rest."
      : `That was the last unread email${this.listPlace}.`;
    const { tabs, failed, authError } = await this.unreadTabs();
    if (authError) throw authError;
    if (!tabs.length) {
      if (failed.length === TABS.length) return { say: `${done} I couldn't check your other tabs just now.` };
      if (failed.length) return { say: `${done} I couldn't check ${describeTabNames(failed)} just now.` };
      return { say: done };
    }
    this.expect = 'read_tabs';
    const unavailable = failed.length ? ` I couldn't check ${describeTabNames(failed)} just now.` : '';
    return { say: `${done} You also have ${describeTabs(tabs)}.${unavailable} Want me to read ${isSingle(tabs) ? 'it' : 'them'}?` };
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
    // They tapped while emails were being read one after another, and now want
    // it to go on.
    if (this.heldStream) this.nonStop = true;
    this.heldStream = false;
    if (this.open && this.openInterrupted) return this.readOpen(this.openResumePart, this.openResumeWord);
    if (this.open && this.nonStop && this.partIndex >= this.parts.length - 1) return (await this.advance()) ?? { say: '' };
    if (this.open && this.partIndex < this.parts.length - 1) return this.readOpen(this.partIndex + 1);
    if (this.list.length && this.listedUpTo < this.list.length) return this.listPage('');
    if (this.open && this.openIndex >= 0 && this.openIndex < this.list.length - 1) return this.next();
    if (!this.list.length) return { say: "Say 'check my email' to hear what's new." };
    return this.listKind === 'unread' ? this.endOfList() : { say: "That's everything in the list." };
  }

  // After a pause, "resume" goes back to the email that was open. Unlike
  // "continue" it never moves on to another one.
  private resume(): Turn | Promise<Turn> {
    if (!this.open) return this.list.length ? { say: this.place() } : { say: "There's nothing paused. Say 'check my email' to hear what's new." };
    if (this.openInterrupted || this.partIndex < this.parts.length - 1) return this.continue();
    return { say: `${this.place()} You've heard all of it. Say next, reply, or read it again.` };
  }

  private async readAll(): Promise<Turn> {
    if (!this.list.length) {
      const found = await this.findUnread();
      if ('say' in found) return found;
    }
    // One they've only heard the main point of still gets read.
    const from = this.open && this.openIndex >= 0 ? this.openIndex + (this.gistOf === this.open.id ? 0 : 1) : 0;
    if (from >= this.list.length) return this.endOfList();
    this.nonStop = true;
    this.heldStream = false;
    this.leadIn = "I'll read them one after another. Tap the screen to stop. ";
    return this.openAt(from);
  }

  private async openAt(index: number): Promise<Turn> {
    if (!this.list.length) {
      // "Number three" without a list: check the inbox first, then open it.
      const listed = await this.findUnread();
      if ('say' in listed) return listed;
    }
    if (index < 0) return { say: "That's the first one." };
    if (index >= this.list.length) {
      return { say: this.list.length === 1 ? 'There is only one email in the list.' : `There are only ${this.list.length} in the list.` };
    }
    return this.openMessage(this.list[index], index);
  }

  private async openMessage(ref: MessageRef, index: number, goingBack = false, stale: () => boolean = () => false): Promise<Turn> {
    const message = await this.fetch(ref);
    if (stale()) return { say: '', quiet: true };
    this.enter(message, index, goingBack);
    this.openUnheard = true;
    // Never mark read on fetch — mark read only after verified final playback
    // completes ('done') or when the user explicitly asks.
    return this.readOpen(0);
  }

  private markHeard(): void {
    const m = this.open!;
    if (this.openMarkedRead || !m.unread || !this.deps.account.canModify()) return;
    const set = (unread: boolean) => {
      this.cache.set(m.id, { ...m, unread });
      if (this.open?.id === m.id) {
        this.open = { ...this.open, unread };
        this.openMarkedRead = !unread;
      }
    };
    set(false);
    this.deps.mail.markRead(m.id).catch(() => set(true));
  }

  private headerOf(m: MailMessage): string {
    return `From ${spokenName(m.from)}, ${spokenTime(m.date, this.now)}. Subject: ${shortSubject(m.subject, 20)}. `;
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

  private readOpen(part: number, fromWord = 0): Turn {
    const m = this.open!;
    const from = fromWord > 0 ? sentenceStart(this.parts[part], fromWord) : 0;
    this.partIndex = part;
    if (part === 0) this.gistOf = null;
    this.openResumePart = part;
    this.openInterrupted = false;
    const leadIn = this.leadIn;
    this.leadIn = '';
    const header = part === 0 && from === 0 ? this.headerOf(m) : '';
    const isLast = part >= this.parts.length - 1;
    let tail = '';
    const nonStop = this.nonStop;
    if (nonStop) {
      // Nothing to ask: the next part or email follows by itself.
    } else if (!isLast) {
      this.expect = 'keep_reading';
      tail = ' That\'s part of a long email. Want me to keep going?';
    }
    // Stop cleanly at the end of an email: no unsolicited menus or closing questions.
    void this.hintsGiven;
    const msgId = m.id;
    const shouldMarkRead = isLast && m.unread && this.openHasReadableText && !this.openMarkedRead && this.deps.account.canModify();
    const lead = `${leadIn}${header}`;
    const text = from > 0 ? this.parts[part].split(/\s+/).filter(Boolean).slice(from).join(' ') : this.parts[part];
    return {
      say: `${lead}${text}${tail}`,
      ...(nonStop ? { then: 'advance' as const } : {}),
      onSpoken: (outcome, words) => {
        if (this.open?.id !== msgId) return;
        this.openUnheard = false;
        this.openPaused = outcome === 'cancelled' || outcome === 'interrupted';
        if (nonStop && outcome === 'stopped') this.heldStream = true;
        if (outcome !== 'done') this.nonStop = false;
        if (outcome === 'done') {
          this.openInterrupted = false;
          this.openResumePart = part;
          if (shouldMarkRead && !this.openMarkedRead) {
            this.markHeard();
          }
        } else {
          // Interruption, failure, timeout, or uncertain silence: keep unread
          // and preserve this exact part so "continue" picks up here.
          this.openInterrupted = true;
          this.openResumePart = part;
          this.openResumeWord = from + Math.max(0, (words ?? 0) - countWords(lead));
        }
      },
    };
  }

  private async markOpenRead(): Promise<Turn> {
    if (!this.open) return { say: 'Open an email first, then say mark as read.' };
    if (!this.deps.account.canModify()) {
      return { say: "I don't have permission to change your inbox yet. Sign out and sign back in to allow Gmail changes." };
    }
    await this.deps.mail.markRead(this.open.id);
    this.openMarkedRead = true;
    return { say: 'Marked as read.' };
  }

  private async dismissPendingSend(): Promise<Turn> {
    if (!this.unresolvedPendingSend) {
      return { say: 'There is no send warning to clear. What would you like to do?' };
    }
    await this.clearPendingSend();
    return { say: 'Okay, warning cleared. What next?' };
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
    const before = this.visited.pop();
    if (before) return this.openMessage(before, this.list.findIndex((r) => r.id === before.id), true);
    if (!this.open || this.openIndex <= 0) return { say: this.list.length ? "That's the first one." : "There's nothing before this." };
    const ref = this.list[this.openIndex - 1];
    return this.openMessage(ref, this.openIndex - 1, true);
  }

  // "The email from Sarah" opens her latest. Anything with a topic ("emails
  // from Sarah about dinner", "the lease") searches all mail and reads the
  // matches out as a numbered list — or opens the one match directly.
  private async find(sender?: string, about?: string, stale: () => boolean = () => false): Promise<Turn> {
    const from = sender ? `from:${/\s/.test(sender) ? `"${sender}"` : sender}` : '';
    const query = [from, about ?? '', '{in:inbox -in:sent} -in:chats'].filter(Boolean).join(' ');
    const describe = [about ? `about ${about}` : '', sender ? `from ${sender}` : ''].filter(Boolean).join(' ');
    if (!about && sender) {
      const refs = await this.deps.mail.search(query, 8);
      if (stale()) return { say: '', quiet: true };
      if (!refs.length) return { say: `I couldn't find any email ${describe}.` };
      if (refs.length === 1) {
        return this.openMessage(refs[0], this.list.findIndex((r) => r.threadId === refs[0].threadId), false, stale);
      }
      const summaries = await this.deps.mail.summaries(refs);
      if (stale()) return { say: '', quiet: true };
      for (const s of summaries) this.summaries.set(s.id, s);
      const people = summaries.filter((m, i) => summaries.findIndex((o) => !differentSenders(o, m, sender)) === i);
      if (people.length > 1) {
        const opts = people.slice(0, 4);
        this.mentioned = opts.map((m) => m.id);
        this.choice = {
          options: opts,
          act: (chosen) => this.openMessage(chosen, this.list.findIndex((r) => r.threadId === chosen.threadId)),
          asked: 0,
        };
        const names = opts.map((m) => spokenName(m.from));
        const question = names.length === 2
          ? `${names[0]} or ${names[1]}?`
          : `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}?`;
        return { say: question };
      }
      return this.openMessage(refs[0], this.list.findIndex((r) => r.threadId === refs[0].threadId), false, stale);
    }
    if (!about) {
      const [ref] = await this.deps.mail.search(query, 1);
      if (stale()) return { say: '', quiet: true };
      if (!ref) return { say: `I couldn't find any email ${describe}.` };
      return this.openMessage(ref, this.list.findIndex((r) => r.threadId === ref.threadId), false, stale);
    }
    const refs = await this.deps.mail.search(query, 20);
    if (stale()) return { say: '', quiet: true };
    if (!refs.length) return { say: `I couldn't find any email ${describe}.` };
    if (refs.length === 1) return this.openMessage(refs[0], -1, false, stale);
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
    const start = async (m: MailSummary) => {
      const message = await this.fetch(m);
      if (this.open?.id !== message.id) this.enter(message, this.list.findIndex((r) => r.id === message.id));
      this.replyingTo = message;
      return this.composer.start({ replyTo: message, message: body });
    };
    if (to) return (await this.bySender(to, start)) ?? this.composer.start({ to, message: body });
    if (!this.open && !this.mentioned.length) {
      return { say: "Open an email first, then say reply. Or say 'email' and a name to write a new one." };
    }
    return this.withFocus((n) => start(n.message));
  }

  private async findExactSentMatch(identifiers: { clientMessageId?: string; sendAttemptId?: string }): Promise<MessageRef | null> {
    const rawMsgId = identifiers.clientMessageId ? stripAngleBrackets(identifiers.clientMessageId) : '';
    if (!rawMsgId) return null;
    const refs = await this.deps.mail.search(`in:sent rfc822msgid:${rawMsgId}`, 5);
    if (!refs.length) return null;
    if (!this.deps.mail.headers) return refs[0];
    const targetMsgId = rawMsgId.toLowerCase();
    const targetAttempt = identifiers.sendAttemptId?.trim().toLowerCase() ?? '';
    for (const ref of refs) {
      const headers = await this.deps.mail.headers(ref.id, ['Message-ID', 'X-Tyto-Send-Id']);
      const msgId = stripAngleBrackets(
        headers.find((h) => h.name.toLowerCase() === 'message-id')?.value ?? '',
      ).toLowerCase();
      const attemptId = (
        headers.find((h) => h.name.toLowerCase() === 'x-tyto-send-id')?.value ?? ''
      ).trim().toLowerCase();
      if (msgId === targetMsgId || (targetAttempt && attemptId === targetAttempt)) {
        return ref;
      }
    }
    return null;
  }

  private async checkSent(draft?: ReadyDraft, identifiers?: SendIdentifiers | null): Promise<Turn> {
    try {
      const targetIds = identifiers ?? (this.unresolvedPendingSend?.clientMessageId
        ? {
            clientMessageId: this.unresolvedPendingSend.clientMessageId,
            sendAttemptId: this.unresolvedPendingSend.sendAttemptId,
          }
        : null);

      if (draft) {
        if (targetIds?.clientMessageId) {
          const matched = await this.findExactSentMatch(targetIds);
          if (matched) {
            await this.clearPendingSend();
            return {
              say: `Confirmed: I found that exact email to ${draft.toName} in your Sent folder. Say "cancel" to discard your draft.`,
            };
          }
          // Not found: preserve uncertainty and never claim it didn't send.
          return {
            say: 'I didn\'t find that exact message in Sent, so I still can\'t be sure it didn\'t send. Say "read it back" then "send anyway", "edit", or "cancel".',
          };
        }
        return {
          say: 'I have no unconfirmed send attempt to match for this draft. Say "read it back", "edit", or "cancel".',
        };
      }

      // Outside compose: if an unresolved pending-send record exists, verify
      // the specific outgoing message before clearing uncertainty.
      if (this.unresolvedPendingSend) {
        if (targetIds?.clientMessageId) {
          const matched = await this.findExactSentMatch(targetIds);
          if (matched) {
            await this.clearPendingSend();
            return { say: 'Confirmed: I found that exact email in your Sent folder. Warning cleared.' };
          }
          return {
            say: 'I didn\'t find that exact message in Sent, so I still can\'t be sure it went out. Say "check sent" again, or "dismiss" to clear this warning.',
          };
        }
        // Legacy record without correlation ID: show latest Sent mail honestly
        // without clearing the warning until the user explicitly dismisses it.
        const refs = await this.deps.mail.search('in:sent', 3);
        if (!refs.length) {
          return { say: 'I didn\'t find recent mail in Sent, so I still can\'t be sure it went out. Say "dismiss" to clear this warning.' };
        }
        const summaries = await this.deps.mail.summaries(refs);
        const lines = summaries.map((s, i) => `${i + 1}, subject: ${shortSubject(s.subject)}, ${spokenTime(s.date, this.now)}.`);
        return { say: `Latest sent mail: ${lines.join(' ')} I can't match the exact message automatically. Say "dismiss" to clear the warning.` };
      }

      const refs = await this.deps.mail.search('in:sent', 3);
      if (!refs.length) {
        return { say: 'I didn\'t find any recent emails in your Sent folder.' };
      }
      const summaries = await this.deps.mail.summaries(refs);
      const lines = summaries.map((s, i) => `${i + 1}, subject: ${shortSubject(s.subject)}, ${spokenTime(s.date, this.now)}.`);
      return { say: `Your latest sent mail: ${lines.join(' ')}` };
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth')) throw e;
      return {
        say: draft
          ? 'I couldn\'t check Sent right now. Draft kept. Say "check sent", "read it back", or "cancel".'
          : 'I couldn\'t check your Sent folder right now. Try again in a moment.',
      };
    }
  }

  private async send(draft: ReadyDraft, identifiers: SendIdentifiers): Promise<Turn> {
    if (this.sendInFlight) {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    this.sendInFlight = true;
    await this.recordPendingSend('in_flight', !!draft.reply, identifiers);
    this.emitSend('pending', draft, identifiers);
    try {
      await this.deps.mail.send(
        {
          to: draft.to,
          subject: draft.subject,
          body: draft.body,
          inReplyTo: draft.reply?.messageId,
          references: draft.reply?.references,
          clientMessageId: identifiers.clientMessageId,
          sendAttemptId: identifiers.sendAttemptId,
        },
        draft.reply?.threadId,
      );
      this.composer.markSent();
      // Before the pending record goes: if Tyto dies between the two, the worst
      // case is an extra "check sent", never a sent draft offered again.
      await this.keepDraft();
      await this.clearPendingSend();
      this.deps.onSendAccepted?.();
      this.emitSend('accepted', draft, identifiers);
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'signed_out' || e.code === 'auth')) {
        this.composer.markSendFailed({ ambiguous: false });
        await this.clearPendingSend();
        this.emitSend('rejected', draft, identifiers);
        return { say: `${e.spoken} I've kept your draft.`, then: 'end' };
      }
      if (e instanceof GmailError && e.code === 'in_flight') {
        this.composer.markSendFailed({ ambiguous: true, identifiers });
        await this.recordPendingSend('uncertain', !!draft.reply, identifiers);
        this.emitSend('unknown', draft, identifiers);
        return { say: e.spoken };
      }
      // Network drops, timeouts, 5xx or unknown errors may have reached Gmail;
      // keep the draft and explain duplicate risk before any deliberate resend.
      const ambiguous = !(e instanceof GmailError) || e.code === 'network' || e.code === 'server' || e.code === 'unknown';
      this.composer.markSendFailed({ ambiguous, identifiers });
      if (ambiguous) {
        await this.recordPendingSend('uncertain', !!draft.reply, identifiers);
        this.emitSend('unknown', draft, identifiers);
        if (e instanceof GmailError && e.code === 'network') {
          return {
            say: 'Connection dropped. I can\'t tell if that sent. Let\'s check Sent before trying again. I kept your draft. Say "check sent", "read it back", or "cancel".',
          };
        }
        return {
          say: 'I can\'t tell if that sent. Let\'s check Sent before trying again. I kept your draft. Say "check sent", "read it back", or "cancel".',
        };
      }
      await this.clearPendingSend();
      this.emitSend('rejected', draft, identifiers);
      return { say: `${e.spoken} Your draft is safe. Say "read it back", "edit", or "cancel".` };
    } finally {
      this.sendInFlight = false;
    }
    return this.receipt(draft.reply ? `Sent your reply to ${draft.toName}.` : `Sent to ${draft.toName}.`);
  }

  private async archiveOrTrash(kind: 'archive' | 'trash'): Promise<Turn> {
    if (!this.open && this.mentioned.length) return this.withFocus(() => this.archiveOrTrash(kind));
    if (!this.open) return { say: `Open an email first, then say ${kind === 'archive' ? 'archive' : 'delete'}.` };
    if (!this.deps.account.canModify()) {
      return { say: "I don't have permission to change your inbox yet. Say 'sign out', then sign back in and allow Tyto to manage your email." };
    }
    const { threadId } = this.open;
    if (kind === 'archive') await this.deps.mail.archive(threadId);
    else await this.deps.mail.trash(threadId);
    this.lastAction = { kind, threadId };
    this.composer.forgetThrown();
    const done = kind === 'archive' ? 'Archived.' : 'Moved to the trash.';
    const hasNext = this.openIndex >= 0 && this.openIndex < this.list.length - 1;
    if (hasNext) this.expect = 'read_first';
    return { say: `${done}${hasNext ? ' Want to hear the next one?' : ''} Say undo if that was a mistake.` };
  }

  private async undo(): Promise<Turn> {
    const draft = this.composer.recover();
    if (draft) return draft;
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
