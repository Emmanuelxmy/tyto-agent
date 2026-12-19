import type { AiClient, Draft } from '../ai/client';
import type { Contact } from '../gmail/contacts';
import { clearWinner, joinSpelledLetters, looksLikeEmail, spokenToEmail } from '../gmail/contacts';
import type { MailMessage } from '../gmail/api';
import { replySubject } from '../gmail/mime';
import { callThem, describePeople, narrow, searchableHint, splitPerson, wrongPerson } from '../gmail/people';
import { spokenName, toSpeakable } from '../gmail/text';
import { matchCommand, normalize } from './commands';
import { unsaidNote } from './drift';
import type { Turn } from './types';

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

export type ComposeOutcome = { turn: Turn } | { send: ReadyDraft };

type Step = 'to' | 'pick' | 'message' | 'confirm' | 'change' | 'subject' | 'body';

// Exact phrases only. "Send it to Mike tomorrow" must never count as "send".
const SEND = new Set(['send', 'send it', 'send it now', 'send now', 'send the email', 'send email', 'send message', 'yes send', 'yes send it', 'go ahead and send', 'go ahead and send it', 'ok send', 'okay send', 'okay send it', 'ok send it', 'send that', 'ship it']);
const AFFIRMATIVE = /\b(?:send|yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|looks good|sounds good|perfect)\b/;
const CANCEL = new Set(['cancel', 'cancel it', 'cancel that', 'cancel the email', 'never mind', 'nevermind', 'forget it', 'forget about it', 'discard', 'discard it', 'delete the draft', 'throw it away', 'scrap it', 'delete it', 'delete that', 'stop']);
const READ_BACK = new Set(['read it', 'read it back', 'read it again', 'read that back', 'read me the draft', 'read the draft', 'read back', 'repeat', 'repeat it', 'say it again', 'what does it say', 'how does it sound', 'again', 'what did you write', 'read it to me']);
const CHANGE = new Set(['change', 'change it', 'edit', 'edit it', 'make a change', 'fix it', 'fix', 'revise', 'revise it', 'change something', 'i want to change it', 'tweak it', 'no', 'wait', 'hold on']);
const START_OVER = new Set(['start over', 'redo', 'redo it', 'rewrite it', 'try again', 'say it again from scratch', 'let me say it again', 'let me try again', 'start again']);
const HELP = new Set(['help', 'help me', 'what can i say', 'what do i say', 'options', 'what are my options', "i'm lost", "i'm stuck"]);
const LEAVE = new Set(['give me a minute', 'give me a moment', 'give me a second', 'let me think', 'let me think about it', 'pause', 'save it for later', 'save it', 'keep it for later', 'finish it later', 'not yet', 'goodbye', 'bye', 'stop listening', "that's all", "i'm done", 'done for now']);

// "Go back" while reviewing a draft means the last wording, not the last email.
const UNDO_CHANGE = /^(?:undo|undo (?:that|it|the change|the last change)|(?:put|change|switch) it back|go back|take that back|(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the )?(?:previous|last|earlier|old|other) (?:version|one|wording|draft)(?: better| please)?|(?:leave it )?(?:the way|how|like) it was(?: before)?)$/;
const FIRST_VERSION = /^(?:go back to |use |i (?:liked|prefer|preferred) )?(?:the |my )?(?:original|first)(?: (?:version|one|wording|draft))?(?: better| please)?$/;
// Plainly an edit, so one request to the AI (make it) is enough; no need to
// ask first what they meant. Nothing here can lead to sending.
const EDIT = /^(?:make (?:it|that|this|the)|say\b|add\b|also (?:say|mention|add|tell|ask)|mention|include|put in|change\b.+ (?:to|into|for)\b|change the|replace|swap|remove|take out|leave out|drop the|cut|delete the (?:part|bit|line|sentence|last|first|word)|don't (?:say|mention|include)|shorten|trim|tone (?:it|that) down|soften|(?:a (?:bit|little) )?(?:more|less) \w+|(?:a (?:bit|little) )?(?:shorter|longer|warmer|friendlier|softer|firmer|nicer|simpler|politer)|it should (?:say|be)|instead of|tell (?:him|her|them) (?:also|too|that))/;
const ASKING = /^(?:(?:ok|okay|yes|yeah|no|actually|wait|um|uh|and|but|hmm|maybe|please|can you|could you|would you|can we|could we|i want to|i'd like to|i want you to|let's|just) )+/;
// Any of these and "send" isn't a plain yes, whatever the AI makes of it.
const NOT_YET = /\b(?:don't|dont|do not|not|never|wait|hold|before|after|until|unless|later|tomorrow|tonight|instead|if|but|first|when|once|except|should i|did you|have you|change|add|remove)\b/;

const GIVE_UP = /\b(?:cancel|delete|discard|forget|scrap|bin|trash|throw|toss|dump|get rid|never ?mind|(?:don't|do not) (?:want|send|bother)|changed my mind)\b/;

const CONFIRM_PROMPT = 'Send it, change it, or cancel?';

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

export class Composer {
  private step: Step | null = null;
  private draft: ReadyDraft = { to: '', toName: '', subject: '', body: '', reply: null };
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
  // The draft being sent, with its history, until Gmail accepts it.
  private sending: Work | null = null;

  constructor(private contacts: ContactsDeps, private ai: AiClient) {}

  get active(): boolean {
    return this.step !== null;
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
    return [SEND, CANCEL, READ_BACK, CHANGE, START_OVER, HELP, LEAVE].some((set) => set.has(said))
      || UNDO_CHANGE.test(said) || FIRST_VERSION.test(said);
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
    const { step, draft, candidates, found, pendingMessage, askedFor, versions, said, unfinished } = this;
    return { step, draft, candidates, found, pendingMessage, askedFor, versions, said, unfinished };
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
    Object.assign(this, work);
    return { say: `It's back. ${this.readback()}` };
  }

  forgetThrown(): void {
    this.thrown = null;
  }

  // Back to the draft set aside last. Always read out again before it can be sent.
  unpark(): Turn | null {
    if (this.step) return this.resumePrompt();
    const work = this.parked.pop();
    if (!work) return null;
    Object.assign(this, work);
    return this.resumePrompt();
  }

  // For the AI's situation line. Generic on purpose: no names or content.
  describe(): string {
    if (!this.step) return '';
    if (this.step === 'to' || this.step === 'pick') return 'Tyto is asking who a new email should go to.';
    if (this.step === 'message') return 'Tyto is waiting for the user to dictate an email.';
    return 'A draft email is ready and Tyto asked whether to send it, change it, or cancel.';
  }

  resumePrompt(): Turn | null {
    if (!this.step) return null;
    const who = this.draft.toName;
    switch (this.step) {
      case 'to':
      case 'pick':
        return { say: 'You were starting an email. Who should it go to?' };
      case 'message':
        return { say: `You were writing to ${who}. What should it say?`, listen: 'dictation' };
      default:
        return { say: `You have a draft to ${who}. ${this.readback()}` };
    }
  }

  cancel(): void {
    this.step = null;
    this.draft = { to: '', toName: '', subject: '', body: '', reply: null };
    this.candidates = [];
    this.found = [];
    this.askedFor = '';
    this.pendingMessage = '';
    this.versions = [];
    this.said = [];
    this.unfinished = '';
  }

  // Put a draft back on the table after a failed send.
  restore(draft: ReadyDraft): void {
    if (this.sending) Object.assign(this, this.sending);
    this.draft = draft;
    this.step = 'confirm';
  }

  async start(opts: { to?: string; message?: string; replyTo?: MailMessage }): Promise<Turn> {
    this.cancel();
    this.thrown = null;
    const message = opts.message?.trim() ?? '';
    if (opts.replyTo) {
      this.draft = this.replyDraft(opts.replyTo);
      if (message) return this.writeDraft(message);
      this.step = 'message';
      return { say: `Replying to ${this.draft.toName}. What would you like to say?`, listen: 'dictation' };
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
    this.askedFor = '';
    this.found = [];
    this.candidates = [];
    if (this.draft.body) {
      this.step = 'confirm';
      return { say: `Switched. ${this.readback()}` };
    }
    this.step = 'message';
    return { say: `Okay, replying to ${this.draft.toName} instead. What would you like to say?`, listen: 'dictation' };
  }

  // "Send it to Sarah instead": becomes a new email, outside the old thread.
  async redirectToPerson(name: string): Promise<Turn> {
    if (this.draft.reply) this.draft = { ...this.draft, reply: null, subject: this.draft.body ? fallbackSubject(this.draft.body) : '' };
    this.draft.to = '';
    this.draft.toName = '';
    return this.findRecipient(name);
  }

  async handle(text: string): Promise<ComposeOutcome> {
    const said = normalize(text);
    // They'd rather not make the change after all. The draft stays.
    if ((this.unfinished || this.step === 'change') && /^(?:never ?mind|forget it|skip it|skip that|leave it|leave it out|i don't know|i don't have it|no)$/.test(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      return { turn: { say: `Okay, I've left the draft as it was. ${CONFIRM_PROMPT}` } };
    }
    if (CANCEL.has(said)) {
      return { turn: this.throwAway() };
    }
    if (HELP.has(said)) return { turn: this.help() };
    if (LEAVE.has(said)) {
      return { turn: { say: "Okay. I'll keep your draft while Tyto stays open. Tap the screen when you want to finish it.", then: 'end' } };
    }

    if (SEND.has(said) && this.stage === 'dictating') {
      return { turn: { say: "There's nothing to send yet. What would you like to say?", listen: 'dictation' } };
    }

    switch (this.step) {
      case 'to':
        return { turn: await this.onRecipientAnswer(text) };
      case 'pick':
        return { turn: await this.onPick(said) };
      case 'message':
        return { turn: (await this.switchPerson(said)) ?? (await this.writeDraft(text)) };
      case 'confirm':
        return this.onConfirm(text, said);
      case 'change':
        return { turn: await this.onChange(text, said) };
      case 'subject':
        this.draft.subject = capitalizeSentence(text).replace(/[.]$/, '');
        this.step = 'confirm';
        return { turn: { say: `New subject: ${this.draft.subject}. ${CONFIRM_PROMPT}` } };
      case 'body': {
        const polished = await this.polish(text);
        this.keepVersion();
        this.said = [text];
        this.draft.body = polished.body;
        this.step = 'confirm';
        return { turn: { say: `Okay. ${this.readback()}` } };
      }
      default:
        this.cancel();
        return { turn: { say: 'Sorry, I lost track of that email. Say "email" and a name to start again.' } };
    }
  }

  private help(): Turn {
    switch (this.step) {
      case 'to':
        return { say: 'Say the name of someone you email, like "Sarah". You can also spell the name, or say the full email address. Say "cancel" to stop.' };
      case 'pick':
        return { say: `Say the number of the person you mean, or something about them, like their last name or where they work. ${describePeople(this.candidates)}. Or say "cancel".` };
      case 'message':
        return { say: "Just say what you want the email to say, the way you'd say it to them. I'll tidy it up and read it back before anything is sent.", listen: 'dictation' };
      case 'change':
        return { say: 'Tell me what to change, like "make it shorter" or "say Friday instead". Or say "subject" or "message" to replace one of them.' };
      default:
        return { say: `Say "send" to send it, "read it back" to hear it again, "change it" to edit it, "start over" to say it again, or "cancel" to throw it away.` };
    }
  }

  // ─── Recipient ─────────────────────────────────────────────────────────────

  private async onRecipientAnswer(text: string): Promise<Turn> {
    const said = normalize(text);
    // People often re-say the whole request ("send an email to Alex about
    // lunch") instead of just the name.
    if (said.split(' ').length > 3 && !spokenToEmail(said)) {
      const local = matchCommand(text);
      if (local?.kind === 'compose' && local.to) {
        if (local.body) this.pendingMessage = local.body;
        return this.findRecipient(local.to);
      }
      const ai = await this.ai.interpret(text, 'Who should the new email go to?', 'Tyto is asking who a new email should go to.');
      if (ai?.command.kind === 'compose' && ai.command.to) {
        if (ai.command.body) this.pendingMessage = ai.command.body;
        return this.findRecipient(ai.command.to);
      }
    }
    const name = said.replace(/^(?:to|it'?s|it is|send it to|email|it goes to)\s+/, '');
    return this.findRecipient(name);
  }

  private async findRecipient(raw: string): Promise<Turn> {
    const asEmail = looksLikeEmail(raw) ? raw.trim().toLowerCase() : spokenToEmail(raw);
    if (asEmail) return this.setRecipient({ name: '', email: asEmail, score: 0 }, raw);
    const whole = joinSpelledLetters(raw);
    const { name, hint } = splitPerson(whole);
    this.askedFor = name;
    const cached = await this.contacts.cached(whole);
    if (cached) return this.setRecipient(cached, whole);
    let matches: Contact[] = [];
    let described: Contact[] = [];
    try {
      matches = await this.contacts.find(name);
      if (hint) described = await this.describedAs(matches, hint);
    } catch {
      this.step = 'to';
      return { say: "I couldn't search your email just now. Say their email address, or try the name again." };
    }
    if (!matches.length) {
      this.step = 'to';
      return { say: `I couldn't find anyone called ${name} in your email. Say the name again, spell it, or say their email address.` };
    }
    this.found = matches;
    const winner = hint ? (described.length === 1 ? described[0] : null) : clearWinner(matches);
    if (winner) return this.setRecipient(winner, whole);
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
  private async switchPerson(said: string): Promise<Turn | null> {
    if (this.draft.reply || !this.askedFor) return null;
    const maybe = /^(?:no|nope|sorry|wait|actually|not|wrong|i mean|i meant|the|that's|it's|a|an|other|another|different)\b/.test(said);
    if (!maybe || said.split(' ').length > 9) return null;
    // Someone remembered from last time was never looked up.
    if (!this.found.length) this.found = await this.contacts.find(this.askedFor).catch(() => []);
    const others = this.found.filter((c) => c.email !== this.draft.to);
    const hint = wrongPerson(said, this.askedFor, () => others);
    if (hint === null) return null;
    const described = hint ? await this.describedAs(others, hint).catch(() => []) : [];
    const people = described.length ? described : others;
    if (people.length === 1) return this.setRecipient(people[0], this.askedFor);
    if (people.length) return this.askWhich(people);
    this.step = 'to';
    return { say: `I don't know another ${this.askedFor}. Say a different name, or their email address.` };
  }

  private async onPick(said: string): Promise<Turn> {
    const everyone = this.candidates;
    if (everyone.length === 1 && /^(?:yes|yeah|yep|sure|ok|okay|that one|right|correct)$/.test(said)) return this.setRecipient(everyone[0], this.askedFor);
    const picked = said.split(' ').length > 10 ? [] : await this.describedAs(everyone, said).catch(() => []);
    if (picked.length === 1) return this.setRecipient(picked[0], this.askedFor);
    if (picked.length && picked.length < everyone.length) return this.askWhich(picked);
    if (everyone.length === 1) return this.findRecipient(said);
    return { say: `Say the number, or something about them, like a last name. ${describePeople(everyone)}.` };
  }

  private async setRecipient(contact: Contact, spoken: string): Promise<Turn> {
    if (spoken && !looksLikeEmail(spoken)) this.contacts.remember(spoken, contact).catch(() => {});
    this.draft.to = contact.email;
    this.draft.toName = callThem(contact, this.found);
    this.candidates = [];
    if (this.pendingMessage) {
      const message = this.pendingMessage;
      this.pendingMessage = '';
      return this.writeDraft(message);
    }
    if (this.draft.body) {
      this.step = 'confirm';
      return { say: this.readback() };
    }
    this.step = 'message';
    return { say: `An email to ${this.draft.toName}. What should it say?`, listen: 'dictation' };
  }

  // ─── Drafting ──────────────────────────────────────────────────────────────

  // Only the user's own words go to the AI — not the recipient, not the email
  // being answered.
  private async polish(dictation: string): Promise<Draft> {
    const drafted = await this.ai.draftEmail({ dictation, isReply: !!this.draft.reply });
    // No AI available: send their words as spoken, tidied minimally.
    return drafted ?? { subject: fallbackSubject(dictation), body: capitalizeSentence(dictation) };
  }

  private async writeDraft(dictation: string): Promise<Turn> {
    if (!dictation.trim()) {
      this.step = 'message';
      return { say: 'What should the email say?', listen: 'dictation' };
    }
    const drafted = await this.polish(dictation);
    this.said = [dictation];
    this.draft.body = drafted.body;
    this.draft.subject = this.draft.reply ? replySubject(this.draft.reply.originalSubject) : drafted.subject;
    this.step = 'confirm';
    return { say: this.readback() };
  }

  // Always names the recipient and gives the whole message: this is what they
  // are agreeing to when they say "send".
  readback(): string {
    const body = toSpeakable(this.draft.body);
    const note = unsaidNote(`${this.draft.reply ? '' : this.draft.subject}\n${this.draft.body}`, this.said.join(' '));
    const check = this.said.length && note ? `${note} ` : '';
    if (this.draft.reply) return `Your reply to ${this.draft.toName} says: ${body} ${check}${CONFIRM_PROMPT}`;
    return `To ${this.draft.toName}. Subject: ${this.draft.subject}. ${body} ${check}${CONFIRM_PROMPT}`;
  }

  private keepVersion(): void {
    if (this.draft.body) this.versions.push({ subject: this.draft.subject, body: this.draft.body });
  }

  private goBack(toFirst: boolean): Turn {
    const version = toFirst ? this.versions[0] : this.versions[this.versions.length - 1];
    if (!version) return { say: `This is the first version. ${CONFIRM_PROMPT}` };
    this.versions = toFirst ? [] : this.versions.slice(0, -1);
    // Keep the change they took back out of later edits.
    this.said = toFirst ? this.said.slice(0, 1) : this.said.slice(0, -1);
    this.draft.body = version.body;
    if (!this.draft.reply) this.draft.subject = version.subject;
    this.step = 'confirm';
    return { say: `Back to the ${toFirst ? 'first' : 'earlier'} version. ${this.readback()}` };
  }

  private async onConfirm(text: string, said: string): Promise<ComposeOutcome> {
    if (SEND.has(said)) return this.ready();
    if (READ_BACK.has(said)) return { turn: { say: this.readback() } };
    if (START_OVER.has(said)) return { turn: this.startOver() };
    if (FIRST_VERSION.test(said)) return { turn: this.goBack(true) };
    const switched = await this.switchPerson(said);
    if (switched) return { turn: switched };
    if (UNDO_CHANGE.test(said)) return { turn: this.goBack(false) };
    if (CHANGE.has(said)) {
      this.step = 'change';
      return { turn: { say: this.draft.reply
        ? 'What should I change? Describe it, like "make it shorter", or say "message" to dictate it again.'
        : 'What should I change? Describe it, like "make it shorter", or say "subject" or "message" to replace one.' } };
    }
    const edit = said.replace(ASKING, '');
    if (EDIT.test(edit)) return { turn: await this.revise(asSpoken(text, edit)) };
    // A reply's subject is the original email's; don't send it.
    const decision = await this.ai.decideOnDraft(text, this.draft.reply ? '' : this.draft.subject, this.draft.body);
    switch (decision?.kind) {
      case 'send':
        // Belt and braces: the model can't send on its own say-so.
        if (AFFIRMATIVE.test(said) && !NOT_YET.test(said)) return this.ready();
        return { turn: { say: `Just to be sure — say "send" to send it, or "cancel".` } };
      case 'cancel':
        // Nor can it throw their words away on a guess.
        if (GIVE_UP.test(said)) return { turn: this.throwAway() };
        return { turn: { say: 'Your draft is still here. Say "cancel" to throw it away, "send" to send it, or tell me what to change.' } };
      case 'read_back':
        return { turn: { say: this.readback() } };
      case 'start_over':
        return { turn: this.startOver() };
      case 'revise':
        return { turn: await this.revise(decision.instruction) };
      default:
        return { turn: { say: `Say "send" to send it, "change it" to edit it, or "cancel".` } };
    }
  }

  private ready(): ComposeOutcome {
    const draft = { ...this.draft };
    this.sending = this.snapshot();
    this.cancel();
    return { send: draft };
  }

  private startOver(): Turn {
    this.step = 'message';
    this.keepVersion();
    this.draft.body = '';
    return { say: 'Okay, say the message again.', listen: 'dictation' };
  }

  private async onChange(text: string, said: string): Promise<Turn> {
    if (/^(?:the )?subject(?: line)?$/.test(said) && !this.draft.reply) {
      this.step = 'subject';
      return { say: 'Say the new subject.' };
    }
    if (/^(?:the )?(?:message|body|whole message|text|email)$/.test(said)) {
      this.step = 'body';
      return { say: 'Say the new message.', listen: 'dictation' };
    }
    // "Send" here skipped the change. Read it once more rather than guess.
    if (SEND.has(said) || READ_BACK.has(said)) {
      this.unfinished = '';
      this.step = 'confirm';
      return { say: this.readback() };
    }
    if (!this.unfinished && UNDO_CHANGE.test(said)) return this.goBack(false);
    if (!this.unfinished && FIRST_VERSION.test(said)) return this.goBack(true);
    return this.revise(text);
  }

  private async revise(request: string): Promise<Turn> {
    const isReply = !!this.draft.reply;
    const instruction = this.unfinished ? `${this.unfinished} (${request})` : request;
    this.unfinished = '';
    // Only their own words again: the dictation and the changes asked for so far.
    const revised = await this.ai.reviseEmail({ subject: isReply ? '' : this.draft.subject, body: this.draft.body }, instruction, isReply, this.said);
    this.step = 'confirm';
    if (revised?.missing) {
      // Better to ask than to have the AI make something up.
      this.unfinished = instruction;
      this.step = 'change';
      return { say: `I don't know ${revised.missing}. What should I put?` };
    }
    if (!revised) {
      return { say: `I couldn't make that change. Say "start over" to dictate it again, or "send" to send it as it is.` };
    }
    if (revised.body === this.draft.body && (isReply || revised.subject === this.draft.subject)) {
      return { say: `That left the draft as it was. Tell me another way, or say the new wording yourself. ${CONFIRM_PROMPT}` };
    }
    this.keepVersion();
    this.said.push(instruction);
    this.draft.body = revised.body;
    if (!this.draft.reply) this.draft.subject = revised.subject;
    return { say: `Okay, here's the new version. ${this.readback()}` };
  }
}
