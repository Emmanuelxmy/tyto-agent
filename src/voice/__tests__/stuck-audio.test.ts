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
let mockIsSpeaking = false;
jest.mock('expo-speech', () => ({
  speak: (t: string, o: any) => mockSpeak(t, o),
  stop: async () => {},
  isSpeakingAsync: async () => mockIsSpeaking,
}));
jest.mock('expo-secure-store', () => ({}));

import { cues } from '../cues';
import { speaker } from '../speaker';

beforeEach(() => {
  jest.useFakeTimers();
  mockAudioMode = async () => {};
  mockSeek = async () => {};
  mockIsSpeaking = false;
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

test('speaker reports failed on speech error and stopped on interruption', async () => {
  mockSpeak.mockImplementationOnce((_text: string, opts: any) => { opts.onError(); });
  const failedPromise = speaker.speak('Draft readback.');
  await jest.advanceTimersByTimeAsync(100);
  expect(await failedPromise).toBe('failed');

  mockSpeak.mockImplementationOnce((_text: string, _opts: any) => {});
  const stoppedPromise = speaker.speak('Draft readback.');
  await jest.advanceTimersByTimeAsync(100);
  speaker.stop();
  expect(await stoppedPromise).toBe('stopped');
});

test('speaker reports uncertain (never done) when silence follows onStart without onDone', async () => {
  mockSpeak.mockImplementationOnce((_text: string, opts: any) => {
    opts.onStart();
    // Simulate iOS dropping audio/callback mid-utterance without firing onDone.
  });
  mockIsSpeaking = false;
  const p = speaker.speak('Draft readback that gets cut off silently.');
  await jest.advanceTimersByTimeAsync(4000);
  expect(await p).toBe('uncertain');
});

test('speaker distinguishes timeout and explicit cancel from done', async () => {
  // Backstop timeout while synthesizer stays stuck reporting speaking=true:
  mockIsSpeaking = true;
  mockSpeak.mockImplementationOnce((_text: string, opts: any) => { opts.onStart(); });
  const timedOut = speaker.speak('Short text.');
  await jest.advanceTimersByTimeAsync(20000);
  expect(await timedOut).toBe('timeout');

  // Explicit cancel:
  mockIsSpeaking = false;
  mockSpeak.mockImplementationOnce((_text: string, opts: any) => { opts.onStart(); });
  const cancelled = speaker.speak('Draft readback.');
  await jest.advanceTimersByTimeAsync(100);
  speaker.cancel();
  expect(await cancelled).toBe('cancelled');
});
