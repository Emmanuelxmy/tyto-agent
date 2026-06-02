import { useCallback } from 'react';
import { setAudioModeAsync } from 'expo-audio';
import * as Speech from 'expo-speech';
import { useVoiceOver } from './useVoiceOver';

// iOS audio session for Tyto's speech.
//   playsInSilentMode: true        — the mute switch must NOT silence an
//                                    assistive voice the user relies on.
//   interruptionMode: 'duckOthers' — the critical one. Puts Tyto in the
//                                    Playback category at full media volume
//                                    AND tells iOS to automatically lower
//                                    VoiceOver (and any other audio) while
//                                    Tyto speaks, then restore it. Without
//                                    this, expo-speech inherits a default
//                                    session that plays Tyto at low gain
//                                    and forces users to crank system
//                                    volume, which then makes VoiceOver
//                                    deafening between turns (Andrew Law
//                                    cohort-1 report). expo-speech's iOS
//                                    `usesApplicationAudioSession` defaults
//                                    to true, so it inherits whatever this
//                                    setAudioModeAsync call configures.
const PLAYBACK_MODE = {
  allowsRecording: false,
  playsInSilentMode: true,
  shouldRouteThroughEarpiece: false,
  interruptionMode: 'duckOthers',
} as const;

// 0.25x steps from 0.75 to 2.0 — small enough that "faster" / "slower"
// feels like a nudge rather than a jolt. 0.5x was too slow to be useful.
export const SPEED_STOPS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;
export type SpeedStop = typeof SPEED_STOPS[number];

export interface SpeakOptions {
  speed?: SpeedStop;
  voice?: string;
  onDone?: () => void;
}

// When VoiceOver is active, delay the start of Tyto's utterance so VoiceOver
// can finish whatever focus announcement it has pending. RN doesn't expose
// "VoiceOver is currently speaking", so this is a pragmatic gap-filler.
const VO_LEAD_DELAY_MS = 250;
const BASE_AUDIO_PRIMING_MS = 80;

export function useSpeech() {
  const { isActiveRef: voiceOverRef } = useVoiceOver();

  const speak = useCallback(async (text: string, options?: SpeakOptions) => {
    await setAudioModeAsync(PLAYBACK_MODE);
    const delay = BASE_AUDIO_PRIMING_MS + (voiceOverRef.current ? VO_LEAD_DELAY_MS : 0);
    await new Promise<void>(resolve => setTimeout(resolve, delay));
    Speech.stop();
    Speech.speak(text, {
      rate: options?.speed ?? 1.0,
      voice: options?.voice,
      // Pin to max — combined with the duckOthers audio mode above, this is
      // what makes Tyto actually audible on the cohort's devices.
      volume: 1.0,
      onDone: options?.onDone,
      onError: options?.onDone,
    });
  // voiceOverRef is a stable ref — intentionally omitted from deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stop = useCallback(() => {
    Speech.stop();
  }, []);

  return { speak, stop, SPEED_STOPS };
}
