import { useCallback } from 'react';
import { setAudioModeAsync } from 'expo-audio';
import * as Speech from 'expo-speech';

const PLAYBACK_MODE = {
  allowsRecording: false,
  playsInSilentMode: true,
  shouldRouteThroughEarpiece: false,
} as const;

export const SPEED_STOPS = [0.5, 1.0, 1.5, 2.0] as const;
export type SpeedStop = typeof SPEED_STOPS[number];

export interface SpeakOptions {
  speed?: SpeedStop;
  voice?: string;
  onDone?: () => void;
}

export function useSpeech() {
  const speak = useCallback(async (text: string, options?: SpeakOptions) => {
    await setAudioModeAsync(PLAYBACK_MODE);
    await new Promise<void>(resolve => setTimeout(resolve, 80));
    Speech.stop();
    Speech.speak(text, {
      rate: options?.speed ?? 1.0,
      voice: options?.voice,
      onDone: options?.onDone,
      onError: options?.onDone,
    });
  }, []);

  const stop = useCallback(() => {
    Speech.stop();
  }, []);

  return { speak, stop, SPEED_STOPS };
}
