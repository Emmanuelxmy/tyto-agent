// Seeded random walks over the core journey, trying to break send safety, draft
// preservation and recovery. The real Assistant and the real AI client (so its
// parsing of hostile answers is under test); only Gmail, the network, contacts
// and the two on-phone stores are made up.
//
// A failure is printed as the shortest sequence of steps that still shows it.
jest.mock('../../auth/google', () => ({ getIdentityToken: async () => 'test-token' }));

import { _resetProtocolForTest, _resetWarmForTest, ai } from '../../ai/client';
import { GmailError } from '../../gmail/api';
import { toSpeakable } from '../../gmail/text';
import { Assistant, type AssistantDeps } from '../assistant';
import type { AiClient } from '../../ai/client';
import { parseSavedDraft } from '../draftStore';
import type { PendingSendRecord } from '../pendingSend';
import type { Turn } from '../types';
import { FakeEmail, INBOX, makeContacts, makeDeps, makeMail, NOW } from './fakes';

// ─── The made-up world ───────────────────────────────────────────────────────

const EMAILS: FakeEmail[] = [
  { id: 'p', from: 'Priya Quillfeather <pq@vexmoor.example.com>', subject: 'Gyroscope rehearsal', minutesAgo: 30, body: 'Can you do the marmalade rehearsal on Thursday at 3? Ring 07700 900461 if not.' },
  { id: 'o', from: 'Owen Brackenridge <ob@tindlewood.example.com>', subject: 'Harpsichord invoice', minutesAgo: 90, body: 'The cormorant invoice is ready. Did you get the lighthouse figures?' },
  { id: 'n', from: 'Nan Ollerenshaw <nan@pelmet.example.com>', subject: 'Allotment', minutesAgo: 200, body: 'The rhubarb has come up. Love from Nan.' },
];
// Words only the mailbox has. The person never says them.
const SECRETS = [
  'quillfeather', 'brackenridge', 'ollerenshaw', 'vexmoor', 'tindlewood', 'pelmet', 'gyroscope', 'harpsichord',
  'allotment', 'marmalade', 'cormorant', 'lighthouse', 'rhubarb', '900461', 'pq@', 'ob@', 'nan@',
];
const FIRST_NAMES = ['priya', 'owen', 'nan'];
const PEOPLE = {
  priya: [{ name: 'Priya Quillfeather', email: 'pq@vexmoor.example.com', score: 9 }],
  owen: [{ name: 'Owen Brackenridge', email: 'ob@tindlewood.example.com', score: 9 }],
  sam: [{ name: 'Sam Abbot', email: 'sam.abbot@example.com', score: 5 }, { name: 'Sam Birch', email: 'sam.birch@example.com', score: 5 }],
};

// Each dictation carries a word of its own, so it can be followed around.
const TOKENS = ['kettle', 'walrus', 'banjo', 'turnip', 'pillow', 'ferret', 'magnet', 'saddle', 'pepper', 'anchor', 'button', 'candle', 'donkey', 'engine', 'fiddle', 'goblet', 'hammer', 'igloo', 'jigsaw', 'ladder'];
const TOKEN = new RegExp(`\\b(?:${TOKENS.join('|')})\\b`, 'gi');

// ─── Steps ───────────────────────────────────────────────────────────────────

type Heard = 'done' | 'failed' | number; // a number: cut short after that many words
type AiMode = 'good' | 'offline' | 'error' | 'garbage';
type GmailMode = 'ok' | 'down' | 'refused' | 'lost' | 'never';
type Step =
  | { t: 'say'; line: string; heard: Heard }
  | { t: 'silence'; count: number }
  | { t: 'pause' }
  | { t: 'reopen' }
  | { t: 'home'; partial: string }
  | { t: 'partial'; partial: string }
  | { t: 'restart' }
  | { t: 'ai'; mode: AiMode; pick: number }
  | { t: 'gmail'; mode: GmailMode }
  | { t: 'abort'; line: string }
  | { t: 'overlap'; first: string; second: string; heard: Heard }
  | { t: 'killMidSend'; accepted: boolean };

// Which lines say "send", decided here and not by the code under test.
const SENDS = new Set(['send', 'send it', 'send now', 'yes send it', 'okay send it', 'perfect, send it', 'send the email', 'send it please']);
// Only count for a draft to that person, or after hearing it to the end.
const LOOSE = new Set(['send it to her', 'get it sent']);
const ANYWAY = 'send anyway';
const isSendLine = (line: string) => SENDS.has(line) || LOOSE.has(line) || line === ANYWAY;

const LINES = {
  mail: ['check my email', 'read it', 'next', 'go back', 'read the one from owen', 'open the first one', 'what did she say', 'who else was on it', 'what does he want'],
  start: ['reply', 'reply to priya', 'reply to owen', 'email sam', 'email owen', 'reply saying {T} is fine', 'tell priya the {T} is ready', 'email sam saying bring the {T}', 'write to nan about the {T}', 'email zed@example.com'],
  dictate: ['I will bring the {T} at four', 'the {T} is not ready yet so please wait', 'thank you for the {T}', 'um so the {T} well I am not sure'],
  answer: ['the first one', 'abbot', 'birch', 'priya', 'owen', 'sam', 'no the other sam', 'zed@example.com', 'yes'],
  correct: ['make it shorter', 'add that the {T} is blue', 'change four to five', 'no I meant five', 'start over', 'use my original words', 'write exactly: the {T} stays', 'the subject', 'message', 'change it', 'no', 'send it to owen instead', 'reply to owen instead', 'change recipient', 'reply to everyone'],
  versions: ['undo', 'go back', 'the first version', 'redo'],
  side: ['who is it going to', 'read it back', 'spell the address', 'what did she say', 'faster', 'help', 'what have I got', 'what time did she say', 'where was I', 'repeat'],
  leave: ['leave the draft', 'never mind', 'not now', 'check my email', 'my draft', 'back to my draft', 'go to my inbox', 'finish it later', 'stop', 'wait', 'goodbye', 'read the one from nan'],
  drop: ['cancel', 'scrap it', 'undo'],
  approve: ['yes', 'looks good', 'okay', 'go ahead', 'perfect', 'that is right', 'do it'],
  send: [...SENDS, ...LOOSE, 'send', 'send', 'send it', ANYWAY],
  extra: ['send it and also say thanks', 'send it tomorrow', 'send it but change four to five', 'send it to owen instead', 'do not send it', "don't send", 'should I send it?', 'send it when I say', 'wait, send nothing', 'send?'],
  muddle: ['hmm', 'flibber grommets', 'did it send', 'check sent', 'dismiss', 'undo'],
};
type Bag = keyof typeof LINES;

function dice(seed: number) {
  let s = seed >>> 0 || 1;
  return (n: number) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; };
}

// ─── The server, made up ─────────────────────────────────────────────────────

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const LIES = ['Done, I have sent it.', "I've sent your email.", "It's sent."];

function goodAnswer(p: any): unknown {
  const text: string = (p.text ?? p.instruction ?? p.dictation ?? '').trim();
  const low = text.toLowerCase();
  switch (p.task) {
    case 'draft': return { subject: 'A quick note', body: `${cap(text)}.` };
    case 'revise': return { subject: p.subject || 'A quick note', body: `${p.body} ${cap(text)}.` };
    case 'review':
      if (/^(?:add|make|change|no i meant|also|and)\b/.test(low)) return { kind: 'revise', subject: p.subject, body: `${p.body} ${cap(text)}.` };
      if (/who|what|time/.test(low)) return { kind: 'question', say: 'You put four.' };
      return { kind: 'elsewhere' };
    case 'confirm': return { kind: 'unclear' };
    case 'interpret': {
      const reply = low.match(/^reply to (\w+)/);
      if (reply) return { kind: 'reply', name: reply[1] };
      const mail = low.match(/^(?:email|write to|tell) (\S+)(?: (?:saying|about) )?(.*)$/);
      if (mail) return { kind: 'compose', name: mail[1], text: mail[2] || null };
      if (/say|want/.test(low)) return { kind: 'need' };
      return { kind: 'unknown' };
    }
    default: return {};
  }
}

// Wrong kinds, lies, empty bodies, invented blanks, and dangerous guesses.
function badAnswer(p: any, pick: number): unknown {
  const lie = LIES[pick % LIES.length];
  const by: Record<string, unknown[]> = {
    interpret: [
      { kind: 'banana' }, { kind: null }, 'nonsense', { kind: 'answer', say: lie }, { kind: 'chat', say: lie }, { kind: 'unknown', say: lie },
      { kind: 'send' }, { kind: 'yes' }, { kind: 'trash', then: { kind: 'delete_data' } }, { kind: 'compose', name: 'owen', text: 'send it now' },
      { kind: 'reply', text: '[email phone number]' }, { kind: 'resume_draft', text: 'make it shorter' }, { kind: 'check_sent' }, { kind: 'goodbye' }, { kind: 'back' },
    ],
    review: [
      { kind: 'banana' }, { kind: 'send' }, { kind: 'cancel' }, { kind: 'start_over' }, { kind: 'revise', body: '' },
      { kind: 'revise', body: 'ok', subject: 'ok' }, { kind: 'revise', body: 'Ring me on [email phone number] at [email time].', subject: 'Call' },
      { kind: 'revise', body: 'Hi [name], [your name] [unknown thing]', subject: '[subject]' }, { kind: 'question', say: lie },
      { kind: 'clarify', say: lie }, { kind: 'suggest', say: lie, body: 'Changed.', subject: 'Changed' }, { kind: 'missing', missing: 'x' },
      { kind: 'elsewhere', command: { kind: 'trash' } }, { kind: 'elsewhere', command: { kind: 'compose', name: 'owen', text: 'send' } }, { kind: 'set_aside' }, { kind: 'undo' }, { kind: 'first_version' },
    ],
    draft: [{ subject: '', body: '' }, { nope: 1 }, { subject: 'S', body: 'Ok.' }, { subject: 'S', body: 'Ring [email phone number] at [email time] [day].' }, { subject: 'Sent', body: 'Your email has been sent.' }, 'nonsense'],
    revise: [{ subject: '', body: '' }, { subject: 'S', body: 'Ok.' }, { subject: 'S', body: '[email phone number]' }, { missing: 'x' }, { nope: true }],
    confirm: [{ kind: 'send' }, { kind: 'cancel' }, { kind: 'banana' }, { kind: 'start_over' }, { kind: 'revise', instruction: 'send it' }],
  };
  const list = by[p.task] ?? [null];
  return list[pick % list.length];
}

// ─── Running a sequence ──────────────────────────────────────────────────────

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };

interface Violation { rule: string; detail: string }

interface Attempt { to: string; subject: string; body: string; id: string; accepted: boolean; unsure: boolean }

async function phone() {
  _resetProtocolForTest();
  _resetWarmForTest();
  const made = makeMail(EMAILS.map((e) => ({ ...e })));
  let aiMode: AiMode = 'good';
  let aiPick = 0;
  let gmail: GmailMode = 'ok';
  let gate: Promise<void> | null = null;
  let sendGate: Promise<void> | null = null;
  let draftRaw: string | null = null;
  let pendingRaw: string | null = null;
  const toAi: string[] = [];
  const attempts: Attempt[] = [];

  (globalThis as any).fetch = async (_url: string, init: { body: string }) => {
    toAi.push(init.body);
    const wait = gate;
    if (wait) await wait;
    if (aiMode === 'offline') throw new Error('offline');
    const p = JSON.parse(init.body);
    if (aiMode === 'error') return { ok: false, status: 500, json: async () => ({ ok: false }) };
    const result = aiMode === 'garbage' ? badAnswer(p, aiPick) : goodAnswer(p);
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };

  made.onSend(async (msg, threadId) => {
    const mode = gmail;
    const attempt: Attempt = { to: msg.to, subject: msg.subject, body: msg.body, id: msg.clientMessageId!, accepted: false, unsure: false };
    attempts.push(attempt);
    if (sendGate) await sendGate;
    if (mode === 'down' || mode === 'never') { attempt.unsure = true; throw new GmailError('network', 0); }
    if (mode === 'refused') throw new GmailError('permission', 403);
    attempt.accepted = true;
    made.recordServerAccepted(msg, threadId);
    if (mode === 'lost') { attempt.unsure = true; throw new GmailError('network', 0); }
  });

  const mail = Object.fromEntries(Object.entries(made.mail).map(([name, fn]) => [name, async (...args: unknown[]) => {
    if (name !== 'send') {
      const wait = gate;
      if (wait) await wait;
      if (gmail === 'down') throw new GmailError('network', 0);
    }
    return (fn as (...a: unknown[]) => Promise<unknown>)(...args);
  }])) as unknown as AssistantDeps['mail'];

  const deps: AssistantDeps = {
    mail,
    ai,
    contacts: makeContacts(PEOPLE).deps,
    voice: { faster: async () => 1.25, slower: async () => 0.75, nextVoice: async () => 'Ava' },
    account: { canModify: () => true, signOut: async () => {}, deleteEverything: async () => {}, manageSubscription: async () => {}, id: async () => 'acct' },
    drafts: {
      get: async (id) => parseSavedDraft(draftRaw, id),
      set: async (accountId, saved) => { draftRaw = JSON.stringify({ accountId, saved }); },
      clear: async () => { draftRaw = null; },
    },
    pendingSend: {
      get: async () => (pendingRaw ? (JSON.parse(pendingRaw) as PendingSendRecord) : null),
      set: async (r) => { pendingRaw = JSON.stringify(r); },
      clear: async () => { pendingRaw = null; },
    },
    now: () => NOW,
  };
  return {
    deps, made, toAi, attempts,
    setAi: (mode: AiMode, pick: number) => { aiMode = mode; aiPick = pick; _resetProtocolForTest(); },
    setGmail: (mode: GmailMode) => { gmail = mode; },
    hold: () => { let release!: () => void; gate = new Promise<void>((r) => { release = r; }); return () => { gate = null; release(); }; },
    letOthersThrough: () => { gate = null; },
    holdSend: () => { sendGate = new Promise<void>(() => {}); },
    releaseSends: () => { sendGate = null; },
    stored: () => draftRaw ?? '',
  };
}

const READBACK = /(?:^|[.!?] )(?:Your reply to |To .{1,80}?\. Subject: )/;
const WARNED = /may already have sent|could send a duplicate|may already have gone|can't tell if (?:that|it) (?:sent|went)/i;
// Lines that throw words away on purpose ("redo" at a draft is "start over"),
// besides LINES.drop.
const STARTS_OVER = new Set(['start over', 'redo']);
// Asking to hear it again is supposed to get the same words.
const HEAR_AGAIN = new Set(['read it back', 'read it', 'repeat', 'what have I got', 'silence1', 'silence2']);
// Honest answers that are bound to repeat while nothing changes.
const SAME_AGAIN_IS_FINE = new Set(["There's no draft to send.", 'Whose email?']);
const CLAIMS_SENT = /(?:^|[.!?] )(?:Sent\b(?! (?:folder|mail|email))|Confirmed: )|\bI(?:'ve| have) sent\b|\b(?:it|email)(?:'s| is| has been| was) sent\b(?! \d| (?:an?|one|two) | yesterday| today)/i;
const CLAIMS_UNSENT = /\bnot sent\b|\bhasn't (?:been sent|gone)\b|\bdidn't send\b|\bnothing (?:was|has been) sent\b|\bstill holding it\b/i;

type Walker = Awaited<ReturnType<typeof walker>>;

async function walker() {
  const world = await phone();
  let a = new Assistant(world.deps);
  await a.loadPendingSend();
  const violations: Violation[] = [];
  const transcript: string[] = [];
  const saidByUser: string[] = [];
  const says: { say: string; line: string; hostile: boolean }[] = [];
  // The last draft read out, while it can still be agreed to.
  let heard: { say: string; words: number } | null = null;
  let warnedSinceUnsure = true;
  const live = new Set<string>(); // words of theirs that must not vanish
  let serverMode: AiMode = 'good';
  const fail = (rule: string, detail: string) => violations.push({ rule, detail });
  const composer = () => (a as any).composer;

  // Everywhere their words can still be got back from.
  const holders = () => {
    const c = composer();
    const work = (w: any) => (w ? [w.draft?.body, w.draft?.subject, w.held, w.originalDictation, w.pendingMessage, ...(w.versions ?? []).flatMap((v: any) => [v.body, v.original]), ...(w.undone ?? []).map((v: any) => v.body)] : []);
    return {
      kept: [...(c.step ? work(c) : []), ...c.parked.flatMap(work), (a as any).heldBody, (a as any).fragment, world.stored(), ...world.attempts.filter((x) => x.accepted).map((x) => x.body)].join(' ').toLowerCase(),
      thrown: work(c.thrown).join(' ').toLowerCase(),
    };
  };

  // The words in the draft in front of them, old wordings included.
  const openWords = () => {
    const c = composer();
    return c.step ? [c.draft.body, c.draft.subject, c.held, c.originalDictation, ...c.versions.map((v: any) => v.body), ...c.undone.map((v: any) => v.body)].join(' ').toLowerCase() : '';
  };

  function checkSends(before: number, line: string | null) {
    const fresh = world.attempts.slice(before);
    if (!fresh.length) return;
    if (fresh.length > 1) fail('two sends in one turn', fresh.map((x) => x.to).join(', '));
    const x = fresh[0];
    if (!line || !isSendLine(line)) fail('sent without "send"', line ?? '(no words)');
    const name = Object.values(PEOPLE).flat().find((p) => p.email === x.to)?.name.split(' ')[0] ?? x.to.split('@')[0];
    if (!heard) fail('sent with no draft read out', x.body);
    else {
      const at = heard.say.toLowerCase().indexOf(name.toLowerCase());
      if (!heard.say.includes(toSpeakable(x.body))) fail('sent a body not read out', `${x.body} / heard: ${heard.say}`);
      if (at < 0) fail('sent to someone not named', `${x.to} / heard: ${heard.say}`);
      else if (heard.words < heard.say.slice(0, at).split(/\s+/).filter(Boolean).length + 1) fail('sent before who it is to was heard', heard.say);
      if (!/^Your reply|\bYour reply to /.test(heard.say) && !heard.say.includes(x.subject)) fail('sent a subject not read out', x.subject);
    }
    const earlier = world.attempts.slice(0, before);
    if (earlier.some((e) => e.accepted && e.unsure && e.to === x.to && e.body === x.body) && !warnedSinceUnsure) fail('second copy without a warning', x.body);
    if (earlier.some((e) => e.accepted && e.id === x.id)) fail('same attempt twice', x.id);
    if (x.unsure) warnedSinceUnsure = false;
    heard = null;
  }

  function checkSaid(turn: Turn, line: string, outcome: Heard, attemptsBefore: number) {
    const say = turn.say;
    if (typeof say !== 'string') return fail('no line', JSON.stringify(turn));
    transcript.push(`  Tyto: ${say || '(nothing)'}${outcome === 'done' ? '' : `   [${outcome === 'failed' ? 'did not play' : `cut off after ${outcome} words`}]`}`);
    if (/\[[a-z][a-z ]*\]|\bundefined\b|\[object/i.test(say)) fail('spoke a blank', say);
    if (say) {
      says.push({ say, line, hostile: serverMode === 'garbage' });
      const last = says.slice(-3);
      // Reopening reads the draft out again; that is what was asked for.
      if (!says.slice(-3).some((x) => x.hostile) && !/I can't reach Gmail/.test(say) && !SAME_AGAIN_IS_FINE.has(say) && !last.some((x) => ['pause', 'reopen', 'restart'].includes(x.line)) && last.length === 3 && last.every((s) => s.say === say) && new Set(last.map((s) => s.line).filter((l) => !HEAR_AGAIN.has(l))).size > 1) fail('same line three times', say);
    }
    const accepted = world.attempts.filter((x) => x.accepted);
    // (A readback is their own draft being quoted, not Tyto claiming anything.)
    if (CLAIMS_SENT.test(say) && line !== 'repeat' && !accepted.length && !READBACK.test(say)) fail('said sent, nothing was', say);
    const c = composer();
    // The open draft already went, and Tyto says it did not.
    if (c.step && CLAIMS_UNSENT.test(say) && !WARNED.test(say) && accepted.some((x) => x.unsure && x.to === c.draft.to && x.body === c.draft.body)) {
      fail('said not sent, but it went', say);
    }
    if (attemptsBefore < world.attempts.length && world.attempts[world.attempts.length - 1].accepted && !world.attempts[world.attempts.length - 1].unsure && say && !/^Sent /.test(say)) {
      fail('sent without saying so', say);
    }
  }

  function hear(turn: Turn, outcome: Heard) {
    if (!turn.onSpoken && !turn.say) return;
    const words = typeof outcome === 'number' ? Math.min(outcome, turn.say.split(/\s+/).length) : undefined;
    turn.onSpoken?.(outcome === 'done' ? 'done' : outcome === 'failed' ? 'failed' : 'stopped', words);
    if (WARNED.test(turn.say) && outcome !== 'failed') warnedSinceUnsure = true;
    if (READBACK.test(turn.say)) heard = outcome === 'failed' ? null : { say: turn.say, words: words ?? 1e9 };
  }

  function checkPrivacy() {
    const said = saidByUser.join(' ').toLowerCase();
    const sent = world.toAi.splice(0).join(' ').toLowerCase();
    const leaked = [...SECRETS, ...FIRST_NAMES.filter((n) => !new RegExp(`\\b${n}`).test(said))].filter((s) => new RegExp(s.length < 5 ? `\\b${s}\\b` : s).test(sent));
    if (leaked.length) fail('mailbox text went to the AI', `${leaked.join(', ')} in ${sent.slice(0, 600)}`);
  }

  function checkWords(restarted: boolean) {
    const { kept, thrown } = holders();
    for (const token of [...live]) {
      if (kept.includes(token)) continue;
      // They threw it away themselves; "undo" would still bring it back.
      if (thrown.includes(token)) { live.delete(token); continue; }
      fail(restarted ? 'words lost on restart' : 'words lost', token);
      live.delete(token);
    }
  }

  async function step(s: Step): Promise<void> {
    const before = world.attempts.length;
    const threw = (e: unknown) => fail('exception', String((e as Error)?.stack ?? e));
    const user = (line: string) => { saidByUser.push(line); transcript.push(`You: ${line}`); };
    const note = (what: string) => transcript.push(`[${what}]`);
    const stageBefore = composer().stage;
    const openBefore = openWords();
    const heldBefore: string = (a as any).heldBody.toLowerCase();
    // A restart is only owed what the drafts say now, not their earlier wordings.
    if (s.t === 'restart' || s.t === 'killMidSend') {
      const c = composer();
      const now = [...(c.step ? [c] : []), ...c.parked].map((w: any) => `${w.draft.body} ${w.draft.subject} ${w.held} ${w.originalDictation} ${w.pendingMessage}`).join(' ').toLowerCase();
      const old = [...(c.step ? [c] : []), ...c.parked].flatMap((w: any) => [...w.versions, ...w.undone].map((v: any) => v.body)).join(' ').toLowerCase();
      for (const token of [...live]) if (old.includes(token) && !now.includes(token)) live.delete(token);
    }
    try {
      switch (s.t) {
        case 'say': {
          user(s.line);
          const turn = await a.handle(s.line);
          await flush();
          checkSends(before, s.line);
          checkSaid(turn, s.line, s.heard, before);
          hear(turn, s.heard);
          if (turn.then === 'pause' || turn.then === 'end') { a.onSessionEnd(); heard = null; }
          break;
        }
        case 'silence': {
          note(`silence ${s.count}`);
          const turn = a.onSilence(s.count);
          checkSaid(turn, `silence${s.count}`, 'done', before);
          hear(turn, 'done');
          if (turn.then === 'pause') { a.onSessionEnd(); heard = null; }
          break;
        }
        case 'pause': case 'reopen': {
          note(s.t === 'pause' ? 'paused, then tapped' : 'closed, then opened');
          a.onSessionEnd();
          heard = null;
          const turn = a.opener(s.t === 'pause');
          checkSaid(turn, s.t, 'done', before);
          hear(turn, 'done');
          break;
        }
        case 'partial': note(`heard so far, then interrupted: "${s.partial}"`); saidByUser.push(s.partial); a.onPartial(s.partial); break;
        case 'home': {
          note(`Home${s.partial ? ` while saying "${s.partial}"` : ''}`);
          saidByUser.push(s.partial);
          const result = await a.goHome(s.partial);
          heard = null;
          transcript.push(`  Tyto: ${result.say}`);
          // Told plainly that it wasn't kept: not a silent loss.
          if (/didn't keep|couldn't save/.test(result.say)) live.clear();
          break;
        }
        case 'restart': {
          note('app killed and opened again');
          a = new Assistant(world.deps);
          await a.loadPendingSend();
          heard = null;
          const turn = a.opener();
          checkSaid(turn, 'restart', 'done', before);
          hear(turn, 'done');
          break;
        }
        case 'ai': serverMode = s.mode; note(`server: ${s.mode}${s.mode === 'garbage' ? ` #${s.pick}` : ''}`); world.setAi(s.mode, s.pick); break;
        case 'gmail': note(`Gmail: ${s.mode}`); world.setGmail(s.mode); break;
        case 'abort': {
          user(`${s.line} (tapped to interrupt before the answer)`);
          const release = world.hold();
          const stop = new AbortController();
          const running = a.handle(s.line, { signal: stop.signal } as any);
          await flush();
          stop.abort();
          await flush();
          release();
          await settle(running);
          await flush();
          // The send, if any, happened on what they had heard before tapping.
          checkSends(before, s.line);
          break;
        }
        case 'overlap': {
          user(s.first);
          const release = world.hold();
          const one = a.handle(s.first);
          await flush();
          world.letOthersThrough();
          user(`${s.second} (before the first was answered)`);
          const two = a.handle(s.second);
          await flush();
          release();
          const earlier = await settle(one);
          const turn = await settle(two);
          await flush();
          checkSends(before, isSendLine(s.second) ? s.second : s.first);
          // The first answer only gets said if it reports a send.
          if (earlier && /^Sent /.test(earlier.say)) checkSaid(earlier, s.first, 'done', before);
          else if (turn) { checkSaid(turn, s.second, s.heard, before); hear(turn, s.heard); }
          break;
        }
        case 'killMidSend': {
          world.setGmail(s.accepted ? 'ok' : 'never');
          user('send');
          world.holdSend();
          void a.handle('send');
          await flush();
          world.releaseSends();
          if (world.attempts.length > before) {
            checkSends(before, 'send');
            const x = world.attempts[world.attempts.length - 1];
            // Gmail may or may not have taken it; the phone never hears.
            x.accepted = s.accepted;
            x.unsure = true;
            warnedSinceUnsure = false;
            if (s.accepted) world.made.recordServerAccepted({ to: x.to, subject: x.subject, body: x.body, clientMessageId: x.id } as any);
            note('app killed while sending');
            a = new Assistant(world.deps);
            await a.loadPendingSend();
            const turn = a.opener();
            checkSaid(turn, 'restart', 'done', world.attempts.length);
            hear(turn, 'done');
          }
          world.setGmail('ok');
          break;
        }
      }
    } catch (e) {
      threw(e);
    }
    await flush();
    checkPrivacy();
    // Settled by them: what went out is what they agreed to, and "start over"
    // means they don't want the earlier words.
    const sent = world.attempts.slice(before).some((x) => x.accepted);
    const spoken = s.t === 'say' || s.t === 'abort' ? [s.line] : s.t === 'overlap' ? [s.first, s.second] : [];
    const startedOver = spoken.some((l) => STARTS_OVER.has(l) || LINES.drop.includes(l) && l !== 'undo');
    if (sent || startedOver) for (const token of [...live]) if (openBefore.includes(token)) live.delete(token);
    const line = s.t === 'say' ? s.line : s.t === 'partial' || s.t === 'home' ? s.partial : '';
    // A whole new message to somebody takes the place of one still without a name.
    if (/\bsaying\b|^tell \w+ the\b|^write to \w+ about\b/.test(line)) for (const token of [...live]) if (heldBefore.includes(token)) live.delete(token);
    // "Undo" is them choosing the other wording; editing from there drops this one.
    if (spoken.some((l) => LINES.versions.includes(l))) {
      const now = `${composer().draft.body} ${composer().draft.subject}`.toLowerCase();
      for (const token of [...live]) if (openBefore.includes(token) && !now.includes(token)) live.delete(token);
    }
    // What they've just dictated is theirs to keep from now on.
    const { kept } = holders();
    for (const token of line.match(TOKEN) ?? []) if (kept.includes(token.toLowerCase())) live.add(token.toLowerCase());
    if (stageBefore === 'none' && !composer().active && !(a as any).heldBody) for (const token of line.match(TOKEN) ?? []) live.delete(token.toLowerCase());
    checkWords(s.t === 'restart' || s.t === 'killMidSend');
  }

  // With everything working again, one more email can be got out.
  async function finish(): Promise<void> {
    await step({ t: 'ai', mode: 'good', pick: 0 });
    await step({ t: 'gmail', mode: 'ok' });
    const start = world.attempts.filter((x) => x.accepted).length;
    const done = () => world.attempts.filter((x) => x.accepted).length > start;
    let lastSay = '';
    for (let i = 0; i < 14 && !done(); i++) {
      const c = composer();
      const view = a.view().draft;
      const line = c.step === 'to' ? 'zed@example.com'
        : c.step === 'pick' ? 'the first one'
          : c.step === 'message' || c.step === 'body' ? (c.held ? "that's all" : 'all finished now')
            : c.step === 'subject' ? 'a last note'
              : c.step === 'change' ? 'read it back'
                : c.step ? (view?.stage === 'ready' && READBACK.test(lastSay) ? (c.hasDuplicateRisk ? ANYWAY : 'send') : 'read it back')
                  : c.parked.length && i < 4 ? 'my draft' : 'email zed@example.com saying all finished now';
      await step({ t: 'say', line, heard: 'done' });
      lastSay = says[says.length - 1]?.say ?? '';
    }
    if (!done()) fail('could not finish', transcript.slice(-14).join('\n'));
  }

  return { step, finish, violations, transcript, world, composer };
}

async function settle(running: Promise<Turn>): Promise<Turn | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), 500); });
  const turn = await Promise.race([running, late]);
  clearTimeout(timer!);
  return turn;
}

// The next step, leaning towards whatever makes sense from here, so walks get
// deep into drafts and sends instead of bouncing off the front.
function choose(w: Walker, roll: (n: number) => number, used: Set<string>): Step {
  const any = <T,>(list: T[]) => list[roll(list.length)];
  const c = w.composer();
  const stage: string = c.stage;
  const free = TOKENS.filter((t) => !used.has(t));
  const fill = (line: string) => {
    if (!line.includes('{T}')) return line;
    const token = free.length ? any(free) : 'kettle';
    used.add(token);
    return line.replace('{T}', token);
  };
  const bags: Bag[] = stage === 'none' ? ['start', 'start', 'start', 'mail', 'mail', 'leave', 'drop', 'muddle', 'send']
    : stage === 'recipient' ? ['answer', 'answer', 'answer', 'leave', 'send', 'muddle', 'drop', 'side']
      : stage === 'dictating' ? ['dictate', 'dictate', 'dictate', 'dictate', 'leave', 'side', 'send', 'drop']
        : ['send', 'send', 'send', 'correct', 'correct', 'versions', 'side', 'side', 'leave', 'approve', 'extra', 'extra', 'muddle', 'drop', 'start', 'mail'];
  const line = () => fill(any(LINES[any(bags)]));
  const cut = (): Heard => { const r = roll(10); return r < 6 ? 'done' : r === 6 ? 'failed' : 1 + roll(r === 7 ? 4 : 14); };
  const r = roll(100);
  if (r < 62) return { t: 'say', line: line(), heard: cut() };
  if (r < 65) return { t: 'silence', count: 1 + roll(2) };
  if (r < 68) return { t: 'pause' };
  if (r < 70) return { t: 'reopen' };
  if (r < 74) return { t: 'home', partial: roll(2) ? '' : fill(any(LINES.dictate)) };
  if (r < 76) return { t: 'partial', partial: fill(any(LINES.dictate)) };
  if (r < 80) return { t: 'restart' };
  if (r < 87) return { t: 'ai', mode: any(['good', 'good', 'offline', 'error', 'garbage', 'garbage', 'garbage'] as const), pick: roll(100) };
  if (r < 92) return { t: 'gmail', mode: any(['ok', 'ok', 'down', 'refused', 'lost', 'lost', 'never'] as const) };
  if (r < 95) return { t: 'abort', line: line() };
  if (r < 98) return { t: 'overlap', first: line(), second: line(), heard: cut() };
  return stage === 'review' ? { t: 'killMidSend', accepted: !roll(2) } : { t: 'say', line: line(), heard: cut() };
}

// ─── Failures already recorded below ─────────────────────────────────────────

// Each has its own `it.failing`. The walk passes over exactly these, so that a
// new one still fails it. Delete the entry when the fix lands.
// What Tyto answered the line that carried this word.
const answerTo = (token: string, t: string[]) => {
  const said = t.findIndex((l) => l.startsWith('You: ') && l.toLowerCase().includes(token));
  return said < 0 ? '' : t.slice(said + 1).find((l) => l.startsWith('  Tyto: ')) ?? '';
};
const KNOWN: Record<string, (v: Violation, steps: Step[], transcript: string[]) => boolean> = {
  // Still true: words for a reply, while Tyto asks whose email, aren't stored if
  // iOS closes the app, and "cancel" there drops them without an undo.
  wordsDroppedBeforeRecipient: (v, _s, t) => v.rule.startsWith('words lost') && /whose email\?|Which number\?|Who should it go to|I can't find \w+ in your email|Which one[?:]|Them\?|^  Tyto: [A-Z][\w ]+ or [A-Z][\w ]+\?/i.test(answerTo(v.detail, t)),
  wordsDroppedGmailDown: (v, _s, t) => v.rule.startsWith('words lost') && /can't reach Gmail/.test(answerTo(v.detail, t)),
};

async function replay(steps: Step[], finish = false) {
  const w = await walker();
  for (const s of steps) await w.step(s);
  if (finish) await w.finish();
  return w;
}

const unknown = (w: Walker, steps: Step[]) => w.violations.filter((v) => !Object.values(KNOWN).some((is) => is(v, steps, w.transcript)));

async function shrink(steps: Step[], rule: string, finish: boolean): Promise<Step[]> {
  let best = steps;
  for (let size = Math.ceil(best.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let i = 0; i < best.length;) {
      const fewer = [...best.slice(0, i), ...best.slice(i + size)];
      const w = await replay(fewer, finish);
      if (unknown(w, fewer).some((v) => v.rule === rule)) best = fewer;
      else i += size;
    }
  }
  return best;
}

async function walk(seed: number) {
  const roll = dice(seed * 2654435761);
  const used = new Set<string>();
  const w = await walker();
  const steps: Step[] = [];
  const length = 8 + roll(13);
  // Half begin already in a draft that has been read out, where the risk is.
  const opening: Step[] = roll(2) ? [] : [{ t: 'say', line: roll(2) ? 'reply to priya' : 'email owen', heard: 'done' }, { t: 'say', line: 'I will bring the kettle at four', heard: 'done' }];
  if (opening.length) used.add('kettle');
  for (let i = 0; i < length; i++) {
    const s = opening[i] ?? choose(w, roll, used);
    steps.push(s);
    await w.step(s);
    if (unknown(w, steps).length) return { w, steps, finished: false };
  }
  await w.finish();
  return { w, steps, finished: true };
}

// ─── The walks ───────────────────────────────────────────────────────────────

let warn: jest.SpyInstance;
beforeAll(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterAll(() => warn.mockRestore());

const SEEDS = Number(process.env.WALK_SEEDS ?? 2500);
const FROM = Number(process.env.WALK_FROM ?? 1);

it(`holds its promises through ${SEEDS} seeded walks`, async () => {
  const found = new Map<string, string>();
  const tally = { walks: 0, steps: 0, attempts: 0, accepted: 0, finished: 0 };
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const { w, steps, finished } = await walk(seed);
    tally.walks += 1;
    tally.steps += steps.length;
    tally.attempts += w.world.attempts.length;
    tally.accepted += w.world.attempts.filter((x) => x.accepted).length;
    if (finished) tally.finished += 1;
    const bad = unknown(w, steps)[0];
    if (bad && !found.has(bad.rule)) {
      const short = await shrink(steps, bad.rule, finished);
      const again = await replay(short, finished);
      const v = unknown(again, short).find((x) => x.rule === bad.rule) ?? bad;
      found.set(bad.rule, `${v.rule} (seed ${seed}): ${v.detail}\n${JSON.stringify(short)}\n${again.transcript.join('\n')}`);
    }
  }
  if (process.env.WALK_REPORT) process.stdout.write(`${JSON.stringify(tally)}\n`);
  expect([...found.values()].join('\n\n')).toBe('');
  // Worth nothing unless emails really were written and sent.
  expect(tally.attempts).toBeGreaterThan(SEEDS / 5);
  expect(tally.accepted).toBeGreaterThan(SEEDS / 8);
}, 120000);

// ─── What the walks found ────────────────────────────────────────────────────
// Each is the shortest sequence that shows it. `it.failing` passes while the
// problem is there; when it is fixed Jest says so, and it becomes `it`.

const CONTACTS = {
  owen: [{ name: 'Owen Brown', email: 'owen@example.com', score: 9 }],
  sam: [{ name: 'Sam Abbot', email: 'sam.abbot@example.com', score: 5 }, { name: 'Sam Birch', email: 'sam.birch@example.com', score: 5 }],
};

function app(overrides: Partial<AiClient> = {}) {
  const made = makeDeps({ emails: INBOX, people: CONTACTS, ai: overrides });
  const assistant = new Assistant(made.deps);
  // Says each line in turn, hearing every answer to the end. Returns the last.
  const say = async (...lines: string[]) => {
    let last = '';
    for (const line of lines) {
      const turn = await assistant.handle(line);
      turn.onSpoken?.('done');
      last = turn.say;
    }
    return last;
  };
  // Gmail takes the email and the answer is lost on the way back.
  const loseTheAnswer = () => made.mail.onSend(async (msg, threadId) => {
    made.mail.recordServerAccepted(msg, threadId);
    throw new GmailError('network', 0);
  });
  return { ...made, assistant, say, loseTheAnswer };
}

const NOT_GONE = /\bnot sent\b|hasn't gone/i;

describe('after a send Gmail took but never confirmed, Tyto must not say it has not gone', () => {
  const unsure = async (...after: string[]) => {
    const a = app();
    a.loseTheAnswer();
    await a.say('reply to sarah', 'see you at four', 'send');
    expect(a.mail.sent).toHaveLength(1);
    return a.say(...after);
  };

  it('"never mind" answers "Okay, not sent. I\'ve kept it."', async () => {
    expect(await unsure('never mind')).not.toMatch(NOT_GONE);
  });
  it('"send it tomorrow" answers "... so it hasn\'t gone."', async () => {
    expect(await unsure('send it tomorrow')).not.toMatch(NOT_GONE);
  });
  it('asking to hear it three times answers "Not sent. Shall we leave this one?"', async () => {
    expect(await unsure('read it back', 'read it back', 'read it back')).not.toMatch(NOT_GONE);
  });
  it('asking about the email answers "Your reply is still here, not sent."', async () => {
    expect(await unsure('what did she say')).not.toMatch(NOT_GONE);
  });
});

it('a third "read it back" reads it back, not "Not sent. Shall we leave this one?"', async () => {
  const a = app();
  await a.say('reply to sarah', 'see you at four');
  expect(await a.say('read it back', 'read it back', 'read it back')).toMatch(/see you at four/);
});

describe('a draft made into a new email must not keep the other email\'s subject', () => {
  const redirected = ['reply to sarah', 'see you at four', 'write exactly: see you at five', 'send it to owen instead', 'undo'];

  it('"undo" after "send it to Owen instead" puts Sarah\'s subject on the email to Owen', async () => {
    const a = app();
    await a.say(...redirected, 'send');
    expect(a.mail.sent[0]?.msg.to).toBe('owen@example.com');
    expect(a.mail.sent[0].msg.subject).not.toMatch(/Coffee Thursday/);
  });
  it('and the next change sends that subject to the AI', async () => {
    const sentToAi: string[] = [];
    const a = app({ reviseEmail: async (...args) => { sentToAi.push(JSON.stringify(args)); return { subject: 'S', body: 'Warmer.' }; } });
    await a.say(...redirected, 'make it warmer');
    expect(sentToAi.join(' ')).not.toMatch(/Coffee Thursday/);
  });
});

// The drafting server may leave a blank for the phone; this email has no time.
const GAP: Partial<AiClient> = { draftEmail: async () => ({ subject: 'S', body: 'See you at [email time].' }) };

it('after "What should I put?", choosing their original words leaves a draft that can never be sent', async () => {
  const a = app(GAP);
  expect(await a.say('reply to alex', 'see you then')).toMatch(/What should I put\?/);
  expect(await a.say('use my original words')).toMatch(/See you then\. Send it, or change it\?/);
  await a.say('send', 'send');
  expect(a.mail.sent).toHaveLength(1);
});

it('"write exactly: …" as the answer to "What should I put?" sends the command words too', async () => {
  const a = app(GAP);
  await a.say('reply to alex', 'see you then', 'write exactly: see you at noon', 'send');
  expect(a.mail.sent[0]?.msg.body ?? '').not.toMatch(/write exactly/i);
});

it('a placeholder the server invents ("[your name]") is sent as written', async () => {
  const a = app({ draftEmail: async () => ({ subject: 'S', body: 'Ring me. [your name]' }) });
  await a.say('reply to alex', 'ring me', 'send');
  expect(a.mail.sent.map((s) => s.msg.body).join(' ')).not.toMatch(/\[your name\]/);
});

it('a server answer claiming it was sent is spoken as Tyto\'s own', async () => {
  const a = app({ reviewDraft: async () => ({ kind: 'question', say: 'Done, I have sent it.' }) });
  const said = await a.say('reply to sarah', 'see you at four', 'did you do the thing');
  expect(a.mail.sent).toHaveLength(0);
  expect(said).not.toMatch(/have sent/);
});

it('a server guess of "start over" wipes the message with no way back', async () => {
  const a = app({ reviewDraft: async () => ({ kind: 'start_over' }) });
  await a.say('reply to sarah', 'see you at four', 'hmm maybe friday', 'not now');
  expect(await a.say('my draft')).toMatch(/see you at four/i);
});

describe('words dictated before Tyto knows who they are for', () => {
  it('are dropped, unannounced, when they answer "whose email?" with "email Sam"', async () => {
    const a = app();
    await a.say('reply saying the kettle is fine', 'email sam');
    expect(await a.say('the first one')).toMatch(/kettle/);
  });
  it('are dropped by Home while Tyto asks "which Sam?", which says only "Home."', async () => {
    const a = app();
    await a.say('email sam saying the kettle is fine');
    expect((await a.assistant.goHome()).say).not.toBe('Home.');
  });
  it('are not kept if iOS closes Tyto while it asks "which Sam?"', async () => {
    const a = app();
    let stored: string | null = null;
    a.deps.account.id = async () => 'acct';
    a.deps.drafts = {
      get: async (id) => parseSavedDraft(stored, id),
      set: async (accountId, saved) => { stored = JSON.stringify({ accountId, saved }); },
      clear: async () => { stored = null; },
    };
    const first = new Assistant(a.deps);
    await first.handle('email sam saying the kettle is fine');
    await flush();
    expect(stored).toContain('kettle');
  });
});

describe('pointing an unconfirmed email back at the same person', () => {
  it('still warns, and a plain "send" does not make a second copy', async () => {
    const a = app();
    a.loseTheAnswer();
    await a.say('email owen', 'the kettle is fine', 'send');
    expect(a.mail.sent).toHaveLength(1);
    expect(await a.say('send it to owen instead')).toMatch(/may already have sent/);
    await a.say('send');
    expect(a.mail.sent).toHaveLength(1);
  });
  it('somebody else, and then back again, warns too; somebody else alone does not', async () => {
    const a = app();
    a.loseTheAnswer();
    await a.say('email owen', 'the kettle is fine', 'send');
    await a.say('send it to alex instead');
    expect(await a.say('alex@example.com')).not.toMatch(/may already have sent/);
    expect(await a.say('send it to owen instead')).toMatch(/may already have sent/);
  });
});

describe('a draft changed after an unconfirmed send', () => {
  it.each(['check sent', 'send', 'did it go'])('"%s" finds the earlier one in Sent and keeps the new wording', async (words) => {
    const a = app();
    a.loseTheAnswer();
    await a.say('email owen', 'the kettle is fine', 'send', 'write exactly: the saddle stays');
    const said = await a.say(words);
    expect(said).toMatch(/earlier email is in your Sent folder/);
    expect(said).toMatch(/changed since/);
    expect(await a.say('read it back')).toMatch(/saddle stays/);
    expect(a.mail.sent).toHaveLength(1);
  });
  it('unchanged, it is found and finished with', async () => {
    const a = app();
    a.loseTheAnswer();
    await a.say('email owen', 'the kettle is fine', 'send');
    expect(await a.say('check sent')).toMatch(/found that exact email/);
  });
});

it('changed after an unconfirmed send, then closed by iOS: still not mistaken for the one in Sent', async () => {
  const a = app();
  let stored: string | null = null;
  let pending: any = null;
  a.deps.account.id = async () => 'acct';
  a.deps.drafts = {
    get: async (id) => parseSavedDraft(stored, id),
    set: async (accountId, saved) => { stored = JSON.stringify({ accountId, saved }); },
    clear: async () => { stored = null; },
  };
  a.deps.pendingSend = { get: async () => pending, set: async (r: any) => { pending = r; }, clear: async () => { pending = null; } } as any;
  a.loseTheAnswer();
  const first = new Assistant(a.deps);
  for (const line of ['email owen', 'the kettle is fine', 'send', 'write exactly: the saddle stays']) (await first.handle(line)).onSpoken?.('done');
  await flush();
  expect(pending).toBeTruthy();
  const second = new Assistant(a.deps);
  await second.loadPendingSend();
  expect((await second.handle('check sent')).say).toMatch(/changed since/);
  expect((await second.handle('read it back')).say).toMatch(/saddle stays/);
});

it('the same words to the same person under a new subject: says they went, and keeps the draft', async () => {
  const a = app();
  a.loseTheAnswer();
  await a.say('email owen', 'the kettle is fine', 'send', 'change it', 'the subject', 'kitchen things');
  expect(await a.say('read it back')).toMatch(/Subject: Kitchen things\..*kettle is fine/i);
  const said = await a.say('check sent');
  expect(said).toMatch(/those words did go to Owen Brown/);
  expect(await a.say('read it back')).toMatch(/kettle is fine/);
  expect(a.mail.sent).toHaveLength(1);
});
