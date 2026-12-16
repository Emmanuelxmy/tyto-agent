// The mic only reopens after Tyto finishes speaking and chiming, so a native
// audio call that never answers must not be able to hold up the conversation.
const never = () => new Promise<void>(() => {});
const mockPlay = jest.fn();
const mockSpeak = jest.fn((_text: string, opts: any) => { opts.onDone(); });
let mockAudioMode: () => Promise<void> = async () => {};
let mockSeek: () => Promise<void> = async () => {};

jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({ seekTo: () => mockSeek(), play: mockPlay, volume: 1 }),
  setAudioModeAsync: () => mockAudioMode(),
}));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-speech', () => ({ speak: (t: string, o: any) => mockSpeak(t, o), stop: async () => {}, isSpeakingAsync: async () => false }));
jest.mock('expo-secure-store', () => ({}));

import { cues } from '../cues';
import { speaker } from '../speaker';

beforeEach(() => {
  jest.useFakeTimers();
  mockAudioMode = async () => {};
  mockSeek = async () => {};
  mockPlay.mockClear();
});
afterEach(() => { jest.useRealTimers(); });

const within = async (p: Promise<unknown>, ms: number) => {
  let done = false;
  p.then(() => { done = true; });
  await jest.advanceTimersByTimeAsync(ms);
  return done;
};

test('a chime that will not start does not keep the mic closed, and never sounds late', async () => {
  let finishSeek = () => {};
  mockSeek = () => new Promise((r) => { finishSeek = r; });
  expect(await within(cues.listening(), 2000)).toBe(true);
  finishSeek();
  await jest.advanceTimersByTimeAsync(100);
  expect(mockPlay).not.toHaveBeenCalled();
});

test('speech goes ahead when the audio session never answers', async () => {
  mockAudioMode = never;
  expect(await within(speaker.speak('Hello there.'), 2500)).toBe(true);
  expect(mockSpeak).toHaveBeenCalled();
});
