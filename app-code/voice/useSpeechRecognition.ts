import { useState, useCallback, useEffect, useRef } from 'react';
import { setAudioModeAsync } from 'expo-audio';

// expo-speech-recognition is a native module — not available in Expo Go.
// Top-level import crashes the JS bundle before the app registers.
// Lazy require inside try/catch lets Expo Go load normally.
let mod: any = null;
try {
  mod = require('expo-speech-recognition');
} catch {}

// The Playback category (allowsRecording:false) ALWAYS routes to the
// loudspeaker and — unlike playAndRecord — is immune to the proximity sensor,
// which is what was flipping Tyto's output to the earpiece when a blind user
// held the phone near their face. We snap the session back to this the instant
// listening ends, so the following TTS can never come out the earpiece.
const SPEAKER_PLAYBACK_MODE = {
  allowsRecording: false,
  playsInSilentMode: true,
  shouldRouteThroughEarpiece: false,
  interruptionMode: 'duckOthers',
} as const;

// Audio-session category we hand to expo-speech-recognition's own start().
//
// THE EARPIECE BUG (Mike Fish, cohort 1): with VoiceOver on, Tyto's audio
// came out the earpiece, not the loudspeaker — inaudible at arm's length.
// An earlier fix tried to force this with expo-audio's setAudioModeAsync(),
// but that fights expo-speech-recognition for the same AVAudioSession and the
// library's own session setup wins. The library's README is explicit: pass
// the category THROUGH its start() via `iosCategory`. `defaultToSpeaker` is
// the option that keeps playAndRecord output on the loudspeaker instead of
// the receiver. We set it explicitly (it matches the library default) so a
// prior playback session can never leave us routed to the earpiece.
const STT_IOS_CATEGORY = {
  category: 'playAndRecord',
  categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
  mode: 'measurement',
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

  // Listening just ended → force the session back to Playback/speaker so the
  // following TTS can't route to the earpiece. We deliberately do NOT call
  // setAudioSessionActiveIOS(false) here: that deactivation raced useSpeech's
  // own setup and produced the random earpiece routing testers hit. Just
  // re-asserting the Playback category is deterministic and race-free.
  const restoreSpeakerPlayback = useCallback(() => {
    setAudioModeAsync(SPEAKER_PLAYBACK_MODE).catch(() => {});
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

  useEvent('error', () => {
    setListening(false);
    volumeRef.current = 0;
    restoreSpeakerPlayback();
    onError?.();
  });
  useEvent('end', () => {
    setListening(false);
    volumeRef.current = 0;
    // Recognition fully ended → snap back to Playback/speaker so a lingering
    // playAndRecord session can't route Tyto's following TTS to the earpiece.
    restoreSpeakerPlayback();
  });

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
      volumeRef.current = 0;
      setListening(true);
      mod.ExpoSpeechRecognitionModule.start({
        lang: 'en-US',
        interimResults: false,
        // Volume metering defaults off — must enable explicitly for the orb to react to mic input
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
        // Keep listening + subsequent playback on the loudspeaker (see note
        // on STT_IOS_CATEGORY). This is the real earpiece fix.
        iosCategory: STT_IOS_CATEGORY,
      });
      return true;
    } catch {
      setIsAvailable(false);
      return false;
    }
  }, [isAvailable]);

  const stop = useCallback(() => {
    // Session release happens on the 'end'/'error' events (after the final
    // result is delivered) so we don't tear the session down mid-result.
    try { mod?.ExpoSpeechRecognitionModule?.stop(); } catch {}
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
