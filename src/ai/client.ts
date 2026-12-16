import { getIdentityToken } from '../auth/google';
import { SERVER_URL } from '../config';
import type { Command } from '../brain/commands';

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

async function call<T>(payload: Record<string, unknown>): Promise<T | null> {
  const token = await getIdentityToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${SERVER_URL}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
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

const str = (v: unknown, max = 2000): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

export interface Interpreted {
  command: Command;
  // Present for 'answer' and 'unknown': what Tyto should say.
  say?: string;
}

interface RawInterpretation {
  kind: string;
  number: number | null;
  name: string | null;
  text: string | null;
  say: string | null;
}

// Map the model's answer onto a Command, dropping anything malformed.
export function toCommand(raw: RawInterpretation | null): Interpreted | null {
  if (!raw || typeof raw.kind !== 'string') return null;
  const name = str(raw.name, 200);
  const text = str(raw.text, 4000);
  const say = str(raw.say, 400);
  switch (raw.kind) {
    case 'open':
      return Number.isInteger(raw.number) && (raw.number as number) > 0
        ? { command: { kind: 'open', index: (raw.number as number) - 1 } }
        : { command: { kind: 'open_current' } };
    case 'find':
      return name || text
        ? { command: { kind: 'find', ...(name ? { sender: name } : {}), ...(text ? { about: text } : {}) } }
        : null;
    case 'reply':
      return { command: { kind: 'reply', ...(name ? { to: name } : {}), ...(text ? { body: text } : {}) } };
    case 'compose':
      return { command: { kind: 'compose', ...(name ? { to: name } : {}), ...(text ? { body: text } : {}) } };
    case 'answer':
      return say ? { command: { kind: 'unknown' }, say } : null;
    case 'unknown':
      return { command: { kind: 'unknown' }, say };
    case 'check_inbox': case 'continue': case 'open_latest': case 'open_current': case 'next':
    case 'previous': case 'reread': case 'archive': case 'trash': case 'undo': case 'repeat':
    case 'help': case 'faster': case 'slower': case 'change_voice': case 'sign_out':
    case 'delete_data': case 'privacy': case 'subscription': case 'yes': case 'no': case 'thanks': case 'goodbye':
    case 'greeting':
      return { command: { kind: raw.kind } as Command };
    default:
      return null;
  }
}

// `asked`: what Tyto just asked, in generic words. `situation`: what's open,
// also generic. Neither may contain email content, senders or subjects.
export async function interpret(text: string, asked: string, situation: string): Promise<Interpreted | null> {
  return toCommand(await call<RawInterpretation>({ task: 'interpret', text, asked: asked.slice(0, 500), situation: situation.slice(0, 500) }));
}

export type ConfirmDecision =
  | { kind: 'send' | 'cancel' | 'read_back' | 'start_over' | 'unclear' }
  | { kind: 'revise'; instruction: string };

export async function decideOnDraft(text: string, subject: string, body: string): Promise<ConfirmDecision | null> {
  const raw = await call<{ kind: string; instruction: string | null }>({ task: 'confirm', text, subject, body: body.slice(0, 6000) });
  if (!raw) return null;
  if (raw.kind === 'revise') {
    const instruction = str(raw.instruction, 1500) ?? text;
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
}

// A reply keeps the original's subject, so the server may leave it empty.
function toDraft(raw: Draft | null, isReply: boolean): Draft | null {
  const subject = str(raw?.subject, 300) ?? '';
  // The server marks off the draft with triple quotes; the model may copy them.
  const body = str(typeof raw?.body === 'string' ? raw.body.replace(/^\s*"""|"""\s*$/g, '') : undefined, 8000);
  return body && (subject || isReply) ? { subject, body } : null;
}

export async function draftEmail(opts: { dictation: string; isReply: boolean }): Promise<Draft | null> {
  return toDraft(await call<Draft>({ task: 'draft', dictation: opts.dictation.slice(0, 6000), isReply: opts.isReply }), opts.isReply);
}

export async function reviseEmail(draft: Draft, instruction: string, isReply: boolean): Promise<Draft | null> {
  return toDraft(await call<Draft>({ task: 'revise', subject: draft.subject, body: draft.body.slice(0, 6000), instruction, isReply }), isReply);
}

export interface AiClient {
  interpret: typeof interpret;
  decideOnDraft: typeof decideOnDraft;
  draftEmail: typeof draftEmail;
  reviseEmail: typeof reviseEmail;
}

export const ai: AiClient = { interpret, decideOnDraft, draftEmail, reviseEmail };
