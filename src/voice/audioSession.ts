import { setAudioModeAsync } from 'expo-audio';
import { settleWithin } from '../lib/timeout';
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

// Playback category: loudspeaker, unaffected by the mute switch or the
// proximity sensor. Music and podcasts are ducked while Tyto talks, except with
// VoiceOver on: ducking would turn the user's screen reader down too, and the
// two would keep lowering each other. Then Tyto mixes instead. It never touches
// the system volume, and VoiceOver's own Audio Ducking setting stays the
// user's to choose (it can still lower Tyto). Re-applied before every utterance because speech recognition
// switches the session to play-and-record and its AVAudioEngine teardown runs
// asynchronously on iOS.
//
// expo-audio's setAudioModeAsync omits AVAudioSession.Mode when options are
// non-empty (leaving any previous mode intact) and silently drops busy errors.
// We also explicitly set category + mode via ExpoSpeechRecognitionModule and
// verify the active category/mode/options took effect, retrying briefly if AVAudioEngine
// was still releasing the mic.
export async function enterPlaybackSession(): Promise<void> {
  noteAudioUse();
  const others = (await isVoiceOverEnabled()) ? 'mixWithOthers' : 'duckOthers';
  const wanted = { ...PLAYBACK, categoryOptions: [others] };
  try {
    await settleWithin(setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldRouteThroughEarpiece: false,
      interruptionMode: others,
    }), 1000);
  } catch {}

  const mod = nativeSpeechAudio;
  if (!mod?.setCategoryIOS) return;

  for (let attempt = 0; attempt < MAX_VERIFY_ATTEMPTS; attempt++) {
    try {
      mod.setCategoryIOS(wanted);
      mod.setAudioSessionActiveIOS?.(true);
      const current = mod.getAudioSessionCategoryAndOptionsIOS?.();
      // iOS reports mixWithOthers alongside duckOthers, so a leftover
      // duckOthers is the thing to look for.
      const ducking = !!current?.categoryOptions?.includes('duckOthers');
      if (!current || (current.category === wanted.category && current.mode === wanted.mode
        && (!current.categoryOptions || ducking === (others === 'duckOthers')))) {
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
