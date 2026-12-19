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

import { cues } from '../cues';

beforeEach(() => {
  impacts.length = 0;
  notifications.length = 0;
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

test('sendBegin plays a rising buildup ramp even right after thinking()', () => {
  jest.useFakeTimers();
  cues.thinking();
  impacts.length = 0;

  cues.sendBegin();
  expect(impacts).toEqual(['soft']);

  jest.advanceTimersByTime(105);
  expect(impacts).toEqual(['soft', 'light']);

  jest.advanceTimersByTime(105);
  expect(impacts).toEqual(['soft', 'light', 'medium']);

  jest.advanceTimersByTime(105);
  expect(impacts).toEqual(['soft', 'light', 'medium', 'rigid']);

  cues.sendPulse();
  expect(impacts).toEqual(['soft', 'light', 'medium', 'rigid', 'heavy']);
});

test('sendCancel stops queued buildup beats immediately', () => {
  jest.useFakeTimers();
  cues.sendBegin();
  expect(impacts).toEqual(['soft']);

  jest.advanceTimersByTime(105);
  expect(impacts).toEqual(['soft', 'light']);

  cues.sendCancel();
  jest.advanceTimersByTime(500);
  expect(impacts).toEqual(['soft', 'light']);
});

test('success cancels remaining buildup and fires Heavy release + Success notification', () => {
  jest.useFakeTimers();
  cues.sendBegin();
  cues.success();
  expect(impacts).toEqual(['soft', 'heavy']);
  expect(notifications).toEqual([]);

  jest.advanceTimersByTime(95);
  expect(notifications).toEqual(['success']);
  // Buildup timers were cancelled, so no stray light/medium/rigid beats fire.
  jest.advanceTimersByTime(500);
  expect(impacts).toEqual(['soft', 'heavy']);
});

test('attention cancels buildup and fires Warning + Medium halt beat', () => {
  jest.useFakeTimers();
  cues.sendBegin();
  cues.attention();
  expect(impacts).toEqual(['soft']);
  expect(notifications).toEqual(['warning']);

  jest.advanceTimersByTime(150);
  expect(impacts).toEqual(['soft', 'medium']);
  jest.advanceTimersByTime(500);
  expect(impacts).toEqual(['soft', 'medium']);
});
