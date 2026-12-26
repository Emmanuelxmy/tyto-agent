// Pure speech/audio text utilities for:
// 1. Acoustic echo rejection (preventing Tyto's own TTS from triggering
//    interruptions or becoming user instructions).
// 2. Overlap-deduplicating transcript merges across iOS 18+ segment finals and
//    long-dictation recognizer restarts.
// 3. Continuation/hesitation detection for natural pauses in commands.
// 4. Context-aware hands-free dictation completion ("done", "that's all") that
//    never mistakes quoted draft words for finish commands.

export function tokenizeSpeech(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

// Words that users commonly use to interrupt Tyto or control it.
const INTERRUPT_CUES = new Set([
  'wait', 'stop', 'pause', 'hold', 'hang', 'quiet', 'no', 'actually', 'cancel', 'never', 'help', 'undo', 'repeat',
]);

// How long after TTS stops acoustic tail/pipeline buffer can still arrive in
// the mic. Must be short enough that a user answering an A-or-B choice ("Alex
// Chen") right after the listen chime is never falsely rejected as echo.
const ECHO_TAIL_MS = 650;
// Slightly longer guard right after TTS ends for single-word confirmations
// ("yes", "send") echoing from a prompt like "Send it, change it, or cancel?".
const SENSITIVE_ECHO_GUARD_MS = 900;
const SENSITIVE_ECHO_WORDS = new Set(['yes', 'send', 'confirm', 'ok', 'okay']);

// Every phrase compose.ts accepts as permission to send.
export const AUTHORIZES_SEND = /^(?:re)?send(?: it)?(?: now| anyway| again anyway| duplicate)?$/;

export interface EchoEvaluation {
  isEcho: boolean;
  score: number;
  cleaned: string;
  strippedWords: number;
}

export class EchoTracker {
  private activeText = '';
  private activeTokens: string[] = [];
  private speaking = false;
  private lastSpokenText = '';
  private lastSpokenTokens: string[] = [];
  private lastEndedAt = 0;

  markSpeechStart(text: string): void {
    this.activeText = text;
    this.activeTokens = tokenizeSpeech(text);
    this.speaking = this.activeTokens.length > 0;
  }

  markSpeechEnd(text?: string, now = Date.now()): void {
    const final = text ?? this.activeText;
    const tokens = tokenizeSpeech(final);
    if (tokens.length) {
      this.lastSpokenText = final;
      this.lastSpokenTokens = tokens;
      this.lastEndedAt = now;
    }
    this.speaking = false;
    this.activeText = '';
    this.activeTokens = [];
  }

  clear(): void {
    this.speaking = false;
    this.activeText = '';
    this.activeTokens = [];
    this.lastSpokenText = '';
    this.lastSpokenTokens = [];
    this.lastEndedAt = 0;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  // How long ago Tyto last stopped talking (Infinity if never, 0 while talking).
  msSinceSpeechEnd(now = Date.now()): number {
    if (this.speaking) return 0;
    return this.lastEndedAt ? Math.max(0, now - this.lastEndedAt) : Infinity;
  }

  private referenceTokens(now: number): { tokens: string[]; msSinceEnd: number } | null {
    if (this.speaking && this.activeTokens.length) {
      return { tokens: this.activeTokens, msSinceEnd: 0 };
    }
    if (this.lastSpokenTokens.length && now - this.lastEndedAt <= SENSITIVE_ECHO_GUARD_MS) {
      return { tokens: this.lastSpokenTokens, msSinceEnd: Math.max(0, now - this.lastEndedAt) };
    }
    return null;
  }

  // Evaluate whether `transcript` is pure TTS echo, contains a leading echoed
  // prefix from barge-in/tail reverb, or is clean user speech.
  evaluate(transcript: string, now = Date.now()): EchoEvaluation {
    const trimmed = transcript.trim();
    if (!trimmed) return { isEcho: false, score: 0, cleaned: '', strippedWords: 0 };
    const ref = this.referenceTokens(now);
    if (!ref) return { isEcho: false, score: 0, cleaned: trimmed, strippedWords: 0 };

    const heard = tokenizeSpeech(trimmed);
    if (!heard.length) return { isEcho: false, score: 0, cleaned: trimmed, strippedWords: 0 };

    // 1. Check if the entire heard phrase is a contiguous slice of what Tyto
    //    is speaking or just spoke (classic loudspeaker feedback).
    if (isContiguousSubsequence(heard, ref.tokens)) {
      if (this.speaking || ref.msSinceEnd <= ECHO_TAIL_MS) {
        // A single interrupt word like "wait" or "stop" can appear inside an
        // email body; during active playback, require either >=2 echoed words or
        // non-interrupt word to call it echo.
        if (heard.length >= 2) {
          return { isEcho: true, score: 1, cleaned: '', strippedWords: heard.length };
        }
        const single = heard[0];
        if (!INTERRUPT_CUES.has(single)) {
          return { isEcho: true, score: 1, cleaned: '', strippedWords: 1 };
        }
      }
      // Within the sensitive guard window (up to 900ms), also block leaked
      // "send" / "yes" / "send it" even past the 650ms general tail.
      if (ref.msSinceEnd <= SENSITIVE_ECHO_GUARD_MS && heard.every((w) => SENSITIVE_ECHO_WORDS.has(w) || w === 'it')) {
        return { isEcho: true, score: 1, cleaned: '', strippedWords: heard.length };
      }
    }

    // Past the general acoustic tail window, only sensitive confirmation echo
    // checks apply — never reject ordinary user speech or A/B choice answers.
    if (!this.speaking && ref.msSinceEnd > ECHO_TAIL_MS) {
      return { isEcho: false, score: 0, cleaned: trimmed, strippedWords: 0 };
    }

    // 2. Check high token overlap (handles minor ASR mishearings of TTS echo,
    //    e.g., "alex chen moved friday meeting to 4" vs "alex chen moved fridays meeting to four").
    const overlap = tokenOverlapRatio(heard, ref.tokens);
    if (heard.length >= 3 && overlap >= 0.72) {
      return { isEcho: true, score: overlap, cleaned: '', strippedWords: heard.length };
    }
    // Two-word echo of non-interrupt words while actively speaking or right after.
    if (heard.length === 2 && overlap === 1 && !heard.some((w) => INTERRUPT_CUES.has(w))) {
      return { isEcho: true, score: 1, cleaned: '', strippedWords: 2 };
    }

    // 3. Strip a leading echoed prefix when the user barges in over playback
    //    (e.g. TTS: "...meeting to four o'clock", heard: "meeting to four wait was it three or four").
    const stripCount = findEchoPrefixLength(heard, ref.tokens);
    if (stripCount > 0 && stripCount < heard.length) {
      const cleaned = stripLeadingWords(trimmed, stripCount);
      // The words taken off may have been the person's own. "Do not send it"
      // must never arrive as "send it", so nothing cut short can authorize one.
      if (AUTHORIZES_SEND.test(tokenizeSpeech(cleaned).join(' '))) {
        return { isEcho: true, score: 1, cleaned: '', strippedWords: heard.length };
      }
      return {
        isEcho: false,
        score: stripCount / heard.length,
        cleaned,
        strippedWords: stripCount,
      };
    }

    return { isEcho: false, score: overlap, cleaned: trimmed, strippedWords: 0 };
  }

  // Returns true when live barge-in transcript represents genuine user speech
  // (not Tyto's own echo) and should immediately stop playback.
  isRealBargeInSpeech(transcript: string, now = Date.now()): { triggered: boolean; cleaned: string } {
    const res = this.evaluate(transcript, now);
    if (res.isEcho || !res.cleaned) return { triggered: false, cleaned: '' };
    const tokens = tokenizeSpeech(res.cleaned);
    if (!tokens.length) return { triggered: false, cleaned: '' };
    // Immediate trigger on known interrupt cue or any non-echo phrase.
    if (tokens.some((w) => INTERRUPT_CUES.has(w))) {
      return { triggered: true, cleaned: res.cleaned };
    }
    // For arbitrary non-cue words during active playback, require at least one
    // meaningful word (>=2 chars) with low echo score so brief acoustic pops
    // ("a", "uh") don't falsely interrupt.
    const substantial = tokens.some((w) => w.length >= 2) && res.score < 0.55;
    return { triggered: substantial, cleaned: substantial ? res.cleaned : '' };
  }
}

export const echoTracker = new EchoTracker();

// Removes words already known to be Tyto's from the front of a later partial.
// Null when the transcript no longer starts with them; '' when nothing safe is
// left (the same send-safety rule as above).
export function stripEchoPrefix(transcript: string, prefix: string[]): string | null {
  if (!prefix.length) return null;
  const heard = tokenizeSpeech(transcript);
  if (heard.length < prefix.length || !prefix.every((w, i) => heard[i] === w)) return null;
  const words = transcript.trim().split(/\s+/);
  let used = 0;
  let count = 0;
  while (used < words.length && count < prefix.length) count += tokenizeSpeech(words[used++]).length;
  const rest = stripLeadingWords(transcript, used);
  return AUTHORIZES_SEND.test(tokenizeSpeech(rest).join(' ')) ? '' : rest;
}

function isContiguousSubsequence(needle: string[], haystack: string[]): boolean {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function tokenOverlapRatio(heard: string[], ref: string[]): number {
  if (!heard.length || !ref.length) return 0;
  const refSet = new Set(ref);
  let hits = 0;
  for (const w of heard) {
    if (refSet.has(w)) hits++;
  }
  return hits / heard.length;
}

// Finds the longest leading prefix (>=2 tokens) of `heard` that matches a
// contiguous slice of `ref`, stopping before an interrupt cue or novel word.
function findEchoPrefixLength(heard: string[], ref: string[]): number {
  const maxCheck = Math.min(heard.length - 1, 12);
  for (let len = maxCheck; len >= 2; len--) {
    if (isContiguousSubsequence(heard.slice(0, len), ref)) {
      return len;
    }
  }
  return 0;
}

function stripLeadingWords(raw: string, wordCount: number): string {
  const parts = raw.trim().split(/\s+/);
  return parts.slice(wordCount).join(' ').replace(/^[,.;:!?\-–—\s]+/, '').trim();
}

// Merge accumulated `committed` text with an `incoming` finalized/restarted
// segment without duplicating words when iOS sends cumulative finals or
// overlapping boundary words across recognizer restarts.
export function mergeTranscript(committed: string, incoming: string): string {
  const left = committed.trim();
  const right = incoming.trim();
  if (!left) return right;
  if (!right) return left;

  const leftTokens = tokenizeSpeech(left);
  const rightTokens = tokenizeSpeech(right);
  if (!leftTokens.length) return right;
  if (!rightTokens.length) return left;

  // Case 1: Cumulative transcript — `right` begins with all of `left`.
  if (rightTokens.length >= leftTokens.length && tokensStartWith(rightTokens, leftTokens)) {
    return right;
  }

  // Case 2: Exact trailing duplicate — `left` already ends with `right`.
  if (leftTokens.length >= rightTokens.length && tokensEndWith(leftTokens, rightTokens)) {
    return left;
  }

  // Case 3: Boundary overlap across recognizer restarts (require >= 2 words so
  // natural sentence boundaries like "...to four. Four fifteen works." never
  // drop a real repeated word!).
  const maxOverlap = Math.min(6, leftTokens.length, rightTokens.length);
  for (let k = maxOverlap; k >= 2; k--) {
    let match = true;
    for (let i = 0; i < k; i++) {
      if (leftTokens[leftTokens.length - k + i] !== rightTokens[i]) {
        match = false;
        break;
      }
    }
    if (match) {
      const rest = right.split(/\s+/).slice(k).join(' ').trim();
      return rest ? `${left} ${rest}` : left;
    }
  }

  return `${left} ${right}`;
}

function tokensStartWith(full: string[], prefix: string[]): boolean {
  for (let i = 0; i < prefix.length; i++) {
    if (full[i] !== prefix[i]) return false;
  }
  return true;
}

function tokensEndWith(full: string[], suffix: string[]): boolean {
  const offset = full.length - suffix.length;
  for (let i = 0; i < suffix.length; i++) {
    if (full[offset + i] !== suffix[i]) return false;
  }
  return true;
}

// Detect utterances that are likely mid-thought or carry inline dictation, so
// command/decision endpointing waits through a natural 3-second thinking pause
// instead of cutting the user off mid-sentence.
const DICTATION_STARTER = /^(?:(?:ok|okay|hey|wait|actually|please)\s+)*(?:reply|respond|write\s+back|tell|let\s+\S+\s+know|email|e-mail|message|send\s+(?:an?\s+)?(?:email|message|reply)\s+to|change\s+(?:it|that|the\s+draft)|make\s+it|add|say)\b/i;
const CONTINUATION_ENDING = /(?:,|;|:|\.\.\.|…|\b(?:actually|wait|um|uh|er|hmm|and|but|or|so|because|that|to|about|at|on|for|with|from|in|of|the|a|an|say|saying|write|tell|make|change|instead|except|maybe|well|like|also))\s*$/i;

export function needsContinuationGrace(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return DICTATION_STARTER.test(t) || CONTINUATION_ENDING.test(t);
}

// Hands-free dictation completion phrases. Must appear as an explicit trailing
// completion cue (after a pause or standalone segment) — NEVER when quoted
// inside a sentence like "tell him I'm done with the slides" or "say done by 5".
const FINISH_PHRASES = [
  'end dictation',
  'finish dictation',
  'done dictating',
  "i'm done",
  'im done',
  'i am done',
  "that's all",
  'thats all',
  'that is all',
  "that's it",
  'thats it',
  'all done',
  'finished',
  'done',
];

const QUOTE_OR_CLAUSE_LEADIN = /\b(?:say|says|said|saying|write|wrote|writing|tell|told|telling|put|type|typed|quote|quoted|quoting|am|i'm|im|is|are|was|were|be|been|being|get|got|getting|almost|nearly|not|never|still|already|barely|just|half|mostly|once|when|until|if|before|after|you're|we're|they're|he's|she's|it's)\s*$/i;

export const MIN_FINISH_PAUSE_MS = 650;

export interface DictationFinishCheck {
  completed: boolean;
  body: string;
}

export function detectDictationCompletion(
  committed: string,
  current: string,
  pauseBeforeCurrentMs: number,
): DictationFinishCheck {
  const left = committed.trim();
  const right = current.trim();
  const combined = mergeTranscript(left, right);
  if (!combined) return { completed: false, body: '' };

  // Case A: User paused (so prior text was banked in `committed`), and the new
  // segment `current` is purely an explicit finish command.
  if (left && right && pauseBeforeCurrentMs >= MIN_FINISH_PAUSE_MS) {
    const rightNorm = normalizeFinishCandidate(right);
    if (FINISH_PHRASES.includes(rightNorm) && !QUOTE_OR_CLAUSE_LEADIN.test(left)) {
      return { completed: true, body: left };
    }
  }

  // Case B: Standalone finish command when dictation was resumed with held text
  // (e.g., user already had a draft/held partial and says only "that's all").
  if (!left && right) {
    const rightNorm = normalizeFinishCandidate(right);
    // Not "that's all": Tyto asks for it when it is holding their words, and
    // taking it off here left nothing to act on. Whoever holds them decides.
    if (['end dictation', 'finish dictation', 'done dictating', 'thats all', 'all done'].includes(rightNorm)) {
      return { completed: true, body: '' };
    }
  }

  // Case C: Recognizer appended an explicit multi-word finish cue onto the same
  // segment (e.g. "... four fifteen. End dictation" or "... four fifteen, that's all").
  // Only match unambiguous multi-word finish cues here (never bare "done" or
  // "finished" inside a single continuous utterance without a pause!).
  const unambiguous = /^(.*?)[\s,.!?;]+(end dictation|finish dictation|done dictating|that'?s all|all done)[.!?]*$/i;
  const m = combined.match(unambiguous);
  if (m) {
    const before = m[1].trim();
    if (before && !QUOTE_OR_CLAUSE_LEADIN.test(before)) {
      return { completed: true, body: before };
    }
  }

  return { completed: false, body: combined };
}

function normalizeFinishCandidate(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\s]/g, '')
    .trim();
}
