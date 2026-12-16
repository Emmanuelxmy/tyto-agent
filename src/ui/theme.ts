import type { Phase } from '../brain/conversation';

// Black and white, like the icon. State is shown by the owl's motion and the
// status line, not by color.
export const colors = {
  background: '#0A0A0C',
  text: '#FFFFFF',
  dim: '#8E8E93',
  faint: '#3A3A3C',
};

export const statusText: Record<Phase, string> = {
  idle: 'Tap anywhere to talk',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Tap to interrupt',
};
