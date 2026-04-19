import { useState, useCallback, useRef } from 'react';
import { AppState } from '../design/tokens';
import { useSpeech } from './useSpeech';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useVoiceSettings } from './useVoiceSettings';
import { useComposeFlow } from './useComposeFlow';
import { useGmail } from '../gmail/useGmail';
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
  const { readEmails, sendNewEmail, replyToLatest } = useGmail();
  const { isComposing, startCompose, advanceCompose, cancelCompose } = useComposeFlow();

  // ─── Core speak helper ────────────────────────────────────────────────────
  const iris = useCallback(
    (text: string, nextState: AppState = 'idle', onDone?: () => void) => {
      setResponse(text);
      setAppState('speaking');
      speak(text, {
        speed,
        voice: voiceId,
        onDone: () => {
          setAppState(nextState);
          processingRef.current = false;
          onDone?.();
        },
      });
    },
    [speak, speed, voiceId],
  );

  // ─── Intent handler ───────────────────────────────────────────────────────
  const handleIntent = useCallback(
    async (text: string) => {
      if (processingRef.current) return;
      processingRef.current = true;

      setTranscript(text);
      setAppState('processing');
      setResponse('');

      // If mid-compose, route input to the compose flow
      if (isComposing) {
        const result = advanceCompose(text);

        if ('cancelled' in result) {
          cancelCompose();
          iris(result.prompt);
          return;
        }

        if (result.done) {
          iris('Sending…');
          const { message } = await sendNewEmail(result.to, result.subject, result.body);
          iris(message);
          return;
        }

        iris(result.prompt, 'idle');
        return;
      }

      // Normal intent parsing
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

      switch (intent.action) {
        case 'read_emails': {
          const filter = intent.params.filter ?? 'unread';
          const { message } = await readEmails(filter);
          iris(message);
          break;
        }

        case 'compose_email': {
          const prefill = {
            to: intent.params.to,
            subject: intent.params.subject,
            body: intent.params.body,
          };
          const prompt = startCompose(prefill);
          iris(prompt, 'idle');
          break;
        }

        case 'reply_email': {
          const from = intent.params.from ?? '';
          const body = intent.params.body ?? '';

          if (!from) {
            iris('Who do you want to reply to?', 'idle');
            break;
          }
          if (!body) {
            // Start a compose flow pre-filled with sender and "Re:" subject
            const prompt = startCompose({ to: from });
            iris(prompt, 'idle');
            break;
          }

          iris('Sending your reply…');
          const { message } = await replyToLatest(from, body);
          iris(message);
          break;
        }

        case 'settings': {
          const cmd = intent.params.command;

          if (cmd === 'slower') {
            const result = await slower();
            iris(result.message, 'idle');
          } else if (cmd === 'faster') {
            const result = await faster();
            iris(result.message, 'idle');
          } else if (cmd === 'done') {
            iris('Settings closed.', 'idle');
          } else if (cmd === 'change_voice') {
            iris('Voice changing is coming soon.', 'idle');
          } else {
            iris(intent.spoken_message, 'settings');
          }
          break;
        }

        case 'greeting':
          iris(intent.spoken_message);
          break;

        default:
          iris(intent.spoken_message);
      }
    },
    [
      isComposing,
      advanceCompose,
      cancelCompose,
      startCompose,
      readEmails,
      sendNewEmail,
      replyToLatest,
      slower,
      faster,
      iris,
    ],
  );

  // ─── STT ─────────────────────────────────────────────────────────────────
  const { listening, start: startSTT, stop: stopSTT, isAvailable: isSTTAvailable } =
    useSpeechRecognition(handleIntent);

  // ─── Tap / long-press ─────────────────────────────────────────────────────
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
      if (!isSTTAvailable) return;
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
      speak('Settings. Say slower, faster, change voice, or done.', { speed, voice: voiceId });
    }
  }, [appState, speak, speed, voiceId]);

  const handleTextFallback = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      handleIntent(text.trim());
    },
    [handleIntent],
  );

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
