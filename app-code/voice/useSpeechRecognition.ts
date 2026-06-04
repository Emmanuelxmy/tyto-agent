import { useState, useCallback, useEffect, useRef } from 'react';
import { setAudioModeAsync } from 'expo-audio';

// expo-speech-recognition is a native module — not available in Expo Go.
// Top-level import crashes the JS bundle before the app registers.
// Lazy require inside try/catch lets Expo Go load normally.
let mod: any = null;
try {
  mod = require('expo-speech-recognition');
} catch {}

// Audio session settings. iOS defaults .playAndRecord output to the receiver
// (earpiece) when VoiceOver is also active — Mike Fish reported exactly this:
// the mic-listening audio came out his earpiece, not the speaker. We force
// `shouldRouteThroughEarpiece: false` right before STT starts and right after
// it stops so the route stays on the speaker through the whole turn,
// regardless of what expo-speech-recognition does to the session internally.
const RECORDING_MODE = {
  allowsRecording: true,
  playsInSilentMode: true,
  shouldRouteThroughEarpiece: false,
} as const;
const PLAYBACK_MODE = {
  allowsRecording: false,
  playsInSilentMode: true,
  shouldRouteThroughEarpiece: false,
} as const;

export function useSpeechRecognition(
  onResult: (transcript: string) => void,
  onError?: () => void,
) {
  const [listening, setListening] = useState(false);
  const [isAvailable, setIsAvailable] = useState(false);
  // Normalized 0-1 mic volume, updated via volumechange events from native STT.
  // volumechange fires with { value: number } in dBFS, range roughly -2 to 10 dB.
  const volumeRef = useRef(0);

  // Check availability once on mount — stays false in Expo Go.
  // expo-speech-recognition exposes a synchronous `isRecognitionAvailable()`
  // (Function, returns Bool) — NOT `isAvailableAsync`. Earlier code guessed
  // the name wrong, which is why STT was silently disabled and every voice
  // command fell through to the audio + Gemini path.
  useEffect(() => {
    try {
      const fn = mod?.ExpoSpeechRecognitionModule?.isRecognitionAvailable;
      setIsAvailable(typeof fn === 'function' ? !!fn() : false);
    } catch {
      setIsAvailable(false);
    }
  }, []);

  // Wire up events only if the native module loaded
  const noop = useCallback(() => {}, []);
  const useEvent = mod?.useSpeechRecognitionEvent ?? noop;

  useEvent('result', (event: any) => {
    const text = event.results?.[0]?.transcript ?? '';
    if (event.isFinal && text) {
      setListening(false);
      volumeRef.current = 0;
      onResult(text);
    }
  });

  useEvent('error', () => { setListening(false); volumeRef.current = 0; onError?.(); });
  useEvent('end', () => { setListening(false); volumeRef.current = 0; });

  // Native STT fires volume in dBFS roughly -2 to 10 dB.
  // Per the library docs, anything below 0 dB is inaudible — map 0..10 to 0..1
  // so silence stays at 0 and the orb rests fully when the user isn't speaking.
  useEvent('volumechange', (event: any) => {
    const db = typeof event?.value === 'number' ? event.value : 0;
    volumeRef.current = Math.max(0, Math.min(1, db / 10));
  });

  const start = useCallback(async () => {
    if (!mod || !isAvailable) return false;
    try {
      const { granted } = await mod.ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!granted) return false;
      // Force speaker output BEFORE STT initialises its session. Without this,
      // iOS with VoiceOver routes the live audio to the earpiece.
      try { await setAudioModeAsync(RECORDING_MODE); } catch {}
      volumeRef.current = 0;
      setListening(true);
      mod.ExpoSpeechRecognitionModule.start({
        lang: 'en-US',
        interimResults: false,
        // Volume metering defaults off — must enable explicitly for the orb to react to mic input
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      });
      return true;
    } catch {
      setIsAvailable(false);
      return false;
    }
  }, [isAvailable]);

  const stop = useCallback(() => {
    try { mod?.ExpoSpeechRecognitionModule?.stop(); } catch {}
    // Drop back to playback-only mode so the orange recording dot doesn't
    // linger and TTS still routes through the speaker.
    setAudioModeAsync(PLAYBACK_MODE).catch(() => {});
    volumeRef.current = 0;
    setListening(false);
  }, []);

  // Trigger the OS mic-permission prompt without starting recognition.
  // Onboarding calls this so the system dialog appears at the moment Tyto narrates it,
  // not later when the user first tries to talk.
  const requestPermissions = useCallback(async (): Promise<boolean> => {
    if (!mod) return false;
    try {
      const { granted } = await mod.ExpoSpeechRecognitionModule.requestPermissionsAsync();
      return !!granted;
    } catch {
      return false;
    }
  }, []);

  return { listening, start, stop, isAvailable, volumeRef, requestPermissions };
}
