import { useCallback } from 'react';
import * as Speech from 'expo-speech';

export const SPEED_STOPS = [0.5, 1.0, 1.5, 2.0] as const;
export type SpeedStop = typeof SPEED_STOPS[number];

export interface SpeakOptions {
  speed?: SpeedStop;
  voice?: string;
  onDone?: () => void;
}

export function useSpeech() {
  const speak = useCallback((text: string, options?: SpeakOptions) => {
    Speech.stop();
    Speech.speak(text, {
      rate: options?.speed ?? 1.0,
      voice: options?.voice,
      onDone: options?.onDone,
      onError: options?.onDone, // treat error same as done so app doesn't get stuck
    });
  }, []);

  const stop = useCallback(() => {
    Speech.stop();
  }, []);

  return { speak, stop, SPEED_STOPS };
}
