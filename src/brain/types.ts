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
}
