import { useState, useCallback } from 'react';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';

export function useSpeechRecognition(onResult: (transcript: string) => void) {
  const [listening, setListening] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);

  useSpeechRecognitionEvent('result', (event) => {
    const text = event.results?.[0]?.transcript ?? '';
    if (event.isFinal && text) {
      setListening(false);
      onResult(text);
    }
  });

  useSpeechRecognitionEvent('error', () => {
    setListening(false);
  });

  useSpeechRecognitionEvent('end', () => {
    setListening(false);
  });

  const start = useCallback(async () => {
    try {
      const isAvailable = await ExpoSpeechRecognitionModule.isAvailableAsync();
      setAvailable(isAvailable);
      if (!isAvailable) return false;

      const { granted } = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!granted) return false;

      setListening(true);
      ExpoSpeechRecognitionModule.start({ lang: 'en-US', interimResults: false });
      return true;
    } catch {
      setAvailable(false);
      return false;
    }
  }, []);

  const stop = useCallback(() => {
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch {}
    setListening(false);
  }, []);

  // available === false means we're in Expo Go — show text input fallback
  const isAvailable = available !== false;

  return { listening, start, stop, isAvailable };
}
