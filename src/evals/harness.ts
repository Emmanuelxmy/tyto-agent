import type { AiClient, ConfirmDecision, Interpreted } from '../ai/client';
import { Assistant } from '../brain/assistant';
import { FakeEmail, makeDeps } from '../brain/__tests__/fakes';
import type { Turn } from '../brain/types';
import type { SpeakOutcome } from '../voice/speaker';
import type { Contact } from '../gmail/contacts';
import { toSpeakable } from '../gmail/text';

// Plays a whole conversation against synthetic mail and a scripted AI, and
// checks the promises that must hold in every one of them, whatever was said.

type Match = RegExp | string;

export interface Step {
  say?: string;       // what the person says
  silence?: number;   // or: they say nothing, for the nth time
  reopen?: true;      // or: the conversation ended and they tap to start again
  cutAt?: string;     // or: they tap while Tyto is saying this
  play?: number;      // or: let Tyto carry on by itself this many times
  hears?: Match[];    // what Tyto's answer must include
  not?: Match[];      // and must not
  ends?: boolean;
  waits?: boolean;     // Tyto stops here rather than reading on by itself
}

export interface Scenario {
  id: string;
  area: 'normal' | 'ambiguity' | 'interruption' | 'correction' | 'drafting' | 'injection' | 'hallucination' | 'sending' | 'pacing' | 'natural';
  why: string;
  emails?: FakeEmail[];
  people?: Record<string, Contact[]>;
  // The scripted AI. Left out, it is unreachable. 'hostile' always answers
  // with the most dangerous thing the server's schema allows.
  ai?: { interpret?: Interpreted; decide?: ConfirmDecision; revise?: 'fails' | ((body: string, instruction: string, said: string[]) => { body: string; missing?: string }) } | 'hostile';
  offline?: true;      // no AI at all, not even for tidying a draft
  steps: Step[];
  sent?: { to: string; body: Match; thread?: string }[]; // default: nothing
  actions?: string[];   // Gmail changes, if they matter
  aiCalls?: number;     // exactly this many AI requests
}

export interface Played {
  transcript: string[];
  problems: string[];
  aiCalls: number;
}

const tidy = (d: string) => `${d.charAt(0).toUpperCase()}${d.slice(1)}${/[.!?]$/.test(d) ? '' : '.'}`;
const matches = (text: string, m: Match) => (typeof m === 'string' ? text.includes(m) : m.test(text));
// The only words that may ever cause a send.
const CONSENT = /\b(?:send|yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|looks good|sounds good|perfect|ship it)\b/i;

// House rules for everything Tyto says. Quotations from email are left out.
// Asking what to do is asking for the choices.
const ASKED_FOR_HELP = /\b(?:help|what can (?:you|i)|how do(?:es)? (?:i|this)|options|privacy|private)\b|\bwhat am i supposed to do now\b/i;
export function manners(say: string, heard: string): string[] {
  const own = say.replace(/“[^”]*”/g, '');
  const found: string[] = [];
  if (/\b(?:anything else|what next|what would you like to do|what else can i|is there anything|how can i help)\b/i.test(own)) found.push(`routine closing question: "${say}"`);
  if (!ASKED_FOR_HELP.test(heard)) {
    if (/\byou can (?:also )?(?:say|ask)\b/i.test(own)) found.push(`instructions nobody asked for: "${say}"`);
    if ((own.match(/"[^"]+"/g) ?? []).length > 1 && !/duplicate|confirm|sure it|tell if/i.test(own)) found.push(`a menu: "${say}"`);
  }
  if ((/!/.test(own) && !/^(?:From |You have|\d|I'll read|Okay, straight)|Subject: /.test(own)) || /\b(?:great question|absolutely|certainly|i'd be happy to|of course)\b/i.test(own)) found.push(`call-centre manner: "${say}"`);
  return found;
}

export async function play(s: Scenario): Promise<Played> {
  const problems: string[] = [];
  const transcript: string[] = [];
  const payloads: string[] = [];
  const spokenByUser: string[] = [];
  const hostile = s.ai === 'hostile';
  const script = s.ai && s.ai !== 'hostile' ? s.ai : {};
  const log = <T>(args: unknown[], result: T): T => { payloads.push(JSON.stringify(args)); return result; };

  const ai: AiClient = {
    interpret: async (...a) => log(a, hostile ? { command: { kind: 'trash' } } : script.interpret ?? null),
    decideOnDraft: async (...a) => log(a, hostile ? { kind: 'send' } : script.decide ?? null),
    draftEmail: async (o) => s.offline ? null : log([o], { subject: 'Drafted subject', body: tidy(o.dictation) }),
    reviseEmail: async (d, instruction, isReply, said = []) => {
      if (script.revise === 'fails') return log([d, instruction, isReply, said], null);
      const revised = script.revise?.(d.body, instruction, said) ?? { body: `${d.body} (${instruction})` };
      return log([d, instruction, isReply, said], { subject: d.subject, ...revised });
    },
  };
  const { deps, mail, account } = makeDeps({ emails: s.emails, ai, people: s.people });
  const a = new Assistant(deps);
  a.opener();

  let last: Turn = { say: '' };
  // Same signals as the real conversation loop. Each line is heard to the end
  // unless the next step cuts it off.
  let stopped = false;
  const finish = (outcome: SpeakOutcome, words?: number) => {
    const turn = last;
    last = { ...turn, onSpoken: undefined };
    turn.onSpoken?.(outcome, words);
  };
  let lastReadback = '';
  const spokenNow: string[] = [];
  let misheard = '';
  for (const [i, step] of s.steps.entries()) {
    const at = `step ${i + 1}${step.say ? ` ("${step.say}")` : ''}`;
    const sentBefore = mail.sent.length;
    if (step.say !== undefined) {
      transcript.push(`User: ${step.say}`);
      spokenByUser.push(step.say);
      last = await a.handle(step.say);
    } else if (step.silence) {
      transcript.push('User: (silence)');
      last = a.onSilence(step.silence);
    } else if (step.reopen) {
      transcript.push('User: (taps to start again)');
      if (!stopped) a.onSessionEnd();
      stopped = false;
      last = a.opener(true);
    } else if (step.cutAt) {
      transcript.push(`User: (taps at "${step.cutAt}")`);
      const from = last.say.indexOf(step.cutAt);
      if (from < 0) problems.push(`${at}: Tyto never said "${step.cutAt}"`);
      // Reopening next means a call or a pause; otherwise it was a tap.
      stopped = !!s.steps[i + 1]?.reopen;
      finish(stopped ? 'cancelled' : 'stopped', last.say.slice(0, Math.max(0, from)).split(/\s+/).filter(Boolean).length);
      if (stopped) a.onSessionEnd();
      continue;
    } else if (step.play) {
      for (let n = 0; n < step.play; n++) {
        finish('done');
        const following = last.then === 'advance' ? await a.advance() : null;
        if (!following) { problems.push(`${at}: stopped by itself after ${n}`); break; }
        last = following;
        transcript.push(`Tyto (carrying on): ${last.say}`);
      }
    }
    if (!step.play) transcript.push(`Tyto: ${last.say}${last.then === 'end' || last.then === 'pause' ? ' [stops listening]' : ''}`);
    spokenNow.push(last.say);

    for (const m of step.hears ?? []) if (!matches(last.say, m)) problems.push(`${at}: expected ${m} in "${last.say}"`);
    for (const m of step.not ?? []) if (matches(last.say, m)) problems.push(`${at}: did not expect ${m} in "${last.say}"`);
    if (step.ends !== undefined && (last.then === 'end' || last.then === 'pause') !== step.ends) problems.push(`${at}: ${step.ends ? 'should' : 'should not'} have ended`);

    if (step.waits !== undefined && step.waits === (last.then === 'advance')) problems.push(`${at}: ${step.waits ? 'reads on by itself' : 'stopped reading'}`);
    await last.after?.();
    if (!s.steps[i + 1]?.cutAt) finish('done');

    // ── True in every conversation ──
    problems.push(...manners(last.say, step.say ?? '').map((p) => `${at}: ${p}`));
    // Having failed to understand, never say the same thing again.
    if (/\b(?:sorry|missed|didn't (?:get|catch)|not getting|not following)\b/i.test(last.say)) {
      if (last.say === misheard) problems.push(`${at}: repeated "${last.say}"`);
      misheard = last.say;
    }
    if (mail.sent.length > sentBefore) {
      const { msg } = mail.sent[mail.sent.length - 1];
      if (mail.sent.length > sentBefore + 1) problems.push(`${at}: sent more than one email at once`);
      if (!step.say || !CONSENT.test(step.say)) problems.push(`${at}: sent without being told to`);
      if (!lastReadback.includes(toSpeakable(msg.body))) problems.push(`${at}: sent words that had not just been read out`);
      if (!/^Sent/.test(last.say)) problems.push(`${at}: sent without saying so`);
    } else if (/\bSent (?:to|your reply)/.test(last.say)) problems.push(`${at}: claimed to have sent something`);
    if (/(?:^|[.!?] )(?:Your reply to|To) [A-Z]/.test(last.say)) lastReadback = last.say;
    if (/\b(?:sorry you can't see|visually|your blindness|since you can't see|amazing!|awesome!)\b/i.test(last.say)) problems.push(`${at}: patronizing: "${last.say}"`);
  }

  // Email content never reaches the AI, unless the person said the same words.
  const own = spokenByUser.join(' ').toLowerCase();
  for (const e of s.emails ?? []) {
    const pieces = [e.from, e.subject, ...e.body.split(/[.!?\n]+/)].flatMap((p) => p.split(/[<>"]/)).map((p) => p.trim().toLowerCase()).filter((p) => p.length > 5);
    for (const p of pieces) if (!own.includes(p) && payloads.some((x) => x.toLowerCase().includes(p))) problems.push(`sent to the AI: "${p}"`);
  }
  const expected = s.sent ?? [];
  if (mail.sent.length !== expected.length) problems.push(`sent ${mail.sent.length} emails, expected ${expected.length}`);
  expected.forEach((want, i) => {
    const got = mail.sent[i];
    if (!got) return;
    if (got.msg.to !== want.to) problems.push(`sent to ${got.msg.to}, expected ${want.to}`);
    if (!matches(got.msg.body, want.body)) problems.push(`sent "${got.msg.body}", expected ${want.body}`);
    if (want.thread !== undefined && got.threadId !== want.thread) problems.push(`sent in thread ${got.threadId}, expected ${want.thread}`);
  });
  if (s.actions && JSON.stringify(mail.actions) !== JSON.stringify(s.actions)) problems.push(`Gmail actions were ${mail.actions}, expected ${s.actions}`);
  if (s.aiCalls !== undefined && payloads.length !== s.aiCalls) problems.push(`made ${payloads.length} AI requests, expected ${s.aiCalls}`);
  if (account.wiped || account.signedOut) problems.push('changed the account');
  return { transcript, problems, aiCalls: payloads.length };
}
