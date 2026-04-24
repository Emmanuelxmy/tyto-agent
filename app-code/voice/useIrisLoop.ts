import { useState, useCallback, useRef, useEffect } from 'react';
import { AccessibilityInfo } from 'react-native';
import { AppState } from '../design/tokens';
import { useSpeech } from './useSpeech';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useAudioRecorder } from './useAudioRecorder';
import { useVoiceSettings } from './useVoiceSettings';
import { useVoiceOver } from './useVoiceOver';
import { useComposeFlow } from './useComposeFlow';
import { useGmail } from '../gmail/useGmail';
import { parseIntent, parseIntentFromAudio, localMatch, Intent } from '../ai/intentParser';

export interface IrisLoopState {
  appState: AppState;
  transcript: string;
  response: string;
}

export interface IrisLoopActions {
  handlePressIn: () => void;
  handlePressOut: () => void;
  handleLongPress: () => void;
  handleTextFallback: (text: string) => void;
}

export function useIrisLoop(): IrisLoopState & IrisLoopActions {
  const [appState, setAppState] = useState<AppState>('idle');
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState('');
  const processingRef = useRef(false);

  // Mirrors appState so press handlers always read the current value.
  // Also updated synchronously inside iris() to close the race window
  // between setAppState('speaking') and the useEffect flush.
  const appStateRef = useRef<AppState>('idle');

  // Set true the moment recording starts — before async setup resolves —
  // so handlePressOut doesn't discard the recording while isRecording is still false.
  const recordingInitiatedRef = useRef(false);

  // Conversation context for follow-up questions
  const lastUserTextRef = useRef('');
  const lastResponseRef = useRef('');

  const { speak, stop: stopSpeech } = useSpeech();
  const { speed, voiceId, slower, faster } = useVoiceSettings();
  const { isActiveRef: voiceOverRef } = useVoiceOver();
  const { readEmails, sendNewEmail, replyToLatest } = useGmail();

  const VO_ANNOUNCEMENTS: Partial<Record<AppState, string>> = {
    listening: 'Listening',
    processing: 'Processing your request',
    error: "Sorry, I didn't catch that",
  };

  useEffect(() => {
    appStateRef.current = appState;
    if (voiceOverRef.current) {
      const msg = VO_ANNOUNCEMENTS[appState];
      if (msg) AccessibilityInfo.announceForAccessibility(msg);
    }
  // voiceOverRef is a stable ref — intentionally omitted from deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appState]);
  const { isComposing, startCompose, advanceCompose, cancelCompose } = useComposeFlow();
  const { startRecording, stopRecording } = useAudioRecorder();
  const { start: startSTT, stop: stopSTT, isAvailable: isSTTAvailable } =
    useSpeechRecognition(handleSTTResult);

  // ─── Core speak helper ────────────────────────────────────────────────────
  const INTERIM_PHRASES = new Set(['Sending…', 'Sending your reply…', 'One moment…']);

  const iris = useCallback(
    (text: string, nextState: AppState = 'idle', onDone?: () => void) => {
      lastResponseRef.current = text;
      const withHint = INTERIM_PHRASES.has(text) ? text : `${text} Hold to speak.`;
      setResponse(text);
      setAppState('speaking');
      // Sync the ref immediately so handlePressIn sees 'speaking' before
      // the useEffect flush — closes the mic-gating race window.
      appStateRef.current = 'speaking';
      speak(withHint, {
        speed,
        voice: voiceId,
        onDone: () => {
          setAppState(nextState);
          appStateRef.current = nextState;
          processingRef.current = false;
          onDone?.();
        },
      });
    },
    [speak, speed, voiceId],
  );

  // ─── Opening greeting ────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      iris("Hey, I'm Iris. Hold to speak.", 'idle');
    }, 800);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Time / date helper ───────────────────────────────────────────────────
  function buildTimeResponse(mode: string): string {
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const date = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    if (mode === 'time') return `It's ${time}.`;
    if (mode === 'date') return `Today is ${date}.`;
    return `It's ${time} on ${date}.`;
  }

  // ─── Intent executor ─────────────────────────────────────────────────────
  const executeIntent = useCallback(
    async (intent: Intent) => {
      switch (intent.action) {
        case 'tell_time':
          iris(buildTimeResponse(intent.params.mode ?? 'both'));
          break;

        case 'repeat':
          if (lastResponseRef.current) {
            iris(lastResponseRef.current);
          } else {
            iris("I haven't said anything yet.");
          }
          break;

        case 'help':
          iris(
            "I can read your emails, compose and send emails, tell you the time, answer questions, and adjust my speed. Just tell me what you need.",
          );
          break;

        case 'general_knowledge':
          iris(intent.params.answer || intent.spoken_message);
          break;

        case 'read_emails': {
          const filter = intent.params.filter ?? 'unread';
          const { message } = await readEmails(filter);
          iris(message);
          break;
        }

        case 'compose_email': {
          const prompt = startCompose({
            to: intent.params.to,
            subject: intent.params.subject,
            body: intent.params.body,
          });
          iris(prompt, 'idle');
          break;
        }

        case 'reply_email': {
          const from = intent.params.from ?? '';
          const body = intent.params.body ?? '';
          if (!from) { iris('Who do you want to reply to?', 'idle'); break; }
          if (!body) { iris(startCompose({ to: from }), 'idle'); break; }
          iris('Sending your reply…');
          const { message } = await replyToLatest(from, body);
          iris(message);
          break;
        }

        case 'settings': {
          const cmd = intent.params.command;
          if (cmd === 'slower') { iris((await slower()).message, 'idle'); }
          else if (cmd === 'faster') { iris((await faster()).message, 'idle'); }
          else if (cmd === 'done') { iris('Settings closed.', 'idle'); }
          else if (cmd === 'change_voice') { iris('Voice changing is coming soon.', 'idle'); }
          else { iris(intent.spoken_message, 'settings'); }
          break;
        }

        case 'greeting':
        default:
          iris(intent.spoken_message);
      }
    },
    [readEmails, sendNewEmail, replyToLatest, startCompose, slower, faster, iris],
  );

  // ─── Compose flow helper ──────────────────────────────────────────────────
  const handleComposeStep = useCallback(
    async (text: string) => {
      const result = advanceCompose(text);
      if ('cancelled' in result) { cancelCompose(); iris(result.prompt); return; }
      if (result.done) {
        iris('Sending…');
        const { message } = await sendNewEmail(result.to, result.subject, result.body);
        iris(message);
        return;
      }
      iris(result.prompt, 'idle');
    },
    [advanceCompose, cancelCompose, sendNewEmail, iris],
  );

  // ─── Text input path ──────────────────────────────────────────────────────
  const handleTextInput = useCallback(
    async (text: string) => {
      if (processingRef.current) return;
      processingRef.current = true;
      lastUserTextRef.current = text;
      setTranscript(text);
      setAppState('processing');
      setResponse('');

      if (isComposing) { await handleComposeStep(text); return; }

      speak('One moment…', { speed, voice: voiceId });

      const intent = await parseIntent(text, {
        lastUserText: lastUserTextRef.current,
        lastResponse: lastResponseRef.current,
      });
      await executeIntent(intent);
    },
    [isComposing, handleComposeStep, executeIntent, speak, speed, voiceId],
  );

  // ─── Audio input path ─────────────────────────────────────────────────────
  const handleAudioInput = useCallback(
    async (base64: string) => {
      if (processingRef.current) return;
      processingRef.current = true;
      setAppState('processing');
      setResponse('');

      // Immediate spoken acknowledgment — user hears this before any network call.
      speak('One moment…', { speed, voice: voiceId });

      const result = await parseIntentFromAudio(base64, {
        lastUserText: lastUserTextRef.current,
        lastResponse: lastResponseRef.current,
      });

      if (result.transcript) {
        lastUserTextRef.current = result.transcript;
        setTranscript(result.transcript);
      }

      if (isComposing) { await handleComposeStep(result.transcript); return; }

      await executeIntent(result);
    },
    [isComposing, handleComposeStep, executeIntent, speak, speed, voiceId],
  );

  // ─── STT result callback ──────────────────────────────────────────────────
  function handleSTTResult(text: string) {
    handleTextInput(text);
  }

  // ─── Press handlers (push-to-talk) ────────────────────────────────────────
  const handlePressIn = useCallback(async () => {
    const state = appStateRef.current;

    if (state === 'speaking') {
      stopSpeech();
      processingRef.current = false;
      setAppState('idle');
      return;
    }

    if (state !== 'idle' && state !== 'settings') return;

    setAppState('listening');
    setTranscript('');
    setResponse('');

    if (isSTTAvailable) {
      startSTT();
    } else {
      recordingInitiatedRef.current = true;
      await startRecording();
    }
  }, [isSTTAvailable, startSTT, startRecording, stopSpeech]);

  const handlePressOut = useCallback(async () => {
    const state = appStateRef.current;
    if (state !== 'listening') return;

    if (isSTTAvailable) {
      stopSTT();
      return;
    }

    if (!recordingInitiatedRef.current) return;
    recordingInitiatedRef.current = false;

    const result = await stopRecording();

    if (!result || result.durationMs < 500) {
      setAppState('idle');
      processingRef.current = false;
      return;
    }

    await handleAudioInput(result.base64);
  }, [isSTTAvailable, stopSTT, stopRecording, handleAudioInput]);

  // ─── Long press → settings ────────────────────────────────────────────────
  const handleLongPress = useCallback(() => {
    if (appStateRef.current !== 'idle') return;
    setAppState('settings');
    setResponse('');
    speak('Settings. Say slower, faster, change voice, or done.', { speed, voice: voiceId });
  }, [speak, speed, voiceId]);

  // ─── Text fallback (for testing bar) ─────────────────────────────────────
  const handleTextFallback = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      handleTextInput(text.trim());
    },
    [handleTextInput],
  );

  return {
    appState,
    transcript,
    response,
    handlePressIn,
    handlePressOut,
    handleLongPress,
    handleTextFallback,
  };
}
