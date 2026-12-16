const created: { source: unknown; options: any }[] = [];

jest.mock('expo-audio', () => ({
  createAudioPlayer: (source: unknown, options: unknown) => {
    created.push({ source, options });
    return { seekTo: async () => {}, play: () => {}, volume: 1 };
  },
  setAudioModeAsync: async () => {},
}));
jest.mock('expo-haptics', () => ({
  impactAsync: async () => {},
  selectionAsync: async () => {},
  notificationAsync: async () => {},
  ImpactFeedbackStyle: {},
  NotificationFeedbackType: {},
}));

import { cues } from '../cues';

// expo-audio deactivates the audio session ~100ms after a sound finishes.
// The listening chime is followed straight away by the recognizer starting
// the mic; a deactivation landing mid-start makes AVAudioEngine throw
// "Input HW format is invalid", which crashes the app.
test('the listening chime keeps the audio session active for the recognizer', async () => {
  await cues.listening();
  expect(created).toHaveLength(1);
  expect(created[0].options?.keepAudioSessionActive).toBe(true);
});

test('the end chime lets the session go so other audio is unducked', async () => {
  await cues.ended();
  expect(created[1].options?.keepAudioSessionActive).toBeFalsy();
});
