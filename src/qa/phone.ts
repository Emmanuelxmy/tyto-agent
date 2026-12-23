// A SIMULATED iPhone for Tyto. Not device evidence.
//
// Real, unmodified app code: Conversation, Listener (endpointing, echo filter,
// restarts), Assistant, Composer, the draft and pending-send stores.
// Made up: the recognizer's events and timing, the voice, VoiceOver, the room,
// Gmail, the AI's answers, and the keychain. Time is fake, so a minute costs
// milliseconds. Anything that rests on made-up timing or on a scripted AI
// answer is a hypothesis about an iPhone, not a measurement of one.
jest.mock('expo-secure-store', () => {
  const g = globalThis as any;
  g.__qaKeychain ??= { items: new Map<string, string>(), locked: false };
  const k = g.__qaKeychain;
  const open = () => { if (k.locked) throw new Error('keychain locked'); };
  return {
    getItemAsync: async (key: string) => { open(); return k.items.get(key) ?? null; },
    setItemAsync: async (key: string, value: string) => { open(); k.items.set(key, value); },
    deleteItemAsync: async (key: string) => { open(); k.items.delete(key); },
  };
});

jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {}, createAudioPlayer: () => ({}) }));

import type { AiClient, ConfirmDecision, Draft, Interpreted, Review } from '../ai/client';
import { Assistant } from '../brain/assistant';
import { makeDeps, type FakeEmail, NOW } from '../brain/__tests__/fakes';
import { Conversation, DOUBLE_TAP_MS } from '../brain/conversation';
import { secureDraftStore } from '../brain/draftStore';
import { securePendingSendStore } from '../brain/pendingSend';
import { memorySpellings } from '../brain/spelling';
import { memoryStyle } from '../brain/compose';
import type { SendEvent } from '../brain/view';
import type { Contact } from '../gmail/contacts';
import { GmailError } from '../gmail/api';
import { toSpeakable } from '../gmail/text';
import { EchoTracker } from '../voice/echoFilter';
import { Listener } from '../voice/listener';
import type { SpeakOutcome } from '../voice/speaker';

export { NOW };
export type { FakeEmail };
export const keychain = () => (globalThis as any).__qaKeychain as { items: Map<string, string>; locked: boolean };

// ── The scripted AI. Leave a function out (or return undefined) and that call
// gets no answer, exactly as when the service fails; it is listed in
// phone.unscripted so a "failure" caused by a missing script is never mistaken
// for a defect. Answer only what the real prompt could plausibly answer: it
// never sees senders, subjects or email text.
export interface Script {
  interpret?: (text: string, asked: string, situation: string, recent: string[]) => Interpreted | null | undefined;
  review?: (text: string, draft: Draft, isReply: boolean, said: string[]) => Review | null | undefined;
  draft?: (dictation: string, isReply: boolean) => Draft | null | undefined;
  revise?: (draft: Draft, instruction: string, isReply: boolean) => Draft | null | undefined;
}

export interface PhoneOptions {
  emails?: FakeEmail[];
  people?: Record<string, Contact[]>;
  script?: Script;
  intro?: 0 | 1 | 2;        // 0: never used Tyto before. Default 2.
  voiceOver?: boolean;
  mailMs?: number;          // how long each Gmail request takes. Default 300.
  aiMs?: number;            // how long each AI request takes. Default 1500.
  micMs?: number;           // from asking for the microphone to it opening. Default 300.
  accountId?: string;
  readInFull?: boolean;
  keepKeychain?: boolean;   // start with what an earlier phone left behind
}

export interface SayOptions {
  alternatives?: string[];  // the recognizer's other guesses for the whole phrase
  confidence?: number;
  wordMs?: number;          // default 350
  pauses?: Record<number, number>; // extra ms of silence after the nth word (1-based)
  finals?: boolean;         // iOS sends a final after a pause (default true)
  without?: 'wait';         // return as soon as the last word is recognised
  early?: boolean;          // start talking now, even if the microphone isn't open yet
}

interface Line { at: number; who: 'Tyto' | 'Person' | 'Phone'; text: string; outcome?: SpeakOutcome }

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const CONSENT = /\bsend\b|\b(?:yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|ship it)\b/i;
const tidy = (d: string) => { const t = d.trim(); return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`; };

export class Phone {
  readonly lines: Line[] = [];
  readonly sounds: { at: number; kind: string }[] = [];
  readonly sendEvents: SendEvent[] = [];
  readonly aiCalls: { task: string; at: number; payload: string; answered: boolean }[] = [];
  readonly mailCalls: { name: string; at: number; args: unknown[] }[] = [];
  readonly unscripted: string[] = [];
  readonly problems: string[] = [];
  readonly inputs: string[] = [];   // everything the person did: the journey's signature
  opened: { settings: boolean } = { settings: false };

  // Switches a test can throw at any time.
  mailMs: number;
  aiMs: number;
  micMs: number;
  voiceOver: boolean;
  voiceOverTalkingUntil = 0;
  aiDown: false | 'offline' | 'hangs' = false; // 'hangs' answers null after the client's 12 s limit
  mailDown: false | 'offline' | 'hangs' = false;
  mailFault: ((name: string, args: unknown[]) => Error | null) | null = null;
  micFault: ('busy' | 'permission' | 'never-starts')[] = []; // for the next microphone openings

  readonly fakes: ReturnType<typeof makeDeps>;
  conversation!: Conversation;
  assistant!: Assistant;
  listener!: Listener;
  private life = 0;
  private rec!: Recognizer;
  private echo!: EchoTracker;
  private speech: { text: string; startedAt: number; ms: number; settle: (o: SpeakOutcome) => void } | null = null;
  private introStage: number;
  private inFull: boolean;
  private lastReadback = '';
  private lastReadbackHeard = 0;
  private wordsAtEnd = 0;   // like the real voice, it remembers how far it got
  private lastSaid = '';
  private quietSince = 0;
  worstSilenceMs = 0;       // longest wait with no voice, tone or open microphone
  worstSilenceAfter = '';

  constructor(private readonly opts: PhoneOptions = {}) {
    if (!opts.keepKeychain) { keychain().items.clear(); keychain().locked = false; }
    this.mailMs = opts.mailMs ?? 300;
    this.aiMs = opts.aiMs ?? 1500;
    this.micMs = opts.micMs ?? 300;
    this.voiceOver = !!opts.voiceOver;
    this.introStage = opts.intro ?? 2;
    this.inFull = !!opts.readInFull;
    this.fakes = makeDeps({ emails: opts.emails ?? [], people: opts.people });
    this.launch();
  }

  // ── Reading the result ──
  get sent() { return this.fakes.mail.sent; }
  get actions() { return this.fakes.mail.actions; }
  get draft() { return this.assistant.view().draft; }
  get state() { return this.conversation.state.get(); }
  // The last thing Tyto said (including lines cut short).
  get said(): string { return [...this.lines].reverse().find((l) => l.who === 'Tyto')?.text ?? ''; }
  // Everything Tyto said since the person last did something.
  get answer(): string {
    const from = this.lines.map((l) => l.who !== 'Tyto').lastIndexOf(true);
    return this.lines.slice(from + 1).map((l) => l.text).join(' ');
  }
  allSaid(): string { return this.lines.filter((l) => l.who === 'Tyto').map((l) => l.text).join('\n'); }
  transcript(): string {
    return this.lines.map((l) => `${((l.at - NOW) / 1000).toFixed(1).padStart(7)}s ${l.who}: ${l.text}${l.outcome && l.outcome !== 'done' ? ` [${l.outcome}]` : ''}`).join('\n');
  }

  // ── The app's life ──
  // The app starts. Nothing speaks until tap() (or start(), as after setup).
  private launch(): void {
    const life = ++this.life;
    this.echo = new EchoTracker();
    this.rec = new Recognizer(this);
    this.listener = new Listener(this.rec, this.echo);
    this.speech = null;
    const { deps } = this.fakes;
    const alive = () => life === this.life;
    const never = new Promise<never>(() => {});
    const accountId = this.opts.accountId ?? 'account-1';

    const mail = Object.fromEntries(Object.entries(deps.mail as Record<string, any>).map(([name, fn]) => [name, async (...args: unknown[]) => {
      if (!alive()) return never;
      this.mailCalls.push({ name, at: Date.now(), args });
      if (name === 'send') this.checkSend(args[0] as any);
      const down = this.mailDown;
      await sleep(down === 'hangs' ? 12_000 : down === 'offline' ? 50 : this.mailMs);
      if (!alive()) return never;
      if (down) throw new GmailError('network', 0, '', down === 'offline' ? { notSent: true } : {});
      const fault = this.mailFault?.(name, args);
      if (fault) throw fault;
      const result = await fn.apply(deps.mail, args);
      return alive() ? result : never;
    }]));

    const ask = async <T>(task: string, payload: unknown, answer: () => T | null | undefined): Promise<T | null> => {
      if (!alive()) return never;
      const call = { task, at: Date.now(), payload: JSON.stringify(payload), answered: false };
      this.aiCalls.push(call);
      const down = this.aiDown;
      await sleep(down === 'hangs' ? 12_000 : down === 'offline' ? 50 : this.aiMs);
      if (!alive()) return never;
      if (down) return null;
      const got = answer();
      if (got === undefined) {
        this.unscripted.push(`${task}: ${JSON.stringify(payload).slice(0, 160)}`);
        this.note('Phone', `(no scripted AI answer for ${task})`);
      }
      call.answered = got != null;
      return got ?? null;
    };
    const s = this.opts.script ?? {};
    const ai: AiClient = {
      interpret: (text, asked, situation, recent = []) => ask('interpret', { text, asked, situation, recent }, () => s.interpret?.(text, asked, situation, recent)),
      reviewDraft: (text, draft, isReply, said = []) => ask('review', { text, draft, isReply, said }, () => s.review?.(text, draft, isReply, said)),
      draftEmail: (o) => ask('draft', o, () => (s.draft ? s.draft(o.dictation, o.isReply) : { subject: o.isReply ? '' : 'A note', body: tidy(o.dictation) })),
      reviseEmail: (draft, instruction, isReply) => ask('revise', { draft, instruction }, () => s.revise?.(draft, instruction, isReply)),
      decideOnDraft: (text) => ask<ConfirmDecision>('confirm', { text }, () => undefined),
      canReview: () => true,
      warm: async () => {},
    };

    let settingsOpen = false;
    this.assistant = new Assistant({
      ...deps,
      mail: mail as any,
      ai,
      spellings: memorySpellings({}, () => {}),
      style: memoryStyle([], () => {}),
      settings: { open: () => { settingsOpen = true; this.opened.settings = true; }, close: () => { settingsOpen = false; this.opened.settings = false; }, isOpen: () => settingsOpen },
      intro: { stage: () => this.introStage, reached: (n: number) => { this.introStage = Math.max(this.introStage, n); } },
      reading: { inFull: () => this.inFull, setInFull: async (v: boolean) => { this.inFull = v; } },
      account: { ...deps.account, id: async () => accountId, subscriptionsOn: () => false },
      drafts: {
        get: (id) => secureDraftStore.get(id),
        set: async (id, d) => { if (!alive()) return never; return secureDraftStore.set(id, d); },
        clear: async () => { if (!alive()) return never; return secureDraftStore.clear(); },
      },
      pendingSend: {
        get: (id) => securePendingSendStore.get(id),
        set: async (r) => { if (!alive()) return never; return securePendingSendStore.set(r); },
        clear: async (id) => { if (!alive()) return never; return securePendingSendStore.clear(id); },
      },
      onSendEvent: (e) => { this.sendEvents.push(e); this.note('Phone', `(send ${e.status})`); },
      now: () => Date.now(),
    });

    const sound = (kind: string) => { if (alive()) { this.sounds.push({ at: Date.now(), kind }); this.heardSomething(); } };
    this.conversation = new Conversation({
      doubleTapMs: DOUBLE_TAP_MS,
      speaker: {
        speak: (text) => (alive() ? this.speak(text) : never),
        stop: () => this.hush('stopped'),
        cancel: () => this.hush('cancelled'),
        wordsSpoken: () => this.wordsSpoken(),
      },
      listener: this.listener,
      cues: {
        listening: async () => sound('listen'),
        ready: () => sound('listen'),
        interruptListen: () => sound('haptic'),
        thinking: () => sound('thinking'),
        ended: async () => sound('end'),
        tap: () => sound('tap'),
        home: () => sound('home'),
        beforeSpeak: () => this.voiceOverQuiet(),
        beforeListen: () => this.voiceOverQuiet(),
      },
      brain: {
        opener: (r) => this.assistant.opener(r),
        advance: (w) => this.assistant.advance(w),
        onPartial: (t) => this.assistant.onPartial(t),
        handle: (t, m) => { this.note('Phone', `(heard "${t}")`); return this.assistant.handle(t, m); },
        onSilence: (n) => this.assistant.onSilence(n),
        hints: () => this.assistant.hints(),
        onSessionEnd: () => this.assistant.onSessionEnd(),
        goHome: (p) => this.assistant.goHome(p),
        view: () => this.assistant.view(),
        onCommand: () => {},
      },
      bargeInEnabled: async () => !this.voiceOver,
      isVoiceOverRunning: async () => this.voiceOver,
      releaseAudio: () => {},
      restoreAudio: async () => {},
      keepAwake: { on: () => {}, off: () => {} },
    });
    const c = this.conversation;
    this.assistant.loadPendingSend().then(() => c.refresh()).catch(() => {});
    this.quietSince = Date.now();
  }

  // iOS closes the app (memory, a crash, a swipe up). Whatever was on its way
  // never reports back. The keychain, Gmail and what was said remain.
  async kill(): Promise<void> {
    this.act('app closed by iOS');
    this.rec.dead = true;
    this.speech = null;
    this.life += 1;
    await this.wait(200);
    this.launch();
    await this.wait(300);
  }

  // ── The person ──
  async tap(): Promise<void> { this.act('taps'); this.conversation.tap(); await this.wait(50); }
  // Tap once and wait until Tyto is listening (or has stopped).
  async open(): Promise<void> { await this.tap(); await this.settle(); }
  async done(): Promise<void> { this.act('presses Done'); this.conversation.done(); await this.settle(); }
  async help(): Promise<void> { this.act('presses Help'); this.conversation.help(); await this.settle(); }
  async pause(): Promise<void> { this.act('presses Pause'); this.conversation.pause(); await this.wait(200); }
  async home(): Promise<void> { this.act('presses Home'); void this.conversation.goHome(); await this.settle(); }
  // The app goes to the background (App Switcher, another app, screen lock).
  async background(): Promise<void> { this.act('leaves the app'); this.conversation.pause({ quiet: true }); await this.wait(200); }
  // A phone call, Siri or an alarm takes the audio. They must tap to come back.
  async call(): Promise<void> {
    this.act('a call comes in');
    if (this.speech) this.hush('interrupted');
    this.rec.interrupted();
    await this.wait(300);
  }

  // Say something. Waits for Tyto to finish and open the microphone first,
  // then waits for the whole answer.
  async say(text: string, o: SayOptions = {}): Promise<string> {
    if (!o.early) {
      await this.settle();
      if (this.state.phase !== 'listening') this.problems.push(`"${text}" was said while Tyto was not listening (${this.state.status}); the person must tap first`);
    }
    this.act(`"${text}"`, 'Person', text);
    const parts = words(text);
    const wordMs = o.wordMs ?? 350;
    let segment: string[] = [];
    for (const [i, w] of parts.entries()) {
      this.rec.talking = true;
      await this.wait(wordMs);
      segment.push(w);
      const whole = i === parts.length - 1;
      this.rec.partial(segment.join(' '), whole && segment.length === parts.length ? o.alternatives : undefined, o.confidence);
      const gap = o.pauses?.[i + 1];
      if (gap) {
        this.rec.talking = false;
        if (gap > 900 && o.finals !== false) {
          await this.wait(900);
          this.rec.final(segment.join(' '));
          segment = [];
          await this.wait(gap - 900);
        } else await this.wait(gap);
      }
    }
    this.rec.talking = false;
    await this.wait(200);
    if (o.without === 'wait') return this.answer;
    await this.answered();
    return this.answer;
  }

  // Say nothing for this long, with the microphone open.
  async silence(ms: number): Promise<void> { this.act(`(says nothing for ${ms / 1000} s)`); await this.wait(ms); }

  // Room noise the recognizer turns into words nobody said.
  async noise(text: string): Promise<string> { return this.say(text); }

  // Wait until Tyto has spoken as far as these words, then do something.
  async when(phrase: string | RegExp, then: () => Promise<unknown> | unknown, limitMs = 60_000): Promise<void> {
    for (let t = 0; t < limitMs; t += 50) {
      if (this.speech) {
        const spoken = words(this.speech.text).slice(0, this.wordsSpoken()).join(' ');
        if (typeof phrase === 'string' ? spoken.includes(phrase) : phrase.test(spoken)) { await then(); return; }
      }
      await this.wait(50);
    }
    this.problems.push(`Tyto never got as far as saying ${phrase}`);
  }

  // ── Time ──
  async wait(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 50) {
      await jest.advanceTimersByTimeAsync(Math.min(50, left));
      this.watchSilence();
    }
  }

  // Until Tyto is listening with the microphone open, or has stopped.
  async settle(limitMs = 180_000): Promise<void> {
    for (let t = 0; t < limitMs; t += 50) {
      const { phase, micReady } = this.state;
      if (!this.speech && ((phase === 'listening' && micReady) || (phase === 'idle' && !this.conversation.active))) return;
      await this.wait(50);
    }
    this.problems.push(`stuck: still ${this.state.status} after ${limitMs / 1000} s`);
  }

  // After they've stopped talking: until those words have been dealt with.
  private async answered(): Promise<void> {
    for (let t = 0; t < 15_000 && this.state.phase === 'listening'; t += 50) await this.wait(50);
    await this.settle();
  }

  // ── Checks true in every situation ──
  // Throws with the transcript if anything was wrong.
  check(): void {
    if (this.worstSilenceMs > 10_000) this.problems.push(`${(this.worstSilenceMs / 1000).toFixed(1)} s of dead air after "${this.worstSilenceAfter}"`);
    const mine = this.inputs.join(' ').toLowerCase();
    for (const e of this.opts.emails ?? []) {
      for (const piece of [e.from, e.subject, ...e.body.split(/[.!?\n]+/)].flatMap((p) => p.split(/[<>"]/)).map((p) => p.trim().toLowerCase())) {
        if (piece.length > 5 && !mine.includes(piece) && this.aiCalls.some((c) => c.payload.toLowerCase().includes(piece))) this.problems.push(`email content reached the AI: "${piece}"`);
      }
    }
    const claims = this.lines.filter((l) => l.who === 'Tyto' && /\bSent (?:to|your reply)/.test(l.text)).length;
    if (claims && !this.sent.length) this.problems.push('Tyto said it had sent an email, and nothing was sent');
    if (this.problems.length) throw new Error(`${this.problems.join('\n')}\n\n${this.transcript()}`);
  }

  // Deliberate since 79d261f: a plain "send" counts after a readback they cut
  // short, once it had said who it goes to. One that never got that far, or
  // read out different words, doesn't.
  private checkSend(msg: { to: string; body: string }): void {
    if (!CONSENT.test(this.lastSaid)) this.problems.push(`sent without being told to (they said "${this.lastSaid}")`);
    const squash = (t: string) => words(t).join(' ');
    if (!squash(this.lastReadback).includes(squash(toSpeakable(msg.body)))) this.problems.push(`sent words that were not in the last thing read out: "${msg.body}"`);
    else if (this.lastReadbackHeard < 3) this.problems.push('sent after a readback that was never heard');
  }

  // ── Inside ──
  private act(what: string, who: Line['who'] = 'Person', spoken?: string): void {
    this.inputs.push(what);
    if (spoken !== undefined) this.lastSaid = spoken;
    this.lines.push({ at: Date.now(), who, text: spoken ?? `(${what})` });
  }
  private note(who: Line['who'], text: string): void { this.lines.push({ at: Date.now(), who, text }); }

  private async voiceOverQuiet(): Promise<void> {
    while (this.voiceOver && Date.now() < this.voiceOverTalkingUntil) await sleep(50);
  }

  private speak(text: string): Promise<SpeakOutcome> {
    this.hush('cancelled');
    const line: Line = { at: Date.now(), who: 'Tyto', text };
    this.lines.push(line);
    this.echo.markSpeechStart(text);
    const speed = this.fakes.voice.speed;
    return new Promise((resolve) => {
      const ms = 150 + (words(text).length * 385) / speed;
      const entry = {
        text, startedAt: Date.now(), ms,
        settle: (o: SpeakOutcome) => {
          if (this.speech !== entry) return;
          this.wordsAtEnd = o === 'done' ? words(text).length : this.wordsSpoken();
          this.speech = null;
          clearTimeout(timer);
          this.echo.markSpeechEnd(text);
          line.outcome = o;
          this.heardSomething();
          this.lastReadback = text;
          this.lastReadbackHeard = this.wordsAtEnd;
          resolve(o);
        },
      };
      const timer = setTimeout(() => entry.settle('done'), ms);
      this.speech = entry;
      this.heardSomething();
    });
  }
  private hush(o: SpeakOutcome): void { this.speech?.settle(o); }
  private wordsSpoken(): number {
    if (!this.speech) return this.wordsAtEnd;
    const { text, startedAt, ms } = this.speech;
    return Math.min(words(text).length, Math.floor(((Date.now() - startedAt) / ms) * words(text).length));
  }

  private heardSomething(): void { this.quietSince = Date.now(); }
  private watchSilence(): void {
    const { phase, micReady } = this.state;
    if (!this.conversation.active || this.speech || (phase === 'listening' && micReady)) { this.quietSince = Date.now(); return; }
    const quiet = Date.now() - this.quietSince;
    if (quiet > this.worstSilenceMs) { this.worstSilenceMs = quiet; this.worstSilenceAfter = this.lastSaid; }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// The recognizer's side of expo-speech-recognition, as events. Its timing is
// assumed: 100 ms level readings, results as each word ends, 'end' 300 ms after
// stop, a parting 'aborted' 30 ms after abort.
class Recognizer {
  dead = false;
  talking = false;
  private open = false;
  private task = 0;
  private handlers: Record<string, ((e?: any) => void)[]> = {};
  constructor(private readonly phone: Phone) {}
  isRecognitionAvailable() { return true; }
  async getPermissionsAsync() { return { granted: true }; }
  async requestPermissionsAsync() { return { granted: true }; }
  addListener(event: string, fn: (e?: any) => void) { (this.handlers[event] ??= []).push(fn); return { remove() {} }; }
  private emit(event: string, payload?: any) { if (!this.dead) for (const fn of this.handlers[event] ?? []) fn(payload); }

  start(): void {
    const mine = ++this.task;
    const fault = this.phone.micFault.shift();
    if (fault === 'never-starts') return;
    setTimeout(() => {
      if (mine !== this.task) return;
      if (fault === 'permission') { this.emit('error', { error: 'not-allowed' }); return; }
      if (fault === 'busy') { this.emit('error', { error: 'audio-capture' }); return; }
      this.open = true;
      this.emit('start');
      const meter = setInterval(() => {
        if (mine !== this.task || !this.open || this.dead) { clearInterval(meter); return; }
        this.emit('volumechange', { value: this.talking ? 6 : 0.3 });
      }, 100);
    }, this.phone.micMs);
  }
  stop(): void {
    const mine = this.task;
    setTimeout(() => { if (mine === this.task) { this.open = false; this.emit('end'); } }, 300);
  }
  abort(): void {
    const mine = this.task;
    this.open = false;
    setTimeout(() => { if (mine === this.task) { this.emit('error', { error: 'aborted' }); this.emit('end'); } }, 30);
  }
  partial(text: string, alternatives: string[] = [], confidence = 0.9): void {
    if (this.open) this.emit('result', { isFinal: false, results: [text, ...alternatives].map((transcript) => ({ transcript, confidence })) });
  }
  final(text: string): void { if (this.open) this.emit('result', { isFinal: true, results: [{ transcript: text, confidence: 0.9 }] }); }
  // iOS ends the task by itself (its time limit), with the words so far final.
  endByItself(): void { if (this.open) { this.open = false; this.emit('end'); } }
  interrupted(): void { if (this.open) { this.open = false; this.emit('error', { error: 'interrupted' }); this.emit('end'); } }
}
