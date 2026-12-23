import type { Phase } from '../brain/conversation';
import type { SendEntry } from '../brain/sendSignal';
import type { TaskView } from '../brain/view';
import { splitSentences } from '../gmail/text';

// Everything the main screen says, as a pure function of authoritative state.
// The upper field says what is happening or just happened. The lower field
// says what the user can do now. They never borrow each other's words.

export type Tone = 'paper' | 'receipt';
export type Outcome = 'none' | 'pending' | 'accepted' | 'rejected' | 'unknown';

export interface ScreenInput {
  phase: Phase;
  micReady: boolean;
  paused?: boolean;
  task: TaskView;
  send: SendEntry | null;
  now: number;
  voiceOver: boolean;
  line: string;  // sentence on screen while Tyto speaks
  heard: string; // what the user last said
}

export type StatusLabel = 'Ready' | 'Listening' | 'Processing' | 'Speaking' | 'Paused';

export interface ScreenModel {
  tone: Tone;
  outcome: Outcome;
  status: StatusLabel;
  heading: string;
  detail?: string;   // one short line under the heading
  caption?: string;  // the current spoken sentence, or what was heard
  // Lower field. `state` names a live mode ("Listening"); `action` is the one
  // thing a touch does, or what to wait for.
  state?: string;
  action: string;
  // A second thing a touch can do, under the action.
  hint?: string;
  // What VoiceOver adds to the main control while Tyto is silent and the mic is
  // off, so touching it answers "where am I?". Never set while Tyto is active:
  // a changing value could be read over its voice or into the mic.
  summary?: string;
  // A touch does something right now.
  live: boolean;
  // The recovery choices may be offered.
  options: boolean;
  // How the graphite should behave.
  dust: 'idle' | 'listening' | 'thinking' | 'speaking';
}

export const STILL_SENDING_MS = 3000;

const quote = (s: string) => `“${s}”`;

function verb(voiceOver: boolean, plain: string): string {
  // VoiceOver users activate with a double-tap; say the real gesture.
  return voiceOver ? `Double-tap ${plain}` : `Tap ${plain}`;
}

// Strict precedence. "Unknown" comes from the brain's own record, not from
// the event, so it outlives phase changes and restarts, and clears only when
// the brain resolves it (exact match in Sent, or the user dismisses it).
export function outcomeOf(send: SendEntry | null, task: TaskView): Outcome {
  const fresh = send && !send.acknowledged ? send.status : null;
  if (send?.status === 'pending') return 'pending';
  if (fresh === 'accepted') return 'accepted';
  if (task.unresolvedSend) return 'unknown';
  if (fresh === 'rejected') return 'rejected';
  return 'none';
}

function lowerField(input: ScreenInput, sending: boolean): Pick<ScreenModel, 'state' | 'action' | 'hint' | 'live'> {
  const { phase, micReady, voiceOver } = input;
  if (sending) return { action: 'Waiting for Gmail', live: false };
  switch (phase) {
    case 'idle':
      return input.paused
        ? { state: 'Paused', action: verb(voiceOver, 'to resume'), live: true }
        : { action: verb(voiceOver, 'to start'), live: true };
    case 'listening':
      return micReady
        ? { state: 'Listening', action: verb(voiceOver, 'when you’re done'), live: true }
        : { action: 'Wait for the chime', live: true };
    case 'thinking':
      return { state: 'Working', action: 'One moment', live: false };
    case 'speaking':
      return {
        state: 'Speaking',
        action: verb(voiceOver, 'to interrupt'),
        hint: voiceOver ? 'Two-finger double-tap to pause' : 'Hold to pause',
        live: true,
      };
  }
}

function draftHeading(task: TaskView): { heading: string; detail?: string } | null {
  const d = task.draft;
  if (!d) return null;
  const to = d.toName || d.address;
  switch (d.stage) {
    case 'recipient':
      return { heading: 'New email', detail: 'Who is it for?' };
    case 'dictating':
      return { heading: d.isReply ? `Reply to ${to}` : `Email to ${to}`, detail: d.address || undefined };
    case 'review':
      return { heading: d.isReply ? `Reply to ${to}` : `Email to ${to}`, detail: d.address || undefined };
    case 'ready':
      return d.duplicateRisk
        ? { heading: 'Ready to send', detail: 'It may already have sent. Say “Check sent” first.' }
        : { heading: 'Ready to send', detail: 'Say “Send”, “Change it” or “Cancel”' };
    case 'sending':
      return { heading: `Sending to ${to}` };
  }
}

function statusLabelOf(input: ScreenInput, sending: boolean): StatusLabel {
  if (sending || input.phase === 'thinking') return 'Processing';
  if (input.phase === 'listening') return 'Listening';
  if (input.phase === 'speaking') return 'Speaking';
  return input.paused ? 'Paused' : 'Ready';
}

function summaryOf(input: ScreenInput, outcome: Outcome): string | undefined {
  if (input.phase !== 'idle' || outcome === 'pending') return undefined;
  if (outcome === 'accepted') return 'Sent';
  if (outcome === 'unknown') return 'Not sure it sent';
  if (outcome === 'rejected') return 'Not sent';
  const words = [input.paused ? 'Paused' : '', input.task.kind === 'draft' ? 'Draft not sent' : ''].filter(Boolean);
  return words.join('. ') || undefined;
}

export function screenModel(input: ScreenInput): ScreenModel {
  const { phase, task, send, now, line, heard } = input;
  const outcome = outcomeOf(send, task);
  const sending = outcome === 'pending';
  const lower = lowerField(input, sending);
  const dust: ScreenModel['dust'] = sending ? 'thinking' : phase;
  const speaking = phase === 'speaking' && !!line;
  const caption = speaking ? line : phase === 'thinking' && heard ? quote(heard) : undefined;
  const base = {
    ...lower, dust, outcome, summary: summaryOf(input, outcome),
    status: statusLabelOf(input, sending), options: false, tone: 'paper' as Tone,
  };

  if (outcome === 'pending') {
    const slow = now - send!.pendingSince >= STILL_SENDING_MS;
    return { ...base, heading: `Sending to ${send!.recipient}`, detail: slow ? 'Still sending' : undefined };
  }
  if (outcome === 'accepted') {
    // The receipt holds the upper field; the lower field carries on.
    return { ...base, tone: 'receipt', heading: 'Sent', detail: `To ${send!.recipient}`, caption: speaking ? line : undefined };
  }
  if (outcome === 'unknown') {
    const kept = task.kind === 'draft';
    return {
      ...base,
      heading: 'Send unconfirmed',
      detail: kept ? 'Say “Check sent” or “Read it back”' : 'Say “Check sent”',
      // "Unconfirmed" alone could be read as "not sent".
      caption: caption ?? 'It may or may not have sent',
      options: true,
    };
  }
  if (outcome === 'rejected') {
    const kept = send!.draftKept && task.kind === 'draft';
    return {
      ...base,
      heading: 'Not sent',
      detail: kept ? 'Your draft is still here' : undefined,
      caption,
    };
  }

  const draft = draftHeading(task);
  // A draft on screen looks much like a sent or sending one, so it says which.
  // Not when an earlier try may already have gone out.
  if (draft) return { ...base, ...draft, caption: caption ?? (task.draft!.duplicateRisk ? undefined : 'Not sent yet') };
  if (task.kind === 'message' && task.from) {
    return { ...base, heading: task.from, detail: task.subject || undefined, caption };
  }
  if (phase === 'idle' && input.paused) {
    return { ...base, heading: 'Paused', detail: 'The microphone is off' };
  }
  if (phase === 'idle') {
    return { ...base, heading: 'Ready', detail: 'Say “Check my email” after the chime' };
  }
  if (phase === 'listening') {
    // The lower field already says "Listening"; up top, say what to say.
    return { ...base, heading: input.micReady ? 'Go ahead' : 'Not listening yet', detail: 'Say “Check my email” or “Help”' };
  }
  return { ...base, heading: phase === 'thinking' ? 'Working on it' : 'Tyto', caption };
}

// Longest page before a run-on sentence is split on word boundaries.
const PAGE_CHARS = 200;

// The same sentence boundaries the speaker uses, one page per sentence.
export function pagesOf(text: string): string[] {
  const sentences = (text.match(/[^.!?…]+(?:[.!?…]+["')\]”’]*\s*|$)/g) ?? [text]).map((x) => x.trim()).filter(Boolean);
  return sentences.flatMap((x) => (x.length > PAGE_CHARS ? splitSentences(x, PAGE_CHARS) : [x]));
}

// The page being spoken right now, given the chunk handed to the speech
// engine and how many of its words iOS has started. With no word events yet
// it shows the first page; past the end it holds the last complete one.
export function currentSentence(chunk: string, wordsStarted: number): string {
  const pages = pagesOf(chunk.trim());
  if (pages.length <= 1) return chunk.trim();
  let words = 0;
  for (const page of pages) {
    words += page.split(/\s+/).filter(Boolean).length;
    if (wordsStarted <= words) return page;
  }
  return pages[pages.length - 1];
}
