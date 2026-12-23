// Adaptive silence / end-of-speech timing for Tyto.
// Goals:
// - Clearly complete short commands ("yes", "next", "read the last one")
//   finish quickly (~1.2s) so conversation feels responsive.
// - Natural hesitation, unfinished sentences, conjunctions, and dictation-starting
//   commands ("Reply saying... [4s] ...I'll be there tomorrow", "I'm going to...
//   um... [5s] ...actually, never mind") NEVER get cut off prematurely.
// - Extended dictation allows >= 5 seconds of natural hesitation (5.2s base,
//   6.5s after unfinished clauses/fillers).
// - Silence alone NEVER authorizes sending.

import type { ListenMode } from './listener';

export type EndpointProfile = 'complete_command' | 'standard_command' | 'likely_finished' | 'dictation_starter' | 'hesitation' | 'dictation' | 'dictation_hesitation';

// Base silence windows (ms after last transcript update or active speech energy).
export const COMPLETE_COMMAND_PAUSE_MS = 1200;
export const STANDARD_COMMAND_PAUSE_MS = 1800;
// Sounds finished, but could still go on ("send it to her … sister"). A wait is
// cheaper than a sentence cut in half.
export const LIKELY_FINISHED_PAUSE_MS = 3000;
export const DICTATION_STARTER_PAUSE_MS = 4200;
export const HESITATION_COMMAND_PAUSE_MS = 5200;
export const DICTATION_PAUSE_MS = 5200;
export const DICTATION_HESITATION_PAUSE_MS = 6500;

// Clearly complete short commands that do not expect a trailing continuation.
const COMPLETE_SHORT_COMMAND = /^(?:yes|yeah|yep|yup|no|nope|nah|next|next one|previous|go back|the other one|other one|undo|cancel|never ?mind|stop|stop listening|pause|hold on|wait|help|repeat|read it|read it back|read that back|read it again|read the exact words|read the last one|read the newest one|check my email|check email|check sent|list my email|archive|archive it|delete|delete it|trash it|faster|slower|goodbye|bye|keep going|continue|more|resume|done|that's all|i'm done|number (?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)|the (?:first|second|third|fourth|fifth) one|less formal|more formal|shorter|make it shorter|warmer|make it warmer)$/i;

// Utterances that open inline dictation or a multi-part instruction, where a
// 3–4 second mid-sentence pause is completely normal.
const DICTATION_STARTER = /^(?:(?:ok|okay|hey|wait|actually|please)\s+)*(?:reply|respond|write\s+back|tell|let\s+\S+\s+know|email|e-mail|message|send\s+(?:an?\s+)?(?:email|message|reply)\s+to|change\s+(?:it|that|the\s+draft)|make\s+it|add|say)\b/i;

// Unfinished sentences, hesitation words, fillers, and trailing conjunctions/
// prepositions/modals that strongly indicate more speech is coming.
const STRONG_HESITATION_END = /(?:,|;|:|\.\.\.|…|\b(?:um+|uh+|er+|erm+|hmm+|mm+|well|like|actually|wait|let me think|let me see|let me just|hold on|bear with me|(?:give me |just )(?:a|one) (?:sec|second|minute|moment)|one sec(?:ond)?|the thing is|i mean|i was wondering|so anyway|i'm going to|im going to|i am going to|going to|gonna|want to|wanna|would like to|reply saying|saying|tell (?:him|her|them)|make that|change (?:it|that) to|probably|maybe|perhaps|might|should|could|would|will|can|think|guess|suppose|and|but|or|so|because|if|when|while|although|unless|that|which|who|to|about|at|on|for|with|from|in|of|into|the|a|an|my|our|their|his|her|instead|except|also|plus|then))\s*$/i;

// Very short filler-only fragments ("I'm going to", "Wait,", "Actually,").
const INCOMPLETE_FRAGMENT = /^(?:i'?m|i am|we'?re|i want|i'd like|let me|can you|could you|reply|tell|email|change|actually|wait|um+|uh+|so|well|no,?\s*wait)$/i;

// Finished sentences that happen to end in one of those words: "archive that",
// "who's it from", "send it to her", "leave it then". Treating them as cut
// short made Tyto wait over five seconds after people had plainly finished.
// "Tell him that", "change it to" and "what did Sam say about" stay unfinished.
const FINISHED = new RegExp([
  /\b(?:read|open|archive|delete|bin|trash|undo|repeat|skip|keep|leave|stop|do|cancel|forget|close|play|check|reread|file|remove|save|send|mark)(?: (?:me|him|her|them|us))? (?:that|this|it)(?: then)?$/,
  /\b(?:to|for|from|with|phone|ring|call|pay|email) (?:her|him|them)$/,
  /\b(?:who|what|where|which)\b.*(?:'s|\bis|\bwas|\bare|\bwere) (?:\S+ ){0,2}(?:it|that|this|they|he|she|one)(?: \S+)? (?:about|from|for|to|at|in|on|with)$/,
  /\b(?:carry|go|come|coming|get|move) (?:on|in)$/,
  /\b(?:do|did|don't|would) (?:you|they|he|she) think$/,
  /\S \S.* and (?:when|who)$/,
  /\S \S.*(?<!\b(?:and|but|or|so|if|when|until|by|since)) then$/,
].map((r) => r.source).join('|'), 'i');

// Closed questions and changes that FINISHED or DICTATION_STARTER would hold.
const WHO_TO = /^who(?:'s| is) (?:it|this|that) (?:going )?(?:to|for|from)$/i;
// "Send it … to Alex instead": sent is sent, so nobody is hurried here.
const SENDS = /^send(?: (?:it|now|anyway))?$/i;
const NEW_DAY = /^(?:(?:ok|okay|yes|yeah|no|actually) )?(?:make|change) it (?:to )?(?:(?:next|this) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tonight|tomorrow)$/i;

function cleanForEndpoint(text: string): string {
  return text
    .trim()
    .replace(/[‘’`]/g, "'")
    .replace(/[.!?]+$/, '')
    .trim();
}

export interface AdaptivePauseDecision {
  pauseMs: number;
  profile: EndpointProfile;
}

export function adaptivePauseThreshold(mode: ListenMode, rawText: string): AdaptivePauseDecision {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      pauseMs: mode === 'dictation' ? DICTATION_PAUSE_MS : STANDARD_COMMAND_PAUSE_MS,
      profile: mode === 'dictation' ? 'dictation' : 'standard_command',
    };
  }

  const normalized = cleanForEndpoint(trimmed);
  const hasTrailingPunctuation = /(?:[,;:]|\.\.\.|…)$/.test(trimmed);
  const mightEnd = mode !== 'dictation' && FINISHED.test(normalized);
  const hasHesitation = hasTrailingPunctuation || (!mightEnd && STRONG_HESITATION_END.test(normalized)) || INCOMPLETE_FRAGMENT.test(normalized);

  if (mode === 'dictation') {
    return hasHesitation
      ? { pauseMs: DICTATION_HESITATION_PAUSE_MS, profile: 'dictation_hesitation' }
      : { pauseMs: DICTATION_PAUSE_MS, profile: 'dictation' };
  }

  // Command / decision mode:
  // Sends are not hurried here: "yes send it ... tomorrow" must not send.
  if (!hasTrailingPunctuation) {
    if (WHO_TO.test(normalized)) return { pauseMs: STANDARD_COMMAND_PAUSE_MS, profile: 'standard_command' };
    if (SENDS.test(normalized)) return { pauseMs: LIKELY_FINISHED_PAUSE_MS, profile: 'likely_finished' };
    if (NEW_DAY.test(normalized)) return { pauseMs: LIKELY_FINISHED_PAUSE_MS, profile: 'likely_finished' };
  }

  // 1. Unfinished sentences, fillers, or hesitation words get >= 5.2s so
  //    4-5 second thinking pauses never cut the user off.
  if (hasHesitation && !COMPLETE_SHORT_COMMAND.test(normalized)) {
    return { pauseMs: HESITATION_COMMAND_PAUSE_MS, profile: 'hesitation' };
  }

  if (mightEnd && !COMPLETE_SHORT_COMMAND.test(normalized) && !DICTATION_STARTER.test(normalized)) {
    return { pauseMs: LIKELY_FINISHED_PAUSE_MS, profile: 'likely_finished' };
  }

  // 2. Clearly complete short commands finish briskly (~1.2s).
  if (COMPLETE_SHORT_COMMAND.test(normalized)) {
    return { pauseMs: COMPLETE_COMMAND_PAUSE_MS, profile: 'complete_command' };
  }

  // 3. Inline dictation / reply / edit starters get 4.2s to allow natural
  //    pauses and mid-sentence self-corrections.
  if (DICTATION_STARTER.test(normalized)) {
    return { pauseMs: DICTATION_STARTER_PAUSE_MS, profile: 'dictation_starter' };
  }

  // 4. Default natural command pause.
  return { pauseMs: STANDARD_COMMAND_PAUSE_MS, profile: 'standard_command' };
}
