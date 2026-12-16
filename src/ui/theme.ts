import type { Phase } from '../brain/conversation';

// Graphite on white paper. State is shown by how the dust moves and by the
// status line, not by color. `dim` keeps strong contrast for low vision.
export const colors = {
  background: '#FFFFFF',
  text: '#111113',
  dim: '#4A4A4F',
  faint: '#8A8A90',
};

export const statusText: Record<Phase, string> = {
  idle: 'Tap anywhere to talk',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Tap to interrupt',
};
