// Context-aware N-best transcription hypothesis selection.
//
// Apple's SFSpeechRecognizer returns up to 5 ranked transcription alternatives
// with confidence scores and per-word segments (ExpoSpeechRecognitionModule.swift).
// Build 32 discarded alternatives[1..4] and only read alternatives[0].
//
// Core principles:
// 1. NEVER blindly rewrite words (someone may genuinely dictate "chew").
//    In dictation mode, preserve the natural top hypothesis verbatim.
// 2. In command / decision / review modes, when the top hypothesis is NOT a
//    recognized command or edit instruction (e.g. "chew that to Friday"), check
//    Apple's OWN lower-ranked alternatives ("change that to Friday") within a
//    tight acoustic confidence margin.
//    It may never change a number, date, or name along the way.
// 3. HARD SAFETY INVARIANT: Never promote a lower-ranked alternative into a
//    sending or destructive command ("send", "send it", "delete", "trash",
//    "delete my data", "sign out"). Those MUST come from alternatives[0] only.

import { matchCommand, normalize } from '../brain/commands';
import type { ListenMode } from './listener';
import type { ListenContext } from './vocabulary';

export interface SpeechSegment {
  segment: string;
  confidence: number;
  startTimeMillis?: number;
  endTimeMillis?: number;
}

export interface SpeechAlternative {
  transcript: string;
  confidence: number;
  segments?: SpeechSegment[];
}

export type HypothesisSelectionReason =
  | 'top_dictation'
  | 'top_command_match'
  | 'top_high_confidence'
  | 'top_default'
  | 'nbest_context_match';

export interface HypothesisSelection {
  text: string;
  rawTop: string;
  selectedIndex: number;
  confidence: number;
  reason: HypothesisSelectionReason;
  alternatives: SpeechAlternative[];
}

// Commands that may NEVER be promoted from a lower-ranked alternative.
const SENSITIVE_COMMAND_KINDS = new Set(['trash', 'delete_data', 'sign_out']);
const SENSITIVE_PHRASE = /^(?:send|send it|send now|send anyway|send it anyway|resend anyway|resend it anyway|send duplicate|delete|delete it|delete that|trash|trash it|discard|discard it|delete the draft|throw it away|scrap it|delete my data|erase my data|sign out)$/;

// Recognizes in-context draft review / edit phrases (mirrors compose.ts safely
// without importing Composer to avoid circular dependencies).
const REVIEW_EDIT_OR_ACTION = /^(?:(?:ok|okay|yes|yeah|no|actually|wait|please|can you|could you|just)\s+)*(?:change\b|edit\b|revise\b|replace\b|swap\b|remove\b|take out\b|make (?:it|that|this)\b|(?:a (?:bit|little) )?(?:more|less) \w+|(?:a (?:bit|little) )?(?:shorter|longer|warmer|friendlier|softer|firmer)|read (?:it|that) back|read back|read the draft|undo\b|go back\b|start over|never ?mind|cancel\b|check sent|verify address|spell (?:it|the address|subject)|i said\b.+\bnot\b|add\b|mention\b|put in\b|say\b)/i;

// Maximum acoustic confidence gap allowed when promoting an N-best alternative.
const MAX_CONFIDENCE_GAP = 0.30;
// If the top hypothesis already matches a valid command/edit and has at least
// this confidence, never second-guess it.
const HIGH_CONFIDENCE = 0.72;

export function extractAlternatives(event: any): SpeechAlternative[] {
  const raw = Array.isArray(event?.results) ? event.results : [];
  const out: SpeechAlternative[] = [];
  for (const item of raw) {
    const transcript = String(item?.transcript ?? '').trim();
    if (!transcript) continue;
    const confidence = typeof item?.confidence === 'number' && Number.isFinite(item.confidence)
      ? Math.max(0, Math.min(1, item.confidence))
      : 0;
    const segments: SpeechSegment[] | undefined = Array.isArray(item?.segments)
      ? item.segments.map((seg: any) => ({
          segment: String(seg?.segment ?? ''),
          confidence: typeof seg?.confidence === 'number' && Number.isFinite(seg.confidence) ? seg.confidence : 0,
          ...(typeof seg?.startTimeMillis === 'number' ? { startTimeMillis: seg.startTimeMillis } : {}),
          ...(typeof seg?.endTimeMillis === 'number' ? { endTimeMillis: seg.endTimeMillis } : {}),
        }))
      : undefined;
    out.push({ transcript, confidence, ...(segments ? { segments } : {}) });
  }
  return out;
}

function isSensitive(transcript: string): boolean {
  const norm = normalize(transcript);
  // A recognizer's second guess is never allowed to be the one that sends.
  if (SENSITIVE_PHRASE.test(norm) || /\bsend\b/.test(norm)) return true;
  const cmd = matchCommand(transcript);
  if (cmd && SENSITIVE_COMMAND_KINDS.has(cmd.kind)) return true;
  return false;
}

function matchesContext(transcript: string, context: ListenContext): boolean {
  const norm = normalize(transcript);
  if (!norm) return false;
  if (context === 'review' && REVIEW_EDIT_OR_ACTION.test(norm)) return true;
  const cmd = matchCommand(transcript);
  if (cmd && cmd.kind !== 'unknown') return true;
  // Also allow natural edit / correction phrases when reviewing or deciding.
  if ((context === 'reading' || context === 'general') && /^(?:no,?\s*)?the other one$|^i said\b.+\bnot\b/i.test(norm)) {
    return true;
  }
  return false;
}

const NUMBER_WORDS = ('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen '
  + 'sixteen seventeen eighteen nineteen twenty').split(' ');
const TENS = ['thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const DATE_WORDS = new Set(('monday tuesday wednesday thursday friday saturday sunday january february march april may june '
  + 'july august september october november december today tonight tomorrow noon midnight am pm morning afternoon evening '
  + 'first second third fourth fifth sixth seventh eighth ninth tenth hundred thousand million').split(' '));

// The numbers, dates, and names in a phrase: what a second guess may not change.
function facts(transcript: string): string {
  const out: string[] = [];
  transcript.split(/\s+/).forEach((raw, i) => {
    const word = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    const lower = word.toLowerCase();
    const n = NUMBER_WORDS.indexOf(lower);
    const ten = TENS.indexOf(lower);
    if (n >= 0) out.push(String(n));
    else if (ten >= 0) out.push(String((ten + 3) * 10));
    else if (/\d/.test(word) || DATE_WORDS.has(lower)) out.push(lower);
    else if (i > 0 && /^[A-Z]/.test(word) && lower !== 'i') out.push(lower);
  });
  return out.join(' ');
}

// "Don't archive it" must not become "archive it" on a second guess.
const NEGATION = /\b(?:no|not|never|don'?t|won'?t|can'?t|cannot)\b/;

export function selectBestHypothesis(
  alternatives: SpeechAlternative[],
  mode: ListenMode,
  context: ListenContext = mode === 'dictation' ? 'dictation' : 'general',
): HypothesisSelection {
  if (!alternatives.length) {
    return { text: '', rawTop: '', selectedIndex: 0, confidence: 0, reason: 'top_default', alternatives: [] };
  }

  const top = alternatives[0];

  // 1. Dictation ALWAYS preserves natural speech verbatim — never rewrite
  //    genuine words like "chew" into command verbs.
  if (mode === 'dictation' || context === 'dictation') {
    return {
      text: top.transcript,
      rawTop: top.transcript,
      selectedIndex: 0,
      confidence: top.confidence,
      reason: 'top_dictation',
      alternatives,
    };
  }

  // 2. If the top hypothesis already matches a valid in-context command/edit, keep it.
  if (matchesContext(top.transcript, context)) {
    return {
      text: top.transcript,
      rawTop: top.transcript,
      selectedIndex: 0,
      confidence: top.confidence,
      reason: 'top_command_match',
      alternatives,
    };
  }

  // 3. If the top hypothesis has very high acoustic confidence, trust what the
  //    user actually said (let the AI/conversational layer handle natural phrasing).
  if (top.confidence >= HIGH_CONFIDENCE) {
    return {
      text: top.transcript,
      rawTop: top.transcript,
      selectedIndex: 0,
      confidence: top.confidence,
      reason: 'top_high_confidence',
      alternatives,
    };
  }

  // 4. Inspect Apple's N-best alternatives[1..4] for an in-context match within
  //    acoustic confidence margin, strictly blocking promotion of sensitive actions.
  let bestIdx = -1;
  let bestScore = -1;
  const topFacts = facts(top.transcript);
  for (let i = 1; i < alternatives.length; i++) {
    const alt = alternatives[i];
    if (isSensitive(alt.transcript)) continue;
    if (!matchesContext(alt.transcript, context)) continue;
    if (NEGATION.test(normalize(top.transcript)) && !NEGATION.test(normalize(alt.transcript))) continue;
    // Fixing a command word must not quietly change a number, date, or name.
    // While a draft is under review it may not add one either.
    if ((topFacts || context === 'review') && facts(alt.transcript) !== topFacts) continue;

    // When Apple reports real confidences (> 0 on both), require closeness.
    const bothScored = top.confidence > 0 && alt.confidence > 0;
    if (bothScored && top.confidence - alt.confidence > MAX_CONFIDENCE_GAP) continue;

    // Score prefers higher confidence and higher native rank.
    const score = (bothScored ? alt.confidence : 0.5) - i * 0.03;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx > 0) {
    const chosen = alternatives[bestIdx];
    return {
      text: chosen.transcript,
      rawTop: top.transcript,
      selectedIndex: bestIdx,
      confidence: chosen.confidence,
      reason: 'nbest_context_match',
      alternatives,
    };
  }

  return {
    text: top.transcript,
    rawTop: top.transcript,
    selectedIndex: 0,
    confidence: top.confidence,
    reason: 'top_default',
    alternatives,
  };
}
