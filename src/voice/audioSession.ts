import { setAudioModeAsync } from 'expo-audio';
import { settleWithin } from '../lib/timeout';

// Playback category: loudspeaker, unaffected by the mute switch or the
// proximity sensor, and other audio (including VoiceOver) is ducked while
// Tyto talks. Re-applied before every utterance because speech recognition
// switches the session to play-and-record.
export async function enterPlaybackSession(): Promise<void> {
  try {
    await settleWithin(setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldRouteThroughEarpiece: false,
      interruptionMode: 'duckOthers',
    }), 1000);
  } catch {}
}

// Session the recognizer sets up for itself. defaultToSpeaker keeps any
// sound during recognition on the loudspeaker instead of the earpiece (the
// bug testers hit holding the phone to their face).
export const RECOGNITION_SESSION = {
  category: 'playAndRecord',
  categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
  mode: 'measurement',
} as const;
