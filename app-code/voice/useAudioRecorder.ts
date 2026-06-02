import { useRef, useCallback } from 'react';
import { useAudioRecorder as useExpoRecorder, AudioModule, RecordingPresets, setAudioModeAsync } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';

export interface RecordingResult {
  base64: string;
  durationMs: number;
}

export function useAudioRecorder() {
  const recorder = useExpoRecorder(RecordingPresets.HIGH_QUALITY);
  const startTimeRef = useRef<number>(0);

  const startRecording = useCallback(async (): Promise<boolean> => {
    try {
      const { granted } = await AudioModule.requestRecordingPermissionsAsync();
      if (!granted) return false;

      await recorder.prepareToRecordAsync();
      startTimeRef.current = Date.now();
      recorder.record();
      return true;
    } catch {
      return false;
    }
  }, [recorder]);

  const stopRecording = useCallback(async (): Promise<RecordingResult | null> => {
    try {
      const durationMs = Date.now() - startTimeRef.current;
      await recorder.stop();

      // Match useSpeech's PLAYBACK_MODE — duck others so any subsequent Tyto
      // speech plays at full media volume and lowers VoiceOver. Without
      // interruptionMode here, returning from a recording would leave the
      // session in the default category and Tyto would speak quietly again.
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false, interruptionMode: 'duckOthers' });

      const uri = recorder.uri;
      if (!uri) return null;

      const base64 = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      return { base64, durationMs };
    } catch {
      // Match useSpeech's PLAYBACK_MODE — duck others so any subsequent Tyto
      // speech plays at full media volume and lowers VoiceOver. Without
      // interruptionMode here, returning from a recording would leave the
      // session in the default category and Tyto would speak quietly again.
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false, interruptionMode: 'duckOthers' });
      return null;
    }
  }, [recorder]);

  return { startRecording, stopRecording };
}
