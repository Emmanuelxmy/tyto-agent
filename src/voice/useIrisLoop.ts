import { useState, useCallback, useRef } from 'react';
import { AppState } from '../design/tokens';
import { useSpeech } from './useSpeech';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useVoiceSettings } from './useVoiceSettings';
import { parseIntent, Intent } from '../ai/intentParser';

export interface IrisLoopState {
  appState: AppState;
  transcript: string;
  response: string;
  isSTTAvailable: boolean;
  listening: boolean;
}

export interface IrisLoopActions {
  handleTap: () => void;
  handleLongPress: () => void;
  handleTextFallback: (text: string) => void;
}

export function useIrisLoop(): IrisLoopState & IrisLoopActions {
  const [appState, setAppState] = useState<AppState>('idle');
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState('');
  const processingRef = useRef(false);

  const { speak, stop: stopSpeech } = useSpeech();
  const { speed, voiceId, slower, faster } = useVoiceSettings();

  const handleIntent = useCallback(async (text: string) => {
    if (processingRef.current) return;
    processingRef.current = true;

    setTranscript(text);
    setAppState('processing');
    setResponse('');

    let intent: Intent;
    try {
      intent = await parseIntent(text);
    } catch {
      intent = {
        action: 'unknown',
        params: {},
        spoken_message: 'Something went wrong. Please try again.',
      };
    }

    if (intent.action === 'settings') {
      const cmd = intent.params.command;
      let message = intent.spoken_message;

      if (cmd === 'slower') {
        const result = await slower();
        message = result.message;
      } else if (cmd === 'faster') {
        const result = await faster();
        message = result.message;
      } else if (cmd === 'done') {
        setAppState('idle');
        setResponse('');
        processingRef.current = false;
        speak('Settings closed.', { speed, voice: voiceId });
        return;
      }

      setResponse(message);
      setAppState('settings');
      speak(message, {
        speed,
        voice: voiceId,
        onDone: () => {
          processingRef.current = false;
        },
      });
      return;
    }

    setResponse(intent.spoken_message);
    setAppState('speaking');
    speak(intent.spoken_message, {
      speed,
      voice: voiceId,
      onDone: () => {
        setAppState('idle');
        processingRef.current = false;
      },
    });
  }, [speak, speed, voiceId, slower, faster]);

  const { listening, start: startSTT, stop: stopSTT, isAvailable: isSTTAvailable } =
    useSpeechRecognition(handleIntent);

  const handleTap = useCallback(() => {
    if (appState === 'speaking') {
      stopSpeech();
      processingRef.current = false;
      setAppState('idle');
      return;
    }

    if (appState === 'listening') {
      stopSTT();
      return;
    }

    if (appState === 'idle' || appState === 'settings') {
      if (!isSTTAvailable) return; // text fallback used instead
      setAppState('listening');
      setTranscript('');
      setResponse('');
      startSTT();
    }
  }, [appState, stopSpeech, stopSTT, startSTT, isSTTAvailable]);

  const handleLongPress = useCallback(() => {
    if (appState === 'idle') {
      setAppState('settings');
      setResponse('');
      speak(
        'Settings. Say slower, faster, change voice, or done.',
        { speed, voice: voiceId },
      );
    }
  }, [appState, speak, speed, voiceId]);

  const handleTextFallback = useCallback((text: string) => {
    if (!text.trim()) return;
    handleIntent(text.trim());
  }, [handleIntent]);

  return {
    appState,
    transcript,
    response,
    isSTTAvailable,
    listening,
    handleTap,
    handleLongPress,
    handleTextFallback,
  };
}
