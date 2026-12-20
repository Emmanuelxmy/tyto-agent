import { setAudioModeAsync } from 'expo-audio';
import { settleWithin } from '../lib/timeout';
import { diagnostics } from './diagnostics';
import { isVoiceOverEnabled } from './voiceover';

export interface NativeAudioSessionControl {
  setCategoryIOS?: (options: {
    category: string;
    categoryOptions: string[];
    mode?: string;
  }) => void;
  setAudioSessionActiveIOS?: (active: boolean, options?: { notifyOthersOnDeactivation: boolean }) => void;
  getAudioSessionCategoryAndOptionsIOS?: () => {
    category?: string;
    mode?: string;
    categoryOptions?: string[];
  };
}

let nativeSpeechAudio: NativeAudioSessionControl | null = null;
try {
  nativeSpeechAudio = require('expo-speech-recognition').ExpoSpeechRecognitionModule ?? null;
} catch {}

// Test hook so unit tests can verify iOS AVAudioSession retry/verification
// behavior without requiring the native module.
export function _setNativeAudioSessionForTest(mod: NativeAudioSessionControl | null): void {
  nativeSpeechAudio = mod;
}

const PLAYBACK = { category: 'playback', mode: 'spokenAudio' };

const MAX_VERIFY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 80;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Tracks whether iOS took the audio session away (phone call, Siri, alarm)
// so resume can restore the session cleanly.
let interruptedBySystem = false;

export function markAudioInterrupted(): void {
  interruptedBySystem = true;
  diagnostics.record({ kind: 'audio_interrupted', category: 'audio_session' });
}

export function wasAudioInterrupted(): boolean {
  return interruptedBySystem;
}

export function clearAudioInterrupted(): void {
  if (!interruptedBySystem) return;
  interruptedBySystem = false;
  diagnostics.record({ kind: 'audio_restored', category: 'audio_session' });
}

// Playback category: loudspeaker, unaffected by the mute switch or the
// proximity sensor. Music and podcasts are ducked while Tyto talks, except with
// VoiceOver on: ducking would turn the user's screen reader down too, and the
// two would keep lowering each other. Then Tyto mixes instead.
//
// `isAlive` lets a cancelled speak() abort session switching immediately so a
// stale playback setup can never clobber an active microphone session.
export async function enterPlaybackSession(isAlive?: () => boolean): Promise<void> {
  if (isAlive && !isAlive()) return;
  noteAudioUse();
  const others = (await isVoiceOverEnabled()) ? 'mixWithOthers' : 'duckOthers';
  if (isAlive && !isAlive()) return;
  const wanted = { ...PLAYBACK, categoryOptions: [others] };
  try {
    await settleWithin(setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldRouteThroughEarpiece: false,
      interruptionMode: others,
    }), 1000);
  } catch {}
  if (isAlive && !isAlive()) return;

  const mod = nativeSpeechAudio;
  if (!mod?.setCategoryIOS) {
    clearAudioInterrupted();
    return;
  }

  for (let attempt = 0; attempt < MAX_VERIFY_ATTEMPTS; attempt++) {
    if (isAlive && !isAlive()) return;
    try {
      mod.setCategoryIOS(wanted);
      mod.setAudioSessionActiveIOS?.(true);
      const current = mod.getAudioSessionCategoryAndOptionsIOS?.();
      // iOS reports mixWithOthers alongside duckOthers, so a leftover
      // duckOthers is the thing to look for.
      const ducking = !!current?.categoryOptions?.includes('duckOthers');
      if (!current || (current.category === wanted.category && current.mode === wanted.mode
        && (!current.categoryOptions || ducking === (others === 'duckOthers')))) {
        clearAudioInterrupted();
        return;
      }
    } catch {
      // AVAudioSessionErrorCodeIsBusy can fire while AVAudioEngine is tearing
      // down right after speech recognition stops; retry briefly.
    }
    if (attempt < MAX_VERIFY_ATTEMPTS - 1) {
      await wait(RETRY_DELAY_MS);
    }
  }
}

// Restore normal audio after a system interruption (call, Siri, route change)
// once the user intentionally resumes.
export async function restoreAudioSessionAfterInterruption(): Promise<void> {
  await enterPlaybackSession();
  clearAudioInterrupted();
}

// Counts every use of the session, so a late release can tell it's in use again.
let uses = 0;
export function noteAudioUse(): void {
  uses += 1;
}

const RELEASE_DELAY_MS = 300;

// Hand the audio back after Tyto stops (pause, call, app left). An active
// session keeps music and other speech turned down for as long as it is held.
// Waits for the recognizer's own teardown, and does nothing if Tyto has started
// talking or listening again by then.
export function releaseAudioSessionSoon(): void {
  const seen = uses;
  setTimeout(() => {
    if (uses !== seen) return;
    try {
      nativeSpeechAudio?.setAudioSessionActiveIOS?.(false, { notifyOthersOnDeactivation: true });
    } catch {}
  }, RELEASE_DELAY_MS);
}

// Session the recognizer sets up for itself. defaultToSpeaker keeps any
// sound during recognition on the loudspeaker instead of the earpiece, and
// mode: 'default' avoids Apple's 'measurement' mode (which lowers output
// dynamics and can linger if a subsequent category switch omits mode).
export const RECOGNITION_SESSION = {
  category: 'playAndRecord',
  categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
  mode: 'default',
} as const;

// Full-duplex session used only when hands-free barge-in is enabled (and
// VoiceOver is off). Paired with iosVoiceProcessingEnabled: true for hardware
// acoustic echo cancellation alongside the software EchoTracker.
export const BARGE_IN_SESSION = {
  category: 'playAndRecord',
  categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
  mode: 'default',
} as const;
