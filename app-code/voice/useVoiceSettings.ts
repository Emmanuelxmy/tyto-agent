import { useState, useCallback, useEffect } from 'react';
import * as SecureStore from 'expo-secure-store';
import { SPEED_STOPS, SpeedStop } from './useSpeech';

const SPEED_KEY = 'iris_voice_speed';
const VOICE_KEY = 'iris_voice_id';

export function useVoiceSettings() {
  const [speed, setSpeedState] = useState<SpeedStop>(1.0);
  const [voiceId, setVoiceIdState] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);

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

  const setVoice = useCallback(async (id: string) => {
    setVoiceIdState(id);
    await SecureStore.setItemAsync(VOICE_KEY, id);
  }, []);

  return { speed, voiceId, loaded, slower, faster, setVoice };
}
