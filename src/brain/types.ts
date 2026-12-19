import type { ListenMode } from '../voice/listener';
import type { SpeakOutcome } from '../voice/speaker';

export interface InputMeta {
  // Listen turn/session metadata for rejecting stale speech recognition results.
  listenId?: number;
  startedAt?: number;
  heardAt?: number;
  stale?: boolean;
}

// One thing Tyto says, and what happens after it.
export interface Turn {
  say: string;
  // 'listen' (default) opens the mic again; 'end' closes the conversation;
  // 'pause' closes it but keeps the place; 'advance' goes on to the next email
  // without opening the mic, only while the user has asked for that.
  then?: 'listen' | 'end' | 'pause' | 'advance';
  // How to listen next: short command, or a dictated message.
  listen?: ListenMode;
  // Side effect to run once the line has been spoken (sign out, wipe data).
  after?: () => void | Promise<void>;
  // Reports actual TTS playback completion for turns that gate sensitive actions.
  // `words` is how many words of `say` were spoken, when known.
  onSpoken?: (outcome: SpeakOutcome, words?: number) => void;
}
