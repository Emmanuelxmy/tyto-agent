import { diagnostics } from '../voice/diagnostics';
import { getIdentityToken } from '../auth/google';
import { SERVER_URL } from '../config';
import type { Command } from '../brain/commands';
import type { OrientKind, Repair } from '../brain/moment';

// Talks to Tyto's server (server/api/ai.ts), which holds the Anthropic key.
// Every function returns null on any failure — offline, timeout, refusal,
// server down — and callers fall back to something that works without AI.
//
// Gmail data never goes through here. Requests carry only what the user said
// or dictated plus a generic description of the situation, and authenticate
// with a Google ID token, which proves who the user is but can't open their
// mailbox. Keeping Gmail data and Gmail access on the phone is a promise to users
// and the case Tyto makes in Google's verification — see
// src/brain/__tests__/privacy.test.ts before changing what is sent.

const TIMEOUT_MS = 12000;

// What this app can carry out that older ones can't. A server that knows these
// words may answer with the kinds they stand for; an older one ignores the
// field. Fixed words only: nothing about the person or their mail.
export const CAN = ['orient', 'repair'];

// Command kinds not yet in brain/commands.ts.
export type AwareCommand = { kind: 'orient'; ask: OrientKind } | { kind: 'repair'; repair: Repair };
const aware = (command: AwareCommand) => ({ command: command as unknown as Command });
const ASPECTS: readonly string[] = ['happened', 'where', 'worked', 'listening', 'saying', 'sent', 'out', 'next'] satisfies OrientKind[];

// Server input ceilings (server/lib/tasks.ts). Callers check these instead of
// silently truncating long dictation, drafts, or edit instructions.
export const AI_LIMITS = {
  dictation: 6000,
  body: 6000,
  instruction: 1500,
  subject: 300,
  interpretText: 1500,
} as const;

// The newest request format the live server understands. An older server turns
// the newer one down, so the app steps back once and remembers.
let protocol: 2 | 3 | 4 | 5 | 6 = 6;
// Whether the live server knows the newer writing tasks (draft v2, review).
// An older server answers 400 once; the app then uses the older tasks.
let writer: 'new' | 'old' = 'new';
export const _resetProtocolForTest = () => { protocol = 6; writer = 'new'; };

async function call<T>(payload: Record<string, unknown>): Promise<T | null> {
  const token = await getIdentityToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    diagnostics.stage('network_start');
    const res = await fetch(`${SERVER_URL}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    lastContact = Date.now();
    diagnostics.stage('network_end');
    if (!res.ok || !data?.ok) {
      if (res.status === 400 && payload.task === 'interpret' && payload.v === protocol && protocol > 2) protocol = (protocol - 1) as 2 | 3 | 4 | 5;
      if (res.status === 400 && (payload.task === 'review' || (payload.task === 'draft' && payload.v === 2))) writer = 'old';
      console.warn('[ai]', payload.task, res.status, data?.error);
      return null;
    }
    return data.result as T;
  } catch (e) {
    console.warn('[ai]', payload.task, e instanceof Error ? e.message : e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The first request after a quiet spell also waits for a connection, a sign-in
// check and the server to wake. Doing that as Tyto opens, while they are still
// thinking what to say, takes it out of their first answer. Carries no words.
const STAYS_WARM_MS = 4 * 60 * 1000;
let lastContact = 0;
export const _resetWarmForTest = () => { lastContact = 0; };
export async function warm(): Promise<void> {
  if (Date.now() - lastContact < STAYS_WARM_MS) return;
  lastContact = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const token = await getIdentityToken();
    if (!token) return;
    // An older server answers 400, having done the same waking up.
    await fetch(`${SERVER_URL}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{"task":"warm"}',
      signal: controller.signal,
    });
  } catch {
    lastContact = 0;
  } finally {
    clearTimeout(timer);
  }
}

const str = (v: unknown, max?: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return max === undefined ? trimmed : trimmed.slice(0, max);
};

export interface Interpreted {
  command: Command;
  // Present for 'answer' and 'unknown': what Tyto should say.
  say?: string;
  // A second thing asked for in the same breath.
  more?: Command[];
  // Small talk: an answer, not a failure to understand.
  chat?: boolean;
}

interface RawInterpretation {
  kind: string;
  number: number | null;
  name: string | null;
  text: string | null;
  say: string | null;
  then?: Omit<RawInterpretation, 'say' | 'then'> | null; // v: 3
  also?: string[] | null; // v: 5
  aspect?: string | null; // can: 'orient'
}

// Map the model's answer onto a Command, dropping anything malformed.
export function toCommand(raw: RawInterpretation | null): Interpreted | null {
  const first = readOne(raw);
  const second = first && raw?.then ? readOne({ ...raw.then, say: null }) : null;
  return second && second.command.kind !== 'unknown' ? { ...first!, more: [second.command] } : first;
}

function readOne(raw: RawInterpretation | null): Interpreted | null {
  if (!raw || typeof raw.kind !== 'string') return null;
  const named = str(raw.name, 200);
  // "him" is whoever is being discussed, which the phone knows and the AI doesn't.
  const pronoun = !!named && /^(?:him|her|them|he|she|they|it|that|this|that one|this one)$/i.test(named);
  const name = pronoun ? undefined : named;
  const text = str(raw.text);
  const say = str(raw.say, 400);
  const words = (Array.isArray(raw.also) ? raw.also : []).map((w) => str(w, 40)?.toLowerCase().replace(/[^\p{L}\p{N}' -]/gu, '').trim()).filter((w): w is string => !!w).slice(0, 5);
  const also = words.length ? { also: words } : {};
  // Whose email, when they named one. The phone decides whether it's this one.
  const target = name ?? text;
  const of = target ? { of: { name: target, ...also } } : {};
  switch (raw.kind) {
    // They asked where they stand. The AI names the question; the phone answers.
    case 'orient':
      return aware({ kind: 'orient', ask: (ASPECTS.includes(raw.aspect ?? '') ? raw.aspect : 'where') as OrientKind });
    case 'misheard':
      return aware({ kind: 'repair', repair: { kind: 'heard_wrong' } });
    case 'not_for_me':
      return aware({ kind: 'repair', repair: { kind: 'not_for_you' } });
    case 'open':
      return Number.isInteger(raw.number) && (raw.number as number) > 0
        ? { command: { kind: 'open', index: (raw.number as number) - 1 } }
        : { command: { kind: 'open_current', ...of } };
    case 'find':
      return name || text
        ? { command: { kind: 'find', ...(name ? { sender: name } : {}), ...(text ? { about: text } : {}), ...also } }
        : null;
    case 'reply':
      return { command: { kind: 'reply', ...(name ? { to: name, ...also } : {}), ...(text ? { body: text } : {}) } };
    case 'compose':
      if (pronoun) return { command: { kind: 'reply', ...(text ? { body: text } : {}) } };
      return { command: { kind: 'compose', ...(name ? { to: name, ...also } : {}), ...(text ? { body: text } : {}) } };
    case 'answer':
      return say ? { command: { kind: 'unknown' }, say } : null;
    case 'unknown':
      return { command: { kind: 'unknown' }, say };
    case 'gist':
      return { command: { kind: 'gist', ...(target ? { sender: target, ...also } : {}) } };
    case 'use_voice':
      return { command: named ? { kind: 'use_voice', name: named } : { kind: 'change_voice' } };
    case 'hold':
      return { command: { kind: 'pause' } };
    case 'chat':
      return say ? { command: { kind: 'unknown' }, say, chat: true } : { command: { kind: 'unknown' } };
    case 'which': {
      const [a, b] = (text ?? '').split(/\s+or\s+/i);
      return a && b ? { command: { kind: 'which', a: a.toLowerCase(), b: b.toLowerCase(), ...(name ? { of: { name, ...also } } : {}) } } : null;
    }
    case 'look':
      return text ? { command: { kind: 'look', text: text.toLowerCase(), ...also, ...(name ? { of: { name } } : {}) } } : null;
    case 'wrong':
      return { command: { kind: 'wrong', ...(name || text ? { instead: (name ?? text)!.toLowerCase() } : {}) } };
    case 'shorter':
      return { command: { kind: 'shorter', ...of } };
    case 'included':
      return { command: { kind: 'included', ...of } };
    case 'meaning':
      return { command: { kind: 'meaning', ...of } };
    case 'open_current':
      return { command: { kind: 'open_current', ...of } };
    case 'reply_all':
      return { command: { kind: 'reply_all', ...(text ? { body: text } : {}) } };
    case 'archive': case 'trash': case 'mark_read': case 'mark_unread': case 'star': case 'unstar':
      // "The second one": that one, never whichever happens to be open.
      if (Number.isInteger(raw.number) && (raw.number as number) > 0) return { command: { kind: 'at', act: raw.kind, index: (raw.number as number) - 1 } };
      return { command: { kind: raw.kind, ...(target ? { of: { name: target, ...also } } : {}) } };
    case 'resume_draft':
      return { command: { kind: 'resume_draft', ...(name ? { to: name } : {}), ...(text ? { change: text } : {}) } };
    case 'check_sent':
      return { command: { kind: 'check_sent', ...(target ? { to: target } : {}) } };
    case 'when':
      // "When is the twenty kilo coming": a thing in the email, not somebody.
      if (!name && text) return { command: { kind: 'ask', aspect: 'when', about: text.toLowerCase(), ...also } };
      return { command: { kind: 'ask', aspect: 'when', ...of } };
    case 'need': case 'who': case 'else':
      return { command: { kind: 'ask', aspect: raw.kind, ...of } };
    case 'read_in_full': case 'main_point_first':
      return { command: { kind: 'prefer', full: raw.kind === 'read_in_full' } };
    case 'starred': case 'list_inbox': case 'other': case 'read_all': case 'one_at_a_time':
    case 'check_inbox': case 'continue': case 'open_latest': case 'next':
    case 'previous': case 'reread': case 'undo': case 'repeat':
    case 'help': case 'faster': case 'slower': case 'change_voice': case 'sign_out':
    case 'delete_data': case 'privacy': case 'subscription': case 'yes': case 'no': case 'thanks': case 'goodbye':
    case 'greeting': case 'back': case 'settings': case 'close_settings': case 'previous_voice': case 'louder': case 'quieter':
      return { command: { kind: raw.kind } as Command };
    default:
      return null;
  }
}

// What has happened so far, in general terms (see Assistant.journal).
const logOf = (log?: string[]) => (log?.length ? { log: log.slice(-10).map((l) => l.slice(0, 240)) } : {});

// `asked`: what Tyto just asked, in generic words. `situation`: what's open,
// also generic. `recent`: the person's own last few requests, so "no, the
// other way round" makes sense. None may contain email content, senders or subjects.
//
// `v: 2` tells the server this app knows the newer kinds and the `missing`
// field. Older servers ignore it, and older apps keep getting the old answers.
export async function interpret(text: string, asked: string, situation: string, recent: string[] = [], log: string[] = []): Promise<Interpreted | null> {
  const clean = text.trim();
  if (!clean || clean.length > AI_LIMITS.interpretText) return null;
  const ask = () => call<RawInterpretation>({
    task: 'interpret', v: protocol, text: clean, asked: asked.slice(0, 500), situation: situation.slice(0, 500),
    recent: recent.slice(protocol >= 4 ? -6 : -3).map((s) => s.slice(0, 200)),
    ...(protocol >= 5 ? logOf(log) : {}),
    ...(protocol >= 6 ? { can: CAN } : {}),
  });
  // An older server turns a newer version down; step back until one is taken.
  let raw: RawInterpretation | null = null;
  for (let tries = 0; tries < 5; tries += 1) {
    const tried = protocol;
    raw = await ask();
    if (raw || protocol === tried) break;
  }
  return toCommand(raw);
}

export type ConfirmDecision =
  | { kind: 'send' | 'cancel' | 'read_back' | 'start_over' | 'unclear' }
  | { kind: 'revise'; instruction: string };

export async function decideOnDraft(text: string, subject: string, body: string): Promise<ConfirmDecision | null> {
  const cleanText = text.trim();
  if (!cleanText || cleanText.length > AI_LIMITS.interpretText || body.length > AI_LIMITS.body || subject.length > AI_LIMITS.subject) {
    return null;
  }
  const raw = await call<{ kind: string; instruction: string | null }>({ task: 'confirm', text: cleanText, subject, body });
  if (!raw) return null;
  if (raw.kind === 'revise') {
    const instruction = str(raw.instruction, AI_LIMITS.instruction) ?? cleanText;
    return { kind: 'revise', instruction };
  }
  if (['send', 'cancel', 'read_back', 'start_over', 'unclear'].includes(raw.kind)) {
    return { kind: raw.kind as 'send' | 'cancel' | 'read_back' | 'start_over' | 'unclear' };
  }
  return null;
}

export interface Draft {
  subject: string;
  body: string;
  // Set when a change needs a detail the person hasn't given ("his phone
  // number"). The draft is then unchanged.
  missing?: string;
}

// A reply keeps the original's subject, so the server may leave it empty.
function toDraft(raw: Draft | null, isReply: boolean): Draft | null {
  const subject = str(raw?.subject, AI_LIMITS.subject) ?? '';
  // The server marks off the draft with triple quotes; the model may copy them.
  const body = str(typeof raw?.body === 'string' ? raw.body.replace(/^\s*"""|"""\s*$/g, '') : undefined);
  return body && (subject || isReply) ? { subject, body } : null;
}

// `greet`: the user named the person, so the writer may open with "[name]".
// The name itself never leaves the phone; the composer fills it in.
export async function draftEmail(opts: { dictation: string; isReply: boolean; greet?: boolean; style?: string[]; hints?: string }): Promise<Draft | null> {
  const clean = opts.dictation.trim();
  // Never silently truncate long dictation; let the composer preserve every word locally.
  if (!clean || clean.length > AI_LIMITS.dictation) return null;
  if (writer === 'new') {
    const raw = await call<Draft>({ task: 'draft', v: 2, dictation: clean, isReply: opts.isReply, ...(opts.greet ? { greet: true } : {}), ...styleOf(opts.style), ...hintsOf(opts.hints) });
    if (raw || writer === 'new') return toDraft(raw, opts.isReply);
  }
  return toDraft(await call<Draft>({ task: 'draft', dictation: clean, isReply: opts.isReply }), opts.isReply);
}

export type Review = (
  | { kind: 'send' | 'cancel' | 'read_back' | 'start_over' | 'recipient' | 'unclear' | 'undo' | 'redo' | 'first_version' | 'set_aside' }
  // `wants`: what they asked for instead, when the server could tell.
  | { kind: 'elsewhere'; wants?: Interpreted }
  | { kind: 'question' | 'clarify'; say: string }
  | { kind: 'suggest'; say: string; draft: Draft }
  | { kind: 'missing'; missing: string }
  // `say`: the answer to a question they asked in the same breath as the change.
  | { kind: 'revise'; draft: Draft; say?: string }
) & { remember?: string };

// Lasting writing preferences they've stated, in their own words.
const styleOf = (style?: string[]) => {
  const notes = (style ?? []).map((x) => x.trim().slice(0, 200)).filter(Boolean).slice(-8);
  return notes.length ? { style: notes } : {};
};
// What the email is like, in fixed general words (brain/details.ts). It also
// tells the writer it may leave blanks for the phone to fill in from that email.
const hintsOf = (hints?: string) => (hints ? { hints: hints.slice(0, 300) } : {});
const history = (said: string[]) => [...said.slice(0, 1), ...said.slice(1).slice(-15)].map((x) => x.slice(0, 1500));

// Anything said about a draft that has been read back, decided and (for a
// change) carried out in one call. Null when the server is older or
// unreachable; the caller then uses decideOnDraft and reviseEmail.
// Only the user's own words and their own draft are sent.
export async function reviewDraft(text: string, draft: Draft, isReply: boolean, said: string[] = [], greet?: boolean, style?: string[], context: { log?: string[]; situation?: string; hints?: string } = {}): Promise<Review | null> {
  const clean = text.trim();
  if (writer === 'old' || !clean || clean.length > AI_LIMITS.interpretText || draft.body.length > AI_LIMITS.body || draft.subject.length > AI_LIMITS.subject) return null;
  const raw = await call<{ kind: string; subject: string | null; body: string | null; missing: string | null; say: string | null; remember?: string | null; command?: RawInterpretation | null }>({
    task: 'review', v: 2, can: CAN, text: clean, subject: draft.subject, body: draft.body, isReply, said: history(said),
    ...(greet ? { greet: true } : {}), ...styleOf(style), ...logOf(context.log), ...hintsOf(context.hints), ...(context.situation ? { situation: context.situation.slice(0, 500) } : {}),
  });
  if (!raw || typeof raw.kind !== 'string') return null;
  const remember = str(raw.remember, 200);
  const decided = readReview(raw, draft, isReply);
  return decided && remember ? { ...decided, remember } : decided;
}

function readReview(raw: { kind: string; subject: string | null; body: string | null; missing: string | null; say: string | null; command?: RawInterpretation | null }, draft: Draft, isReply: boolean): Review | null {
  switch (raw.kind) {
    case 'revise': {
      const missing = str(raw.missing, 80)?.replace(/[.?!\s]+$/, '');
      if (missing) return { kind: 'missing', missing };
      const next = toDraft({ subject: raw.subject ?? (isReply ? '' : draft.subject), body: raw.body ?? '' }, isReply);
      const answered = str(raw.say, 400);
      return next ? { kind: 'revise', draft: next, ...(answered ? { say: answered } : {}) } : null;
    }
    case 'question': case 'clarify': {
      const say = str(raw.say, 400);
      return say ? { kind: raw.kind, say } : { kind: 'unclear' };
    }
    case 'suggest': {
      const say = str(raw.say, 400);
      const next = toDraft({ subject: raw.subject ?? (isReply ? '' : draft.subject), body: raw.body ?? '' }, isReply);
      if (say && next) return { kind: 'suggest', say, draft: next };
      return say ? { kind: 'question', say } : { kind: 'unclear' };
    }
    case 'send': case 'cancel': case 'read_back': case 'start_over': case 'recipient': case 'unclear':
    case 'undo': case 'redo': case 'first_version': case 'set_aside':
      return { kind: raw.kind };
    case 'elsewhere': {
      const wants = raw.command ? readOne({ ...raw.command, say: null }) : null;
      const say = str(raw.say, 400);
      return wants && wants.command.kind !== 'unknown' ? { kind: 'elsewhere', wants } : say ? { kind: 'question', say } : { kind: 'elsewhere' };
    }
    default:
      return null;
  }
}

// `said`: what they dictated and the changes they've asked for, in their words.
export async function reviseEmail(draft: Draft, instruction: string, isReply: boolean, said: string[] = [], greet?: boolean, style?: string[], hints?: string): Promise<Draft | null> {
  const cleanInstruction = instruction.trim();
  // Never silently truncate long drafts or instructions.
  if (
    !cleanInstruction ||
    cleanInstruction.length > AI_LIMITS.instruction ||
    draft.body.length > AI_LIMITS.body ||
    draft.subject.length > AI_LIMITS.subject
  ) {
    return null;
  }
  const raw = await call<Draft>({
    task: 'revise', v: 2, subject: draft.subject, body: draft.body, instruction: cleanInstruction, isReply,
    // Background only, so shortening it loses nothing from the draft.
    said: history(said),
    ...(greet ? { greet: true } : {}), ...styleOf(style), ...hintsOf(hints),
  });
  const missing = str(raw?.missing, 80)?.replace(/[.?!\s]+$/, '');
  return missing ? { subject: draft.subject, body: draft.body, missing } : toDraft(raw, isReply);
}

export interface AiClient {
  interpret: typeof interpret;
  decideOnDraft: typeof decideOnDraft;
  draftEmail: typeof draftEmail;
  reviseEmail: typeof reviseEmail;
  // Optional so older fakes and tests keep working; absent means "use the older tasks".
  reviewDraft?: typeof reviewDraft;
  // Whether the server knows `review`. If it does and gave no answer, the older
  // tasks would only fail as slowly.
  canReview?: () => boolean;
  warm?: () => Promise<void>;
}

export const ai: AiClient = { interpret, decideOnDraft, draftEmail, reviseEmail, reviewDraft, canReview: () => writer === 'new', warm };
