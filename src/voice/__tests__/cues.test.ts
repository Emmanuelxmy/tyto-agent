const created: { source: unknown; options: any }[] = [];
const impacts: string[] = [];
const notifications: string[] = [];

jest.mock('expo-audio', () => ({
  createAudioPlayer: (source: unknown, options: unknown) => {
    created.push({ source, options });
    return { seekTo: async () => {}, play: () => {}, volume: 1 };
  },
  setAudioModeAsync: async () => {},
}));
jest.mock('expo-haptics', () => ({
  impactAsync: async (style: string) => { impacts.push(style); },
  selectionAsync: async () => {},
  notificationAsync: async (type: string) => { notifications.push(type); },
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
}));

import { cues, setCueSettings } from '../cues';

beforeEach(() => {
  impacts.length = 0;
  notifications.length = 0;
  setCueSettings({ sound: true, haptics: true, processingSound: false });
});

afterEach(() => {
  cues.sendCancel();
  jest.useRealTimers();
});

// expo-audio deactivates the audio session ~100ms after a sound finishes.
// The listening chime is followed straight away by the recognizer starting
// the mic; a deactivation landing mid-start makes AVAudioEngine throw
// "Input HW format is invalid", which crashes the app.
test('the listening chime keeps the audio session active for the recognizer', async () => {
  await cues.listening();
  expect(created).toHaveLength(1);
  expect(created[0].options?.keepAudioSessionActive).toBe(true);
  expect(impacts).toEqual(['light']);
});

test('the end chime lets the session go so other audio is unducked', async () => {
  await cues.ended();
  expect(created[1].options?.keepAudioSessionActive).toBeFalsy();
});

test('thinking() plays the listen-stop cue while keeping the audio session active', () => {
  const before = created.length;
  cues.thinking();
  expect(impacts).toEqual(['soft']);
  expect(created.length).toBe(before + 1);
  expect(created[created.length - 1].options?.keepAudioSessionActive).toBe(true);
});

test('working() is silent by default and plays only when processingSound is enabled', () => {
  const before = created.length;
  cues.working();
  expect(created.length).toBe(before);

  setCueSettings({ processingSound: true });
  cues.working();
  expect(created.length).toBe(before); // reuses the already-created keep-session stop player
});

// Few and distinct: each moment is exactly one call, at once and with no tail.
const felt = (fn: () => void) => {
  jest.useFakeTimers();
  impacts.length = 0;
  notifications.length = 0;
  fn();
  jest.advanceTimersByTime(2000);
  jest.useRealTimers();
  return [...impacts, ...notifications];
};

test('a send is one beat out, at most one while waiting, one answer', () => {
  expect(felt(() => cues.sendBegin())).toEqual(['medium']);
  expect(felt(() => cues.sendPulse())).toEqual(['soft']);
  expect(felt(() => cues.success())).toEqual(['success']);
});

test('sent, not sent and not sure are three different patterns', () => {
  expect(felt(() => cues.success())).toEqual(['success']);
  expect(felt(() => cues.attention('rejected'))).toEqual(['error']);
  expect(felt(() => cues.attention('unknown'))).toEqual(['warning']);
  // Until told which, never claim it failed.
  expect(felt(() => cues.attention())).toEqual(['warning']);
});

test('Home is a single knock', () => {
  expect(felt(() => cues.home())).toEqual(['rigid']);
});
