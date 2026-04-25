import { useState, useCallback, useEffect } from 'react';

// expo-speech-recognition is a native module — not available in Expo Go.
// Top-level import crashes the JS bundle before the app registers.
// Lazy require inside try/catch lets Expo Go load normally.
let mod: any = null;
try {
  mod = require('expo-speech-recognition');
} catch {}

export function useSpeechRecognition(
  onResult: (transcript: string) => void,
  onError?: () => void,
) {
  const [listening, setListening] = useState(false);
  const [isAvailable, setIsAvailable] = useState(false);

  // Check availability once on mount — stays false in Expo Go
  useEffect(() => {
    if (!mod) return;
    mod.ExpoSpeechRecognitionModule.isAvailableAsync()
      .then((ok: boolean) => setIsAvailable(ok))
      .catch(() => setIsAvailable(false));
  }, []);

  // Wire up events only if the native module loaded
  const noop = useCallback(() => {}, []);
  const useEvent = mod?.useSpeechRecognitionEvent ?? noop;

  useEvent('result', (event: any) => {
    const text = event.results?.[0]?.transcript ?? '';
    if (event.isFinal && text) {
      setListening(false);
      onResult(text);
    }
  });

  useEvent('error', () => { setListening(false); onError?.(); });
  useEvent('end', () => setListening(false));

  const start = useCallback(async () => {
    if (!mod || !isAvailable) return false;
    try {
      const { granted } = await mod.ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!granted) return false;
      setListening(true);
      mod.ExpoSpeechRecognitionModule.start({ lang: 'en-US', interimResults: false });
      return true;
    } catch {
      setIsAvailable(false);
      return false;
    }
  }, [isAvailable]);

  const stop = useCallback(() => {
    try { mod?.ExpoSpeechRecognitionModule?.stop(); } catch {}
    setListening(false);
  }, []);

  return { listening, start, stop, isAvailable };
}
