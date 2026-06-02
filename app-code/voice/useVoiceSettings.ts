import { useState, useCallback, useEffect } from 'react';
import * as SecureStore from 'expo-secure-store';
import * as Speech from 'expo-speech';
import { SPEED_STOPS, SpeedStop } from './useSpeech';

const SPEED_KEY = 'tyto_voice_speed';
const VOICE_KEY = 'tyto_voice_id';

export function useVoiceSettings() {
  const [speed, setSpeedState] = useState<SpeedStop>(1.0);
  const [voiceId, setVoiceIdState] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [availableVoices, setAvailableVoices] = useState<Speech.Voice[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const savedSpeed = await SecureStore.getItemAsync(SPEED_KEY);
        const savedVoice = await SecureStore.getItemAsync(VOICE_KEY);
        if (savedSpeed) {
          const parsed = parseFloat(savedSpeed) as SpeedStop;
          if (SPEED_STOPS.includes(parsed)) setSpeedState(parsed);
        }
        if (savedVoice) setVoiceIdState(savedVoice);
      } catch {}
      setLoaded(true);
    })();

    // Load available voices — filter English, prefer enhanced/neural quality
    Speech.getAvailableVoicesAsync()
      .then(voices => {
        const english = voices
          .filter(v => v.language?.startsWith('en'))
          .sort((a, b) => {
            // Prefer enhanced/neural voices (they contain "enhanced" or "premium" in identifier)
            const aGood = /enhanced|premium|neural/i.test(a.identifier ?? '') ? 0 : 1;
            const bGood = /enhanced|premium|neural/i.test(b.identifier ?? '') ? 0 : 1;
            return aGood - bGood;
          });
        setAvailableVoices(english);
      })
      .catch(() => {});
  }, []);

  const slower = useCallback(async (): Promise<{ speed: SpeedStop; message: string }> => {
    const idx = SPEED_STOPS.indexOf(speed);
    if (idx <= 0) return { speed, message: "Already at the slowest speed." };
    const next = SPEED_STOPS[idx - 1];
    setSpeedState(next);
    await SecureStore.setItemAsync(SPEED_KEY, String(next));
    return { speed: next, message: `Speed set to ${next}x.` };
  }, [speed]);

  const faster = useCallback(async (): Promise<{ speed: SpeedStop; message: string }> => {
    const idx = SPEED_STOPS.indexOf(speed);
    if (idx >= SPEED_STOPS.length - 1) return { speed, message: "Already at the fastest speed." };
    const next = SPEED_STOPS[idx + 1];
    setSpeedState(next);
    await SecureStore.setItemAsync(SPEED_KEY, String(next));
    return { speed: next, message: `Speed set to ${next}x.` };
  }, [speed]);

  // Step to the next speed, wrapping from the fastest back to the slowest.
  // Used by the onboarding speed picker, where each tap auditions the next
  // option and looping lets the user get back to a slower pace without a
  // separate "slower" control.
  const cycleSpeed = useCallback(async (): Promise<{ speed: SpeedStop; message: string }> => {
    const idx = SPEED_STOPS.indexOf(speed);
    const next = SPEED_STOPS[(idx + 1) % SPEED_STOPS.length];
    setSpeedState(next);
    await SecureStore.setItemAsync(SPEED_KEY, String(next));
    return { speed: next, message: `${next}x.` };
  }, [speed]);

  const setVoice = useCallback(async (id: string) => {
    setVoiceIdState(id);
    await SecureStore.setItemAsync(VOICE_KEY, id);
  }, []);

  const cycleVoice = useCallback(async (): Promise<{ message: string }> => {
    if (availableVoices.length === 0) {
      return { message: "No voices available on this device." };
    }
    const currentIdx = availableVoices.findIndex(v => v.identifier === voiceId);
    const nextIdx = (currentIdx + 1) % availableVoices.length;
    const next = availableVoices[nextIdx];
    await setVoice(next.identifier);
    const name = next.name ?? next.identifier;
    return { message: `Voice changed to ${name}.` };
  }, [availableVoices, voiceId, setVoice]);

  return { speed, voiceId, loaded, slower, faster, cycleSpeed, setVoice, cycleVoice };
}
