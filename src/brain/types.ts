import type { EndpointReason, ListenMode } from '../voice/listener';
import type { Doubt } from './spelling';
import type { SpeakOutcome } from '../voice/speaker';

export interface InputMeta {
  // Listen turn/session metadata for rejecting stale speech recognition results.
  listenId?: number;
  startedAt?: number;
  heardAt?: number;
  stale?: boolean;
  // Engine–policy contract fields (docs/CONVERSATION_CONTRACT.md).
  turnId?: number;
  epoch?: number;
  signal?: AbortSignal;
  source?: 'voice' | 'tap' | 'control' | 'magicTap';
  mode?: ListenMode;
  endpointReason?: EndpointReason;
  interruptedSpeech?: boolean;
  bargeInMs?: number;
  spokenWords?: number;
  echoFiltered?: boolean;
  voiceOverRunning?: boolean;
  // A name in dictation the recognizer wasn't sure how to spell, and the
  // names of people they know, to settle it without asking where possible.
  doubt?: Doubt;
  known?: string[];
  // They've said these words are the message, not a question for Tyto.
  forThem?: boolean;
  // Their last request again, with the misheard word put right. Once only.
  mended?: boolean;
}

// One thing Tyto says, and what happens after it.
export interface Turn {
  say: string;
  // 'listen' (default) opens the mic again; 'end' closes the conversation;
  // 'pause' closes it but keeps the place; 'advance' goes on to the next email
  // without opening the mic, only while the user has asked for that.
  then?: 'listen' | 'end' | 'pause' | 'advance';
  // How to listen next: short command, decision, or a dictated message.
  listen?: ListenMode;
  // Side effect to run once the line has been spoken (sign out, wipe data).
  after?: () => void | Promise<void>;
  // Reports actual TTS playback completion for turns that gate sensitive actions.
  // `words` is how many words of `say` were spoken, when known.
  onSpoken?: (outcome: SpeakOutcome, words?: number) => void;
  // Tyto's own line saying a draft has just been kept. Never set on anything
  // that could hold words from an email: it decides what "bin it" means.
  keptDraft?: boolean;
  // Speak nothing (at most one subtle end cue when transitioning to paused).
  quiet?: boolean;
  // Outside dictation, 'none' goes quiet immediately after speaking; 'brief'
  // (or default) opens one bounded listening window, then pauses silently.
  followUp?: 'listen' | 'brief' | 'none';
  // Whether echo-guarded hands-free voice barge-in may run during this turn.
  // Explicitly false for send-confirmation readbacks and sensitive prompts.
  allowVoiceBargeIn?: boolean;
  // They named something Tyto couldn't find. On the way to the person this is
  // a last resort: someone who understands the sentence better goes first.
  notFound?: string;
  // Optional deduplication key for accessibility announcements.
  dedupeKey?: string;
}
