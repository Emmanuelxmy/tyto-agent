// Tyto beside VoiceOver, calls and other audio.
import { AccessibilityInfo } from 'react-native';

const mockSetAudioMode = jest.fn(async (_o: any) => {});
const mockSpeak = jest.fn((_t: string, o: any) => { o.onDone(); });
const mockStop = jest.fn(async () => {});
let mockSpeaking = false;
jest.mock('expo-audio', () => ({ setAudioModeAsync: (o: any) => mockSetAudioMode(o) }));
jest.mock('expo-speech', () => ({
  speak: (t: string, o: any) => mockSpeak(t, o), stop: () => mockStop(), isSpeakingAsync: async () => mockSpeaking,
}));
jest.mock('expo-secure-store', () => ({}));

import { _setNativeAudioSessionForTest, enterPlaybackSession, noteAudioUse, releaseAudioSessionSoon } from '../audioSession';
import { Listener } from '../listener';
import { speaker } from '../speaker';

function nativeSession(stuck?: string[]) {
  let current: any = {};
  const native = {
    setCategoryIOS: jest.fn((o: any) => { current = { ...o, categoryOptions: stuck?.length ? stuck.splice(0) : o.categoryOptions }; }),
    setAudioSessionActiveIOS: jest.fn(),
    getAudioSessionCategoryAndOptionsIOS: () => current,
  };
  _setNativeAudioSessionForTest(native);
  return native;
}
const voiceOver = (on: boolean) => jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(on);

beforeEach(() => { jest.useFakeTimers(); mockSpeaking = false; mockSetAudioMode.mockClear(); mockStop.mockClear(); });
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); _setNativeAudioSessionForTest(null); });

describe('volume with VoiceOver', () => {
  it('mixes with VoiceOver instead of turning it down', async () => {
    voiceOver(true);
    const n = nativeSession();
    await enterPlaybackSession();
    expect(mockSetAudioMode.mock.calls[0][0]).toMatchObject({ interruptionMode: 'mixWithOthers' });
    expect(n.setCategoryIOS).toHaveBeenLastCalledWith({ category: 'playback', mode: 'spokenAudio', categoryOptions: ['mixWithOthers'] });
  });

  it('tries again when an old ducking option is still in force', async () => {
    voiceOver(true);
    const n = nativeSession(['mixWithOthers', 'duckOthers']);
    const p = enterPlaybackSession();
    await jest.advanceTimersByTimeAsync(500);
    await p;
    expect(n.setCategoryIOS).toHaveBeenCalledTimes(2);
  });

  it('still lowers music when VoiceOver is off', async () => {
    voiceOver(false);
    const n = nativeSession();
    await enterPlaybackSession();
    expect(n.setCategoryIOS).toHaveBeenLastCalledWith(expect.objectContaining({ categoryOptions: ['duckOthers'] }));
  });
});

describe('handing the audio back', () => {
  it('releases the session after a pause, telling other apps', async () => {
    const n = nativeSession();
    releaseAudioSessionSoon();
    expect(n.setAudioSessionActiveIOS).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(300);
    expect(n.setAudioSessionActiveIOS).toHaveBeenCalledWith(false, { notifyOthersOnDeactivation: true });
  });

  it('does not pull the session from under a conversation that has already resumed', async () => {
    const n = nativeSession();
    releaseAudioSessionSoon();
    noteAudioUse();
    await jest.advanceTimersByTimeAsync(1000);
    expect(n.setAudioSessionActiveIOS).not.toHaveBeenCalled();
  });
});

describe('a voice iOS has frozen', () => {
  it('is reported as interrupted, silenced, with the last word reached', async () => {
    voiceOver(false);
    mockSpeaking = true;
    mockSpeak.mockImplementationOnce((_t, o) => { o.onStart(); o.onBoundary({ charIndex: 0 }); o.onBoundary({ charIndex: 10 }); });
    const p = speaker.speak('The first door is locked. The second door is open.');
    await jest.advanceTimersByTimeAsync(9000);
    expect(await p).toBe('interrupted');
    expect(speaker.wordsSpoken()).toBe(2);
    expect(mockStop).toHaveBeenCalled();
  });

  it('is not mistaken for one that is merely long', async () => {
    voiceOver(false);
    mockSpeaking = true;
    let opts: any;
    mockSpeak.mockImplementationOnce((_t, o) => { opts = o; o.onStart(); });
    const text = Array(40).fill('word').join(' ');
    const p = speaker.speak(text);
    await jest.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 12; i++) { opts.onBoundary({ charIndex: i * 5 }); await jest.advanceTimersByTimeAsync(1500); }
    opts.onDone();
    expect(await p).toBe('done');
  });
});

describe('time to decide', () => {
  function rig() {
    const h: Record<string, (e?: any) => void> = {};
    const native = { addListener: (n: string, f: any) => { h[n] = f; }, start: jest.fn(), stop: jest.fn(), abort: jest.fn() };
    return { l: new Listener(native), native, emit: (n: string, e?: any) => h[n]?.(e) };
  }
  it('waits 20 seconds for the first word after an email, 7 for an ordinary command', async () => {
    for (const [mode, ms] of [['decision', 20_000], ['command', 7000]] as const) {
      const { l, native, emit } = rig();
      const p = l.listen(mode); emit('start');
      await jest.advanceTimersByTimeAsync(ms - 200);
      expect(native.stop).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(600);
      expect(native.stop).toHaveBeenCalled();
      emit('end');
      expect(await p).toEqual({ kind: 'silence' });
    }
  });

  it('keeps the words heard before a call, without offering them as a command', async () => {
    const { l, emit } = rig();
    const p = l.listen('dictation'); emit('start');
    emit('result', { isFinal: false, results: [{ transcript: 'send it to' }] });
    expect(l.partial()).toBe('send it to');
    emit('error', { error: 'interrupted' });
    expect(await p).toEqual({ kind: 'cancelled', interrupted: true, text: 'send it to' });
    expect(l.partial()).toBe('');
  });
});
