import type { ListenMode } from '../voice/listener';

// One thing Tyto says, and what happens after it.
export interface Turn {
  say: string;
  // 'listen' (default) opens the mic again; 'end' closes the conversation.
  then?: 'listen' | 'end';
  // How to listen next: short command, or a dictated message.
  listen?: ListenMode;
  // Side effect to run once the line has been spoken (sign out, wipe data).
  after?: () => void | Promise<void>;
  // Only while someone has asked for continuous reading: once this line has
  // been spoken to the end, what to say next instead of listening. A tap stops
  // it. `wanted` turns false if they tap while the next email is loading;
  // return null then, and leave everything as it was.
  next?: (wanted: () => boolean) => Promise<Turn | null>;
}
