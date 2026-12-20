import { AI_LIMITS, type AiClient, type Draft } from '../ai/client';
import type { Contact } from '../gmail/contacts';
import { clearWinner, joinSpelledLetters, looksLikeEmail, spokenToEmail } from '../gmail/contacts';
import type { MailMessage } from '../gmail/api';
import { createSendIdentifiers, replySubject } from '../gmail/mime';
import { callThem, describePeople, fullSpokenAddress, narrow, searchableHint, splitPerson, wrongPerson } from '../gmail/people';
import { spokenName, toSpeakable } from '../gmail/text';
import type { SpeakOutcome } from '../voice/speaker';
import { matchCommand, normalize } from './commands';
import { unsaidNote } from './drift';
import type { InputMeta, Turn } from './types';
import type { DraftStage, DraftView } from './view';

export interface ContactsDeps {
  find(name: string, hint?: string): Promise<Contact[]>;
  cached(name: string): Promise<Contact | null>;
  remember(name: string, contact: Contact): Promise<void>;
}

export interface ReplyContext {
  threadId: string;
  messageId: string;
  references: string;
  originalSubject: string;
}

export interface ReadyDraft extends Draft {
  to: string;
  toName: string;
  reply: ReplyContext | null;
}

export interface SendIdentifiers {
  sendAttemptId: string;
  clientMessageId: string;
}

// What is kept on the phone so a draft survives Tyto being closed.
export interface SavedDraft {
  step: 'message' | 'body' | 'confirm';
  draft: ReadyDraft;
  original: string;
  held: string;
  replyNote: string;
  duplicateRisk: boolean;
  attempt: SendIdentifiers | null;
}

export type ComposeOutcome =
  | { turn: Turn }
  | { send: ReadyDraft; identifiers: SendIdentifiers; duplicateConfirmed?: boolean }
  | { checkSent: { draft: ReadyDraft; identifiers: SendIdentifiers | null } };

type Step = 'to' | 'pick' | 'message' | 'confirm' | 'change' | 'subject' | 'body' | 'sending';

// Only whole explicit local commands may authorize sending.
const SEND = new Set(['send', 'send it', 'send now']);
// Explicit duplicate-risk confirmation required after an uncertain send.
const RESEND_ANYWAY = new Set(['send anyway', 'send it anyway', 'resend anyway', 'resend it anyway', 'send duplicate', 'send it again anyway']);
// Non-authorizing affirmatives are handled locally so they never send and never
// risk being misinterpreted by AI as an edit or send.
const NON_AUTHORIZING_AFFIRMATIVES = new Set([
  'yes', 'yeah', 'yep', 'yup', 'ya', 'yah', 'sure', 'ok', 'okay', 'alright', 'all right',
  'looks good', 'that looks good', 'it looks good', 'sounds good', 'that sounds good', 'it sounds good',
  'good', 'great', 'perfect', 'fine', 'nice', 'go ahead', 'do it', 'yep go ahead', 'yes go ahead',
  'confirm', 'approved', 'approve', 'correct', 'right', "that's right", "that's good", 'ship it',
]);
// Negated or qualified send utterances ("don't send", "send it tomorrow",
// "send it to Alex instead") must never trigger delivery or mutate the body.
const BLOCKED_SEND_PHRASE = /\b(?:don't|do not|dont|never|not)\s+send\b|^(?:(?:wait|no|please|actually)\s+)*send\b/;
// Starts another email; it must not be mistaken for an answer about this one.
const NEW_EMAIL = /^(?:please )?send (?:an?|another|a new) (?:e-?mail|message|note) to /;
const CHANGE_PART = /^(?:the )?(?:subject(?: line)?|message|body|whole message|text|e-?mail)$/;
const CANCEL = new Set(['cancel', 'cancel it', 'cancel that', 'cancel the email', 'forget it', 'forget about it', 'discard', 'discard it', 'delete the draft', 'throw it away', 'scrap it', 'delete it', 'delete that']);
const CANCEL_PENDING_SEND = new Set(['never mind', 'nevermind', "don't send", "don't send it", 'do not send', 'do not send it']);
const PAUSE_DRAFT = new Set(['stop', 'stop talking', 'stop reading', 'wait', 'hold on']);
const READ_BACK = new Set(['read it', 'read it back', 'read it again', 'read that back', 'read me the draft', 'read the draft', 'read back', 'repeat', 'repeat it', 'say it again', 'what does it say', 'how does it sound', 'again', 'what did you write', 'read it to me']);
const CHECK_SENT = new Set(['check sent', 'check my sent', 'check sent folder', 'check my sent folder', 'check sent mail', 'check sent email', 'check sent emails', 'did it send', 'did that send', 'did it go through', 'did that go through', 'was it sent']);
const VERIFY_ADDRESS = new Set([
  'spell', 'spell it', 'spell the address', 'spell email', 'spell the email', 'spell their address',
  'spell recipient', 'spell the recipient', 'verify address', 'verify the address', 'check address',
  'check the address', 'read the address', 'what is the address', "what's the address",
  'who is it going to', "who's it going to", 'which address', 'which email',
]);
const SPELL_SUBJECT = new Set(['spell subject', 'spell the subject', 'spell subject line', 'spell the subject line']);
const USE_ORIGINAL = new Set(['original', 'use original', 'use my original words', 'keep my original words', 'revert', 'undo edit']);
const CHANGE = new Set(['change', 'change it', 'edit', 'edit it', 'make a change', 'fix it', 'fix', 'revise', 'revise it', 'change something', 'i want to change it', 'tweak it', 'no']);
const CHANGE_RECIPIENT = new Set(['change recipient', 'change the recipient', 'different recipient', 'change who it goes to', 'change the person']);
const START_OVER = new Set(['start over', 'redo', 'redo it', 'rewrite it', 'try again', 'say it again from scratch', 'let me say it again', 'let me try again', 'start again']);
// Ends a message that was cut short, using just what was already said.
const USE_HELD = new Set(["that's all", "that's it", "that's everything", "i'm done", 'done', 'finish', 'finished', 'use it', 'use that']);
const HELP = new Set(['help', 'help me', 'what can i say', 'what do i say', 'options', 'what are my options', "i'm lost", "i'm stuck"]);
const LEAVE = new Set(['goodbye', 'bye', 'stop listening', "that's all", "i'm done", 'done for now']);
const LEAVE_FOR_NOW = new Set(['give me a minute', 'give me a moment', 'give me a second', 'give me a bit', 'just a minute', 'just a moment', 'let me think', 'let me think about it', 'save it for later', 'save it', 'keep it for later', 'finish it later', 'not yet']);

// "Go back" while reviewing a draft means the last wording, not the last email.
const UNDO_CHANGE = /^(?:undo|undo (?:that|it|the change|the last change)|(?:put|change|switch) it back|go back|take that back|(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the )?(?:previous|last|earlier|old|other) (?:version|one|wording|draft)(?: better| please)?|(?:leave it )?(?:the way|how|like) it was(?: before)?)$/;
const FIRST_VERSION = /^(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the |my )?(?:original|first)(?: (?:version|one|wording|draft))?(?: better| please)?$/;
// Plainly an edit, so one request to the AI (make it) is enough; no need to
// ask first what they meant. Nothing here can lead to sending.
const EDIT = /^(?:make (?:it|that|this|the)|say\b|add\b|also (?:say|mention|add|tell|ask)|mention|include|put in|change\b.+ (?:to|into|for)\b|change the|replace|swap|remove|take out|leave out|drop the|cut|delete the (?:part|bit|line|sentence|last|first|word)|don't (?:say|mention|include)|shorten|trim|tone (?:it|that) down|soften|(?:a (?:bit|little) )?(?:more|less) \w+|(?:a (?:bit|little) )?(?:shorter|longer|warmer|friendlier|softer|firmer|nicer|simpler|politer)|it should (?:say|be)|instead of|i said\b.+\bnot\b|tell (?:him|her|them) (?:also|too|that))/;
const ASKING = /^(?:(?:ok|okay|yes|yeah|no|actually|wait|um|uh|and|but|hmm|maybe|please|can you|could you|would you|can we|could we|i want to|i'd like to|i want you to|let's|just) )+/;
const GIVE_UP = /\b(?:cancel|delete|discard|forget|scrap|bin|trash|throw|toss|dump|get rid|never ?mind|(?:don't|do not) (?:want|send|bother)|changed my mind)\b/;

const CONFIRM_PROMPT = 'Send it, change it, or cancel?';
const DUPLICATE_CONFIRM_PROMPT = 'Say "check sent", "send anyway", "change it", or "cancel".';
const DUPLICATE_WARNING = 'Warning: your last attempt may already have sent, so sending again could send a duplicate. ';

function draftSnapshot(d: ReadyDraft): string {
  return JSON.stringify([
    d.to,
    d.toName,
    d.subject,
    d.body,
    d.reply?.threadId ?? '',
    d.reply?.messageId ?? '',
    d.reply?.references ?? '',
  ]);
}

function spellLiteral(text: string): string {
  return text
    .split('')
    .map((ch) => {
      if (ch === '@') return 'at';
      if (ch === '.') return 'dot';
      if (ch === '-') return 'dash';
      if (ch === '_') return 'underscore';
      if (ch === '+') return 'plus';
      if (ch === ' ') return 'space';
      return ch;
    })
    .join(' ');
}

function capitalizeSentence(s: string): string {
  const t = s.trim();
  if (!t) return t;
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
}

function fallbackSubject(text: string): string {
  const words = text.replace(/[.!?]+$/, '').split(/\s+/).slice(0, 6).join(' ');
  return capitalizeSentence(words).replace(/[.!?]$/, '');
}

// A new email's words, plus everything they've asked to change since.
interface Work {
  step: Step | null;
  draft: ReadyDraft;
  candidates: Contact[];
  found: Contact[];
  pendingMessage: string;
  askedFor: string;
  versions: Draft[];      // earlier wordings, oldest first
  said: string[];         // what they dictated, then each change they asked for
  unfinished: string;     // a change waiting on a detail only they know
  originalDictation: string;
  held: string;
  replyNote: string;
  // Goes wherever the draft goes: setting it aside must not lose the warning.
  duplicateRisk: boolean;
  lastSendAttempt: SendIdentifiers | null;
}

// The end of a sentence exactly as the recognizer wrote it, given the same
// words normalized. Keeps capitals and punctuation for the AI.
export function asSpoken(original: string, normalizedTail: string): string {
  const words = original.trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const tail = words.slice(i).join(' ');
    if (normalize(tail) === normalizedTail) return tail;
  }
  return normalizedTail;
}

function looksTruncated(source: string, result: string, instruction = ''): boolean {
  const srcLen = source.trim().length;
  const resLen = result.trim().length;
  if (srcLen < 600) return false;
  if (instruction && /\b(?:short|shorter|brief|condense|trim|cut|remove|delete|summar|one sentence|two sentences)\b/i.test(instruction)) {
    return false;
  }
  return resLen < srcLen * 0.35;
}

export class Composer {
  private step: Step | null = null;
  private draft: ReadyDraft = { to: '', toName: '', subject: '', body: '', reply: null };
  private originalDictation = '';
  private held = ''; // dictation cut short by a pause or a call
  private replyNote = ''; // said when replies go somewhere other than the sender
  private candidates: Contact[] = [];
  private found: Contact[] = []; // everyone by the name last asked for
  private pendingMessage = '';
  private askedFor = '';
  private versions: Draft[] = [];
  private said: string[] = [];
  private unfinished = '';
  // Drafts set aside while they do something else, most recent last.
  private parked: Work[] = [];
  // The last draft thrown away, in case "cancel" was misheard.
  private thrown: Work | null = null;
  private draftVersion = 0;
  private turnSeq = 0;
  private readbackTokenSeq = 0;
  private pendingReadback: { token: number; draftVersion: number; snapshot: string } | null = null;
  private completedReadback: { token: number; draftVersion: number; snapshot: string; validTurnSeq: number; completedAt: number } | null = null;
  private lastReadbackOutcome: SpeakOutcome | 'pending' | null = null;
  private lastListenId: number | null = null;
  private duplicateRisk = false;
  private lastSendAttempt: SendIdentifiers | null = null;

  constructor(private contacts: ContactsDeps, private ai: AiClient, private nowFn: () => number = () => Date.now()) {}

  get active(): boolean {
    return this.step !== null;
  }

  get sending(): boolean {
    return this.step === 'sending';
  }

  get hasDuplicateRisk(): boolean {
    return this.duplicateRisk;
  }

  get lastAttemptIdentifiers(): SendIdentifiers | null {
    return this.lastSendAttempt;
  }

  // For the screen. 'ready' uses the same check that lets "send" through, so
  // "Ready to send" can never show for a draft that "send" would refuse.
  view(): DraftView | null {
    if (!this.step) return null;
    const stage: DraftStage =
      this.step === 'to' || this.step === 'pick' ? 'recipient'
        : this.step === 'message' ? 'dictating'
          : this.step === 'sending' ? 'sending'
            : this.canSendCurrentDraft(this.completedReadback, this.turnSeq) ? 'ready'
              : 'review';
    return {
      stage,
      toName: this.draft.toName,
      address: this.draft.to,
      subject: this.draft.subject,
      body: this.draft.body,
      isReply: !!this.draft.reply,
      duplicateRisk: this.duplicateRisk,
    };
  }

  // Where things stand, for deciding whether a remark is about this draft.
  get stage(): 'none' | 'recipient' | 'dictating' | 'review' {
    if (!this.step) return 'none';
    if (this.step === 'to' || this.step === 'pick') return 'recipient';
    return this.step === 'confirm' || this.step === 'change' ? 'review' : 'dictating';
  }

  get isReply(): boolean {
    return !!this.draft.reply;
  }

  // Phrases the draft review always keeps for itself.
  owns(said: string): boolean {
    // Answers to "what should I change?" and "what should I put?".
    if (this.unfinished || (this.step === 'change' && CHANGE_PART.test(said))) return true;
    if (NEW_EMAIL.test(said)) return false;
    return [SEND, RESEND_ANYWAY, NON_AUTHORIZING_AFFIRMATIVES, CANCEL, CANCEL_PENDING_SEND, PAUSE_DRAFT, READ_BACK, CHECK_SENT, VERIFY_ADDRESS, SPELL_SUBJECT, USE_ORIGINAL, CHANGE, CHANGE_RECIPIENT, START_OVER, HELP, LEAVE, LEAVE_FOR_NOW].some((set) => set.has(said))
      || UNDO_CHANGE.test(said) || FIRST_VERSION.test(said) || BLOCKED_SEND_PHRASE.test(said);
  }

  isSend(said: string): boolean {
    return SEND.has(said);
  }

  // ─── Setting a draft aside ─────────────────────────────────────────────────

  get parkedName(): string | null {
    return this.parked.length ? this.parked[this.parked.length - 1].draft.toName || 'someone' : null;
  }

  park(): void {
    if (!this.step) return;
    this.parked.push(this.snapshot());
    this.cancel();
  }

  private snapshot(): Work {
    const {
      step, draft, candidates, found, pendingMessage, askedFor, versions, said, unfinished,
      originalDictation, held, replyNote, duplicateRisk, lastSendAttempt,
    } = this;
    return {
      step, draft, candidates, found, pendingMessage, askedFor, versions, said, unfinished,
      originalDictation, held, replyNote, duplicateRisk, lastSendAttempt,
    };
  }

  // A draft that comes back has not been read out, whatever was true before.
  private bringBack(work: Work): void {
    Object.assign(this, work);
    if (!this.draft.to) this.step = 'to';
    this.draftVersion += 1;
    this.invalidateReview();
  }

  private throwAway(): Turn {
    if (!this.draft.body) {
      this.cancel();
      return { say: 'Okay, cancelled. What next?' };
    }
    this.thrown = { ...this.snapshot(), step: 'confirm', unfinished: '' };
    this.cancel();
    return { say: `Okay, I've thrown that draft away. Say "undo" if that was a mistake. What next?` };
  }

  // Bring back a draft that was thrown away. Read out again, like any other.
  recover(): Turn | null {
    const work = this.thrown;
    if (!work || this.step) return null;
    this.thrown = null;
    this.bringBack(work);
    return this.draft.to ? this.makeReadbackTurn("It's back. ") : this.resumePrompt();
  }

  forgetThrown(): void {
    this.thrown = null;
  }

  // Back to the draft set aside last. Always read out again before it can be sent.
  unpark(): Turn | null {
    if (this.step) return this.resumePrompt();
    const work = this.parked.pop();
    if (!work) return null;
    this.bringBack(work);
    return this.resumePrompt();
  }

  // For the AI's situation line. Generic on purpose: no names or content.
  describe(): string {
    if (!this.step) return '';
    if (this.step === 'sending') return 'Tyto is sending an email.';
    if (this.step === 'to' || this.step === 'pick') return 'Tyto is asking who a new email should go to.';
    if (this.step === 'message') return 'Tyto is waiting for the user to dictate an email.';
    return 'A draft email is ready and Tyto asked whether to send it, change it, or cancel.';
  }

  invalidateReview(): void {
    this.pendingReadback = null;
    this.completedReadback = null;
    this.lastReadbackOutcome = null;
    this.turnSeq += 1;
  }

  resumePrompt(): Turn | null {
    if (!this.step) return null;
    if (this.step === 'sending') {
      return { say: "I'm still sending your email. Please wait a moment." };
    }
    this.invalidateReview();
    const who = this.draft.toName;
    switch (this.step) {
      case 'to':
      case 'pick':
        return { say: 'You were starting an email. Who should it go to?' };
      case 'message':
      case 'body':
        if (this.held) {
          return {
            say: `You were writing to ${who}. So far you said: ${toSpeakable(this.held)}. Say the rest, or say "that's all" to use it as it is.`,
            listen: 'dictation',
          };
        }
        if (this.step === 'message') return { say: `You were writing to ${who}. What should it say?`, listen: 'dictation' };
        this.step = 'confirm';
        return this.makeReadbackTurn(`You have a draft to ${who}. `);
      default:
        this.step = 'confirm';
        return this.makeReadbackTurn(`You have a draft to ${who}. `);
    }
  }

  // Keep words dictated before a pause. They are read out on return, never sent
  // or polished by themselves.
  hold(text: string): void {
    const words = text.trim();
    if (!words || (this.step !== 'message' && this.step !== 'body')) return;
    this.held = this.held ? `${this.held} ${words}` : words;
  }

  // Null when there is nothing worth keeping yet.
  save(): SavedDraft | null {
    // With nothing open, the draft set aside last is the one worth keeping.
    const w = this.step ? this.snapshot() : this.parked[this.parked.length - 1];
    if (!w?.step || !w.draft.to) return null;
    const step = w.step === 'message' || w.step === 'body' ? w.step : 'confirm';
    if (step === 'confirm' && !w.draft.body) return null;
    return {
      step,
      draft: { ...w.draft, reply: w.draft.reply ? { ...w.draft.reply } : null },
      original: w.originalDictation,
      held: w.held,
      replyNote: w.replyNote,
      duplicateRisk: w.duplicateRisk,
      attempt: w.lastSendAttempt,
    };
  }

  load(saved: SavedDraft): void {
    this.restore(saved.draft, { ambiguous: saved.duplicateRisk, identifiers: saved.attempt });
    this.step = saved.step;
    this.originalDictation = saved.original;
    this.held = saved.held;
    this.replyNote = saved.replyNote;
  }

  cancel(): void {
    this.step = null;
    this.held = '';
    this.replyNote = '';
    this.draft = { to: '', toName: '', subject: '', body: '', reply: null };
    this.originalDictation = '';
    this.candidates = [];
    this.found = [];
    this.askedFor = '';
    this.pendingMessage = '';
    this.versions = [];
    this.said = [];
    this.unfinished = '';
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.draftVersion += 1;
    this.invalidateReview();
  }

  markSent(): void {
    this.cancel();
  }

  markSendFailed(opts: { ambiguous?: boolean; identifiers?: SendIdentifiers | null } = {}): void {
    if (!this.draft.to && !this.draft.body) {
      this.cancel();
      return;
    }
    this.step = 'confirm';
    if (opts.ambiguous) {
      this.duplicateRisk = true;
      if (opts.identifiers) this.lastSendAttempt = opts.identifiers;
    } else {
      this.lastSendAttempt = null;
    }
    this.invalidateReview();
  }

  // Put a draft back on the table after a failed send.
  restore(draft: ReadyDraft, opts: { ambiguous?: boolean; identifiers?: SendIdentifiers | null } = {}): void {
    this.draft = { ...draft, reply: draft.reply ? { ...draft.reply } : null };
    this.draftVersion += 1;
    this.step = 'confirm';
    this.duplicateRisk = !!opts.ambiguous;
    this.lastSendAttempt = opts.ambiguous ? (opts.identifiers ?? null) : null;
    this.invalidateReview();
  }

  async start(opts: { to?: string; message?: string; replyTo?: MailMessage }): Promise<Turn> {
    this.cancel();
    this.thrown = null;
    const message = opts.message?.trim() ?? '';
    if (opts.replyTo) {
      this.draft = this.replyDraft(opts.replyTo);
      if (message) return this.writeDraft(message);
      this.step = 'message';
      return { say: `Replying to ${this.draft.toName}. ${this.replyNote}What would you like to say?`, listen: 'dictation' };
    }
    this.pendingMessage = message;
    if (!opts.to) {
      this.step = 'to';
      return { say: 'Who should it go to?' };
    }
    return this.findRecipient(opts.to);
  }

  private replyDraft(m: MailMessage, body = ''): ReadyDraft {
    const target = m.replyTo ?? m.from;
    // Reply-To can point anywhere, and the name alone wouldn't give it away.
    const elsewhere = m.replyTo && m.from && m.replyTo.email.toLowerCase() !== m.from.email.toLowerCase();
    this.replyNote = elsewhere ? `Replies go to a different address, ${fullSpokenAddress(m.replyTo!.email)}. ` : '';
    return {
      to: target?.email ?? '',
      toName: spokenName(target),
      subject: replySubject(m.subject),
      body,
      reply: { threadId: m.threadId, messageId: m.messageId, references: m.references, originalSubject: m.subject },
    };
  }

  // "Reply to that one instead": same words, different email. The new name is
  // read out with the whole message before anything can be sent.
  redirectTo(m: MailMessage): Turn {
    this.draft = this.replyDraft(m, this.draft.body);
    this.newRecipient();
    this.askedFor = '';
    this.found = [];
    this.candidates = [];
    if (this.draft.body) {
      this.step = 'confirm';
      return this.makeReadbackTurn('Switched. ');
    }
    this.step = 'message';
    return { say: `Okay, replying to ${this.draft.toName} instead. ${this.replyNote}What would you like to say?`, listen: 'dictation' };
  }

  // "Send it to Sarah instead": becomes a new email, outside the old thread.
  async redirectToPerson(name: string): Promise<Turn> {
    if (this.draft.reply) this.draft = { ...this.draft, reply: null, subject: this.draft.body ? fallbackSubject(this.draft.body) : '' };
    this.draft.to = '';
    this.draft.toName = '';
    this.replyNote = '';
    this.newRecipient();
    return this.findRecipient(name);
  }

  // Addressed to someone else: nothing said or sent before counts for it.
  private newRecipient(): void {
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.unfinished = '';
    this.invalidateReview();
  }

  private isStaleInput(meta?: InputMeta): boolean {
    if (!meta) return false;
    if (meta.stale) return true;
    if (meta.listenId !== undefined && this.lastListenId !== null && meta.listenId <= this.lastListenId) {
      return true;
    }
    if (this.completedReadback) {
      if (meta.startedAt !== undefined && meta.startedAt < this.completedReadback.completedAt) return true;
      if (meta.heardAt !== undefined && meta.heardAt < this.completedReadback.completedAt) return true;
    }
    return false;
  }

  private verifyAddressTurn(nextHint: string, listen?: 'command' | 'dictation'): Turn {
    const addr = this.draft.to;
    const spoken = fullSpokenAddress(addr);
    const spelled = spellLiteral(addr);
    return {
      say: `Recipient: ${this.draft.toName}, ${spoken}. Spelled: ${spelled}. ${nextHint}`,
      ...(listen ? { listen } : {}),
    };
  }

  async handle(text: string, meta?: InputMeta): Promise<ComposeOutcome> {
    if (meta?.signal?.aborted) {
      return { turn: { say: '', quiet: true } };
    }
    if (this.step === 'sending') {
      return { turn: { say: "I'm still sending your email. Please wait a moment." } };
    }
    if (this.isStaleInput(meta)) {
      this.invalidateReview();
      return {
        turn: {
          say: 'I ignored an earlier voice result, so I didn\'t send it. Say "read it back", "edit", or "cancel".',
        },
      };
    }
    if (meta?.listenId !== undefined) {
      this.lastListenId = meta.listenId;
    }

    const priorTurnSeq = this.turnSeq;
    const currentTurnSeq = ++this.turnSeq;
    const said = normalize(text);
    // Bare "stop"/"wait"/"hold on" outside dictation pauses quietly and keeps
    // the draft intact (and invalidates any pending send approval).
    if (PAUSE_DRAFT.has(said) && this.step !== 'message' && this.step !== 'body') {
      this.invalidateReview();
      return { turn: { say: '', then: 'pause', quiet: true } };
    }
    // They'd rather not make the change after all. The draft stays.
    if (this.step === 'change' && /^(?:never ?mind|forget it|skip it|skip that|leave it|leave it out|i don't know|i don't have it|no)$/.test(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      return { turn: this.makeReadbackTurn("Okay, I've left the draft as it was. ") };
    }
    // During send review, "never mind" / "don't send" cancels pending send
    // approval and keeps the draft intact instead of discarding it.
    if (this.step === 'confirm' && CANCEL_PENDING_SEND.has(said) && this.draft.body) {
      this.invalidateReview();
      return { turn: { say: "Okay, I didn't send it. Your draft is still here." } };
    }
    if (CANCEL.has(said) || (CANCEL_PENDING_SEND.has(said) && this.step !== 'confirm')) {
      return { turn: this.throwAway() };
    }
    if (HELP.has(said)) {
      this.invalidateReview();
      return { turn: this.help() };
    }
    if (SEND.has(said) && (this.step === 'message' || this.step === 'body')) {
      return { turn: {
        say: this.held
          ? `I haven't written that up yet. Say the rest, or say "that's all" and I'll read it back.`
          : "There's nothing to send yet. What would you like to say?",
        listen: 'dictation',
      } };
    }
    if (this.held && (this.step === 'message' || this.step === 'body') && !VERIFY_ADDRESS.has(said)) {
      if (START_OVER.has(said)) return { turn: this.startOver() };
      const whole = USE_HELD.has(said) ? this.held : `${this.held} ${text.trim()}`;
      const wasBody = this.step === 'body';
      const turn = wasBody ? await this.replaceBody(whole, currentTurnSeq) : await this.writeDraft(whole, currentTurnSeq);
      if ((this.step as Step | null) === 'confirm') this.held = '';
      return { turn };
    }
    if (LEAVE.has(said)) {
      this.invalidateReview();
      return { turn: { say: "Okay. I'll keep your draft for now — tap the screen when you want to finish it.", then: 'end' } };
    }
    if (LEAVE_FOR_NOW.has(said)) {
      this.invalidateReview();
      return { turn: { say: "Of course. I'll keep your draft. Tap the screen when you're ready.", then: 'pause' } };
    }

    switch (this.step) {
      case 'to':
        return { turn: await this.onRecipientAnswer(text, currentTurnSeq) };
      case 'pick':
        return { turn: await this.onPick(said, currentTurnSeq) };
      case 'message': {
        if (VERIFY_ADDRESS.has(said) && this.draft.to) {
          return { turn: this.verifyAddressTurn('What should it say?', 'dictation') };
        }
        const switched = await this.switchPerson(said, currentTurnSeq);
        if (switched) return { turn: switched };
        if (this.turnSeq !== currentTurnSeq) {
          return { turn: { say: 'That change is no longer current. Say "read it back" or "cancel".' } };
        }
        return { turn: await this.writeDraft(text, currentTurnSeq) };
      }
      case 'confirm':
        return this.onConfirm(text, said, priorTurnSeq, currentTurnSeq);
      case 'change':
        return { turn: await this.onChange(text, said, currentTurnSeq) };
      case 'subject':
        this.keepVersion();
        this.said.push(text);
        this.draft.subject = capitalizeSentence(text).replace(/[.]$/, '');
        this.draftVersion += 1;
        this.duplicateRisk = false;
        this.lastSendAttempt = null;
        this.step = 'confirm';
        return { turn: this.makeReadbackTurn('Okay. ') };
      case 'body':
        return { turn: await this.replaceBody(text, currentTurnSeq) };
      default:
        this.cancel();
        return { turn: { say: 'I lost track of that email. Say "email" and a name to start again.' } };
    }
  }

  private help(): Turn {
    switch (this.step) {
      case 'to':
        return { say: 'Say a name like "Sarah", spell the name, or say the full email address. Say "cancel" to stop.' };
      case 'pick':
        return { say: `Say the number or a detail like their last name. ${describePeople(this.candidates)}. Or say "cancel".` };
      case 'message':
        return { say: 'Say what you want the email to say. Say "verify address" to check who it goes to, or "cancel".', listen: 'dictation' };
      case 'change':
        return { say: 'Say what to change, like "make it shorter". Or say "subject", "message", "change recipient", "verify address", or "cancel".' };
      default:
        return this.duplicateRisk
          ? { say: 'Say "check sent", "read it back" then "send anyway", "verify address", "edit", or "cancel".' }
          : { say: 'Say "read it back", then "send", "send it", or "send now". Or say "verify address", "edit", "start over", or "cancel".' };
    }
  }

  // ─── Recipient ─────────────────────────────────────────────────────────────

  private async onRecipientAnswer(text: string, expectedTurnSeq: number): Promise<Turn> {
    const startVersion = this.draftVersion;
    const said = normalize(text);
    // People often re-say the whole request ("send an email to Alex about
    // lunch") instead of just the name.
    if (said.split(' ').length > 3 && !spokenToEmail(said)) {
      const local = matchCommand(text);
      if (local?.kind === 'compose' && local.to) {
        if (local.body) this.pendingMessage = local.body;
        return this.findRecipient(local.to, expectedTurnSeq);
      }
      const ai = await this.ai.interpret(text, 'Who should the new email go to?', 'Tyto is asking who a new email should go to.');
      if (this.step !== 'to' || this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
        return { say: 'That request is no longer current.' };
      }
      if (ai?.command.kind === 'compose' && ai.command.to) {
        if (ai.command.body) this.pendingMessage = ai.command.body;
        return this.findRecipient(ai.command.to, expectedTurnSeq);
      }
    }
    const name = said.replace(/^(?:to|it'?s|it is|send it to|email|it goes to)\s+/, '');
    return this.findRecipient(name, expectedTurnSeq);
  }

  private async findRecipient(raw: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    const startVersion = this.draftVersion;
    const asEmail = looksLikeEmail(raw) ? raw.trim().toLowerCase() : spokenToEmail(raw);
    if (asEmail) return this.setRecipient({ name: '', email: asEmail, score: 0 }, raw, expectedTurnSeq);
    const whole = joinSpelledLetters(raw);
    const { name, hint } = splitPerson(whole);
    this.askedFor = name;
    const cached = await this.contacts.cached(whole);
    if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That recipient lookup is no longer current.' };
    }
    if (cached) return this.setRecipient(cached, whole, expectedTurnSeq);
    let matches: Contact[] = [];
    let described: Contact[] = [];
    try {
      matches = await this.contacts.find(name);
      if (hint) described = await this.describedAs(matches, hint);
    } catch {
      if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
        return { say: 'That recipient lookup is no longer current.' };
      }
      this.step = 'to';
      return { say: "I couldn't search your contacts. Say their email address, or try the name again." };
    }
    if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That recipient lookup is no longer current.' };
    }
    if (!matches.length) {
      this.step = 'to';
      return { say: `I couldn't find anyone called ${name} in your email. Say the name again, spell it, or say their email address.` };
    }
    this.found = matches;
    const winner = hint ? (described.length === 1 ? described[0] : null) : clearWinner(matches);
    if (winner) return this.setRecipient(winner, whole, expectedTurnSeq);
    return this.askWhich(described.length ? described : matches);
  }

  private askWhich(people: Contact[]): Turn {
    this.candidates = people.slice(0, 4);
    this.step = 'pick';
    const n = this.candidates.length;
    return { say: n === 1
      ? `I only found ${describePeople(this.candidates).slice(3)}. Say "yes" to write to them, or say another name.`
      : `I found ${n} people called ${this.askedFor}. ${describePeople(this.candidates)}. Which one?` };
  }

  // The first look covers recent mail with that name; someone written to less
  // often may need a search for the description as well.
  private async describedAs(people: Contact[], hint: string): Promise<Contact[]> {
    const here = narrow(people, hint, this.askedFor);
    if (here.length || !searchableHint(hint)) return here;
    return narrow(await this.contacts.find(this.askedFor, hint), hint, this.askedFor);
  }

  // "No, the other Emmanuel", once a name has been read out. Null when they
  // said something else. The message written so far is kept.
  private async switchPerson(said: string, expectedTurnSeq = this.turnSeq): Promise<Turn | null> {
    if (this.draft.reply || !this.askedFor) return null;
    const maybe = /^(?:no|nope|sorry|wait|actually|not|wrong|i mean|i meant|the|that's|it's|a|an|other|another|different)\b/.test(said);
    if (!maybe || said.split(' ').length > 9) return null;
    const startVersion = this.draftVersion;
    // Someone remembered from last time was never looked up.
    if (!this.found.length) this.found = await this.contacts.find(this.askedFor).catch(() => []);
    if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) return null;
    const others = this.found.filter((c) => c.email !== this.draft.to);
    const hint = wrongPerson(said, this.askedFor, () => others);
    if (hint === null) return null;
    const described = hint ? await this.describedAs(others, hint).catch(() => []) : [];
    if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) return null;
    const people = described.length ? described : others;
    if (people.length === 1) return this.setRecipient(people[0], this.askedFor, expectedTurnSeq);
    if (people.length) return this.askWhich(people);
    this.step = 'to';
    return { say: `I don't know another ${this.askedFor}. Say a different name, or their email address.` };
  }

  private async onPick(said: string, expectedTurnSeq: number): Promise<Turn> {
    const startVersion = this.draftVersion;
    const everyone = this.candidates;
    if (everyone.length === 1 && /^(?:yes|yeah|yep|sure|ok|okay|that one|right|correct)$/.test(said)) {
      return this.setRecipient(everyone[0], this.askedFor, expectedTurnSeq);
    }
    const picked = said.split(' ').length > 10 ? [] : await this.describedAs(everyone, said).catch(() => []);
    if (this.step !== 'pick' || this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That selection is no longer current.' };
    }
    if (picked.length === 1) return this.setRecipient(picked[0], this.askedFor, expectedTurnSeq);
    if (picked.length && picked.length < everyone.length) return this.askWhich(picked);
    if (everyone.length === 1) return this.findRecipient(said, expectedTurnSeq);
    return { say: `Say the number, or something about them, like a last name. ${describePeople(everyone)}.` };
  }

  private async setRecipient(contact: Contact, spoken: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    if (spoken && !looksLikeEmail(spoken)) this.contacts.remember(spoken, contact).catch(() => {});
    this.draft.to = contact.email;
    this.draft.toName = callThem(contact, this.found);
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.invalidateReview();
    this.candidates = [];
    if (this.pendingMessage) {
      const message = this.pendingMessage;
      this.pendingMessage = '';
      return this.writeDraft(message, this.turnSeq);
    }
    if (this.draft.body) {
      this.step = 'confirm';
      return this.makeReadbackTurn();
    }
    void expectedTurnSeq;
    this.step = 'message';
    return { say: `An email to ${this.draft.toName}. What should it say?`, listen: 'dictation' };
  }

  // ─── Drafting ──────────────────────────────────────────────────────────────

  // Only the user's own words go to the AI — not the recipient, not the email
  // being answered. Never silently truncate long dictation.
  private async polish(dictation: string): Promise<{ draft: Draft; notice: string }> {
    const clean = dictation.trim();
    const fallback: Draft = { subject: fallbackSubject(clean), body: capitalizeSentence(clean) };
    if (clean.length > AI_LIMITS.dictation) {
      return { draft: fallback, notice: 'That was too long for AI polishing, so I kept all of your exact words. ' };
    }
    const drafted = await this.ai.draftEmail({ dictation: clean, isReply: !!this.draft.reply });
    if (!drafted) return { draft: fallback, notice: '' };
    if (looksTruncated(clean, drafted.body)) {
      return { draft: fallback, notice: 'AI cut part of your message, so I kept all of your exact words instead. ' };
    }
    return { draft: drafted, notice: '' };
  }

  private async writeDraft(dictation: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    if (!dictation.trim()) {
      this.step = 'message';
      return { say: 'What should the email say?', listen: 'dictation' };
    }
    const startVersion = this.draftVersion;
    const { draft: drafted, notice } = await this.polish(dictation);
    if (this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That draft is no longer current.' };
    }
    this.originalDictation = dictation.trim();
    this.said = [dictation];
    this.draft.body = drafted.body;
    this.draft.subject = this.draft.reply ? replySubject(this.draft.reply.originalSubject) : drafted.subject;
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.step = 'confirm';
    return this.makeReadbackTurn(notice);
  }

  private async replaceBody(text: string, expectedTurnSeq: number): Promise<Turn> {
    const startVersion = this.draftVersion;
    const { draft: polished, notice } = await this.polish(text);
    if (this.step !== 'body' || this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That edit is no longer current. Say "read it back" or "cancel".' };
    }
    this.keepVersion();
    this.said = [text];
    this.originalDictation = text.trim();
    this.draft.body = polished.body;
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.step = 'confirm';
    return this.makeReadbackTurn(notice || 'Okay. ');
  }

  // Always names the recipient and gives the whole message: this is what they
  // are agreeing to when they say "send".
  readback(): string {
    const body = toSpeakable(this.draft.body);
    const note = unsaidNote(`${this.draft.reply ? '' : this.draft.subject}\n${this.draft.body}`, this.said.join(' '));
    const check = this.said.length && note ? `${note} ` : '';
    const warning = this.duplicateRisk ? DUPLICATE_WARNING : '';
    const prompt = this.duplicateRisk ? DUPLICATE_CONFIRM_PROMPT : CONFIRM_PROMPT;
    if (this.draft.reply) return `${warning}Your reply to ${this.draft.toName}. ${this.replyNote}Subject: ${this.draft.subject}. ${body} ${check}${prompt}`;
    return `${warning}To ${this.draft.toName}. Subject: ${this.draft.subject}. ${body} ${check}${prompt}`;
  }

  private keepVersion(): void {
    if (this.draft.body) this.versions.push({ subject: this.draft.subject, body: this.draft.body });
  }

  private goBack(toFirst: boolean): Turn {
    const version = toFirst ? this.versions[0] : this.versions[this.versions.length - 1];
    if (!version) return this.makeReadbackTurn('This is the first version. ');
    this.versions = toFirst ? [] : this.versions.slice(0, -1);
    // Keep the change they took back out of later edits.
    this.said = toFirst ? this.said.slice(0, 1) : this.said.slice(0, -1);
    this.draft.body = version.body;
    if (!this.draft.reply) this.draft.subject = version.subject;
    this.draftVersion += 1;
    this.step = 'confirm';
    return this.makeReadbackTurn(`Back to the ${toFirst ? 'first' : 'earlier'} version. `);
  }

  private makeReadbackTurn(prefix = ''): Turn {
    this.completedReadback = null;
    this.turnSeq += 1;
    const token = ++this.readbackTokenSeq;
    const version = this.draftVersion;
    const snapshot = draftSnapshot(this.draft);
    const issuedTurnSeq = this.turnSeq;
    this.pendingReadback = { token, draftVersion: version, snapshot };
    this.lastReadbackOutcome = 'pending';
    return {
      say: `${prefix}${this.readback()}`,
      allowVoiceBargeIn: false,
      onSpoken: (outcome: SpeakOutcome) => {
        this.recordReadbackOutcome(token, version, snapshot, issuedTurnSeq, outcome);
      },
    };
  }

  private recordReadbackOutcome(
    token: number,
    version: number,
    snapshot: string,
    issuedTurnSeq: number,
    outcome: SpeakOutcome,
  ): void {
    if (!this.pendingReadback || this.pendingReadback.token !== token) return;
    if (this.step !== 'confirm' || this.draftVersion !== version || draftSnapshot(this.draft) !== snapshot) return;
    if (this.turnSeq !== issuedTurnSeq) return;
    this.pendingReadback = null;
    this.lastReadbackOutcome = outcome;
    // Only verified 'done' playback authorizes the next turn to send.
    if (outcome === 'done') {
      this.completedReadback = {
        token,
        draftVersion: version,
        snapshot,
        validTurnSeq: issuedTurnSeq,
        completedAt: this.nowFn(),
      };
    } else {
      this.completedReadback = null;
    }
  }

  private canSendCurrentDraft(
    review: { token: number; draftVersion: number; snapshot: string; validTurnSeq: number; completedAt: number } | null,
    priorTurnSeq: number,
  ): boolean {
    if (!review) return false;
    if (this.step !== 'confirm') return false;
    if (review.validTurnSeq !== priorTurnSeq) return false;
    if (review.draftVersion !== this.draftVersion) return false;
    if (review.snapshot !== draftSnapshot(this.draft)) return false;
    if (!this.draft.to.trim() || !this.draft.body.trim()) return false;
    if (!this.draft.reply && !this.draft.subject.trim()) return false;
    return true;
  }

  private blockedSendMessage(lastOutcome: SpeakOutcome | 'pending' | null): string {
    if (this.duplicateRisk) {
      return 'That may have already sent, so sending again could send a duplicate. Say "check sent", or "read it back" then "send anyway".';
    }
    if (lastOutcome === 'stopped' || lastOutcome === 'cancelled' || lastOutcome === 'interrupted') {
      return 'I didn\'t finish reading the draft, so I didn\'t send it. Say "read it back", "edit", or "cancel".';
    }
    if (lastOutcome === 'timeout' || lastOutcome === 'uncertain') {
      return 'I couldn\'t confirm the full draft readback, so I didn\'t send it. Say "read it back", "edit", or "cancel".';
    }
    if (lastOutcome === 'failed') {
      return 'I couldn\'t finish reading the draft out loud, so I didn\'t send it. Say "read it back", "edit", or "cancel".';
    }
    if (lastOutcome === 'pending') {
      return 'I haven\'t finished reading the draft back yet, so I didn\'t send it. Say "read it back", "edit", or "cancel".';
    }
    return 'I need to read the current draft back before sending. Say "read it back", "edit", or "cancel".';
  }

  private async onConfirm(text: string, said: string, priorTurnSeq: number, currentTurnSeq: number): Promise<ComposeOutcome> {
    const review = this.completedReadback;
    const lastOutcome = this.lastReadbackOutcome;
    // Consume/invalidate any prior review immediately so a stale turn can never authorize a later send.
    this.completedReadback = null;
    this.pendingReadback = null;
    this.lastReadbackOutcome = null;

    if (CHECK_SENT.has(said)) {
      return {
        checkSent: {
          draft: { ...this.draft, reply: this.draft.reply ? { ...this.draft.reply } : null },
          identifiers: this.lastSendAttempt,
        },
      };
    }
    if (VERIFY_ADDRESS.has(said)) {
      return {
        turn: this.verifyAddressTurn('Say "read it back", "change recipient", or "cancel".'),
      };
    }
    if (SPELL_SUBJECT.has(said)) {
      return {
        turn: {
          say: `Subject spelled: ${spellLiteral(this.draft.subject)}. Say "read it back", "edit", or "cancel".`,
        },
      };
    }
    if (USE_ORIGINAL.has(said) && this.originalDictation) {
      this.keepVersion();
      this.draft.body = capitalizeSentence(this.originalDictation);
      this.draftVersion += 1;
      this.duplicateRisk = false;
      this.lastSendAttempt = null;
      return { turn: this.makeReadbackTurn('Restored your original words. ') };
    }
    if (RESEND_ANYWAY.has(said)) {
      if (!this.duplicateRisk) {
        return {
          turn: {
            say: 'I didn\'t send it. Say "read it back", then "send", "send it", or "send now".',
          },
        };
      }
      if (this.canSendCurrentDraft(review, priorTurnSeq)) return this.beginSend(true);
      return { turn: { say: this.blockedSendMessage(lastOutcome) } };
    }
    if (SEND.has(said)) {
      if (this.duplicateRisk) {
        return { turn: { say: this.blockedSendMessage(lastOutcome) } };
      }
      if (this.canSendCurrentDraft(review, priorTurnSeq)) return this.beginSend(false);
      return { turn: { say: this.blockedSendMessage(lastOutcome) } };
    }
    if (READ_BACK.has(said)) return { turn: this.makeReadbackTurn() };
    if (START_OVER.has(said)) return { turn: this.startOver() };
    if (FIRST_VERSION.test(said)) return { turn: this.goBack(true) };
    if (CHANGE_RECIPIENT.has(said)) {
      if (this.draft.reply) {
        return {
          turn: {
            say: `This is a reply to ${this.draft.toName}. Say "cancel" to start a new email, or "read it back".`,
          },
        };
      }
      this.step = 'to';
      this.draftVersion += 1;
      this.duplicateRisk = false;
      this.lastSendAttempt = null;
      this.invalidateReview();
      return { turn: { say: 'Who should it go to instead?' } };
    }
    const switched = await this.switchPerson(said, currentTurnSeq);
    if (this.turnSeq !== currentTurnSeq && !switched) {
      return { turn: { say: 'I didn\'t send it. Say "read it back", "edit", or "cancel".' } };
    }
    if (switched) return { turn: switched };
    if (UNDO_CHANGE.test(said)) return { turn: this.goBack(false) };
    if (CHANGE.has(said)) {
      this.step = 'change';
      return { turn: { say: this.draft.reply
        ? 'What should I change? Describe it, or say "message" to dictate again.'
        : 'What should I change? Describe it, or say "subject", "message", or "change recipient".' } };
    }
    if (NON_AUTHORIZING_AFFIRMATIVES.has(said)) {
      return {
        turn: {
          say: this.duplicateRisk
            ? 'I didn\'t send it. Say "check sent", or "read it back" then "send anyway".'
            : 'I didn\'t send it. Say "read it back", then "send", "send it", or "send now".',
        },
      };
    }
    if (BLOCKED_SEND_PHRASE.test(said)) {
      return { turn: { say: 'I didn\'t send it. Say "read it back", "edit", or "cancel".' } };
    }
    const edit = said.replace(ASKING, '');
    if (EDIT.test(edit)) return { turn: await this.revise(asSpoken(text, edit), currentTurnSeq) };
    // A reply's subject is the original email's; don't send it.
    const startVersion = this.draftVersion;
    const decision = await this.ai.decideOnDraft(text, this.draft.reply ? '' : this.draft.subject, this.draft.body);
    if (this.step !== 'confirm' || this.draftVersion !== startVersion || this.turnSeq !== currentTurnSeq) {
      return { turn: { say: 'I didn\'t send it. Say "read it back", "edit", or "cancel".' } };
    }
    switch (decision?.kind) {
      case 'send':
        // AI must never authorize a send.
        return {
          turn: {
            say: this.duplicateRisk
              ? 'I didn\'t send it. Say "check sent", or "read it back" then "send anyway".'
              : 'I didn\'t send it. Say "read it back", then "send", "send it", or "send now".',
          },
        };
      case 'cancel':
        // Nor can it throw their words away on a guess.
        if (GIVE_UP.test(said)) return { turn: this.throwAway() };
        return { turn: { say: 'Your draft is still here. Say "read it back" if you want to send it, "cancel" to throw it away, or tell me what to change.' } };
      case 'read_back':
        return { turn: this.makeReadbackTurn() };
      case 'start_over':
        return { turn: this.startOver() };
      case 'revise':
        return { turn: await this.revise(decision.instruction, currentTurnSeq) };
      default:
        return { turn: { say: 'I didn\'t send it. Say "read it back", "edit", or "cancel".' } };
    }
  }

  private beginSend(duplicateConfirmed: boolean): ComposeOutcome {
    this.completedReadback = null;
    this.pendingReadback = null;
    this.lastReadbackOutcome = null;
    this.step = 'sending';
    const identifiers = createSendIdentifiers(this.nowFn());
    this.lastSendAttempt = identifiers;
    return {
      send: { ...this.draft, reply: this.draft.reply ? { ...this.draft.reply } : null },
      identifiers,
      duplicateConfirmed,
    };
  }

  private startOver(): Turn {
    this.step = 'message';
    this.keepVersion();
    this.held = '';
    this.draft.body = '';
    this.originalDictation = '';
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    this.invalidateReview();
    return { say: 'Okay, say the message again.', listen: 'dictation' };
  }

  private async onChange(text: string, said: string, currentTurnSeq: number): Promise<Turn> {
    if (READ_BACK.has(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      return this.makeReadbackTurn();
    }
    if (VERIFY_ADDRESS.has(said)) {
      return this.verifyAddressTurn('Say what to change, "change recipient", or "read it back".');
    }
    if (START_OVER.has(said)) return this.startOver();
    if (CHANGE_RECIPIENT.has(said) && !this.draft.reply) {
      this.step = 'to';
      this.draftVersion += 1;
      this.duplicateRisk = false;
      this.lastSendAttempt = null;
      this.invalidateReview();
      return { say: 'Who should it go to instead?' };
    }
    if (SEND.has(said) || RESEND_ANYWAY.has(said) || BLOCKED_SEND_PHRASE.test(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      // "Send" here skipped the change. Read it once more rather than guess.
      if (SEND.has(said)) return this.makeReadbackTurn("I didn't send it yet. ");
      return { say: 'I didn\'t send it. Say "read it back" first, or say "cancel".' };
    }
    if (/^(?:the )?subject(?: line)?$/.test(said) && !this.draft.reply) {
      this.step = 'subject';
      return { say: 'Say the new subject.' };
    }
    if (/^(?:the )?(?:message|body|whole message|text|email)$/.test(said)) {
      this.step = 'body';
      return { say: 'Say the new message.', listen: 'dictation' };
    }
    if (!this.unfinished && UNDO_CHANGE.test(said)) return this.goBack(false);
    if (!this.unfinished && FIRST_VERSION.test(said)) return this.goBack(true);
    return this.revise(text, currentTurnSeq);
  }

  private async revise(request: string, expectedTurnSeq = this.turnSeq): Promise<Turn> {
    const startVersion = this.draftVersion;
    const isReply = !!this.draft.reply;
    const instruction = this.unfinished ? `${this.unfinished} (${request})` : request;
    this.unfinished = '';
    if (
      this.draft.body.length > AI_LIMITS.body ||
      instruction.trim().length > AI_LIMITS.instruction ||
      (!isReply && this.draft.subject.length > AI_LIMITS.subject)
    ) {
      this.step = 'confirm';
      this.invalidateReview();
      return { say: 'That draft is too long for an AI edit, so I kept all of it. Say "read it back", "message" to re-dictate, or "cancel".' };
    }
    // Only their own words again: the dictation and the changes asked for so far.
    const revised = await this.ai.reviseEmail({ subject: isReply ? '' : this.draft.subject, body: this.draft.body }, instruction, isReply, this.said);
    if (!this.active || this.draftVersion !== startVersion || this.turnSeq !== expectedTurnSeq) {
      return { say: 'That draft is no longer active.' };
    }
    this.step = 'confirm';
    if (revised?.missing) {
      // Better to ask than to have the AI make something up.
      this.unfinished = instruction;
      this.step = 'change';
      return { say: `I don't know ${revised.missing}. What should I put?` };
    }
    if (!revised) {
      this.invalidateReview();
      return { say: 'I couldn\'t make that change. Say "read it back", "edit", "start over", or "cancel".' };
    }
    if (looksTruncated(this.draft.body, revised.body, instruction)) {
      this.invalidateReview();
      return { say: 'That edit dropped too much of your draft, so I kept the previous version. Say "read it back", "edit", or "cancel".' };
    }
    if (revised.body === this.draft.body && (isReply || revised.subject === this.draft.subject)) {
      this.invalidateReview();
      return { say: 'That left the draft as it was. Tell me another way, say "message" to dictate it again, or "read it back".' };
    }
    this.keepVersion();
    this.said.push(instruction);
    this.draft.body = revised.body;
    if (!this.draft.reply) this.draft.subject = revised.subject;
    this.draftVersion += 1;
    this.duplicateRisk = false;
    this.lastSendAttempt = null;
    return this.makeReadbackTurn("Okay, here's the new version. ");
  }
}
