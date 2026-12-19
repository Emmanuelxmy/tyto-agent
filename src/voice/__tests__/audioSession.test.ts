const mockSetAudioMode = jest.fn(async (_opts?: unknown) => {});
const mockSpeak = jest.fn((_text: string, opts: any) => { opts.onDone(); });

jest.mock('expo-audio', () => ({
  setAudioModeAsync: (opts: unknown) => mockSetAudioMode(opts),
}));
jest.mock('expo-speech', () => ({
  speak: (text: string, opts: any) => mockSpeak(text, opts),
  stop: async () => {},
  isSpeakingAsync: async () => false,
}));
jest.mock('expo-secure-store', () => ({}));

import {
  _setNativeAudioSessionForTest,
  enterPlaybackSession,
  RECOGNITION_SESSION,
} from '../audioSession';
import { voiceStore } from '../settings';
import { speaker } from '../speaker';

beforeEach(() => {
  mockSetAudioMode.mockClear();
  mockSpeak.mockClear();
  _setNativeAudioSessionForTest(null);
});

describe('iOS loudspeaker audio session routing', () => {
  it('uses default mode and defaultToSpeaker during speech recognition', () => {
    expect(RECOGNITION_SESSION.category).toBe('playAndRecord');
    expect(RECOGNITION_SESSION.mode).toBe('default');
    expect(RECOGNITION_SESSION.categoryOptions).toContain('defaultToSpeaker');
  });

  it('explicitly resets AVAudioSession to playback + spokenAudio and activates it', async () => {
    const setCategoryIOS = jest.fn();
    const setAudioSessionActiveIOS = jest.fn();
    const getAudioSessionCategoryAndOptionsIOS = jest.fn(() => ({
      category: 'playback',
      mode: 'spokenAudio',
      categoryOptions: ['duckOthers'],
    }));
    _setNativeAudioSessionForTest({
      setCategoryIOS,
      setAudioSessionActiveIOS,
      getAudioSessionCategoryAndOptionsIOS,
    });

    await enterPlaybackSession();

    expect(mockSetAudioMode).toHaveBeenCalledWith({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldRouteThroughEarpiece: false,
      interruptionMode: 'duckOthers',
    });
    expect(setCategoryIOS).toHaveBeenCalledTimes(1);
    expect(setCategoryIOS).toHaveBeenCalledWith({
      category: 'playback',
      mode: 'spokenAudio',
      categoryOptions: ['duckOthers'],
    });
    expect(setAudioSessionActiveIOS).toHaveBeenCalledWith(true);
  });

  it('retries when AVAudioEngine is still tearing down (busy error or stale playAndRecord mode)', async () => {
    let calls = 0;
    const setCategoryIOS = jest.fn(() => {
      calls++;
      if (calls === 1) throw new Error('AVAudioSessionErrorCodeIsBusy');
    });
    const setAudioSessionActiveIOS = jest.fn();
    const getAudioSessionCategoryAndOptionsIOS = jest.fn(() => {
      if (calls === 2) {
        return { category: 'playAndRecord', mode: 'measurement', categoryOptions: ['defaultToSpeaker'] };
      }
      return { category: 'playback', mode: 'spokenAudio', categoryOptions: ['duckOthers'] };
    });

    _setNativeAudioSessionForTest({
      setCategoryIOS,
      setAudioSessionActiveIOS,
      getAudioSessionCategoryAndOptionsIOS,
    });

    await enterPlaybackSession();

    expect(setCategoryIOS).toHaveBeenCalledTimes(3);
    expect(setAudioSessionActiveIOS).toHaveBeenCalledTimes(2);
  });

  it('does not throw if native category switching fails on every attempt', async () => {
    const setCategoryIOS = jest.fn(() => { throw new Error('session busy'); });
    _setNativeAudioSessionForTest({ setCategoryIOS });

    await expect(enterPlaybackSession()).resolves.toBeUndefined();
    expect(setCategoryIOS).toHaveBeenCalledTimes(3);
  });

  it('tells AVSpeechSynthesizer to use the application audio session', async () => {
    const outcome = await speaker.speak('Hello loud and clear.');
    expect(outcome).toBe('done');
    expect(mockSpeak).toHaveBeenCalledTimes(1);
    expect(mockSpeak.mock.calls[0][1].useApplicationAudioSession).toBe(true);
  });

  it('does not retry a sentence the user has already interrupted', async () => {
    const before = voiceStore.get();
    voiceStore.set({ ...before, voiceId: 'test-voice' });
    mockSpeak.mockImplementationOnce((_text: string, opts: any) => {
      // The retry waits for the audio session; the tap lands in that wait.
      mockSetAudioMode.mockImplementationOnce(async () => { speaker.stop(); });
      opts.onError();
    });
    expect(await speaker.speak('An old sentence.')).toBe('stopped');
    expect(mockSpeak).toHaveBeenCalledTimes(1);
    voiceStore.set(before);
  });
});
