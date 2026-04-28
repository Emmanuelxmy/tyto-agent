import { useState, useCallback, useRef, useEffect } from 'react';
import { AccessibilityInfo } from 'react-native';
import * as Haptics from 'expo-haptics';
import { AppState } from '../design/tokens';
import { useSpeech } from './useSpeech';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useAudioRecorder } from './useAudioRecorder';
import { useVoiceSettings } from './useVoiceSettings';
import { useVoiceOver } from './useVoiceOver';
import { useComposeFlow } from './useComposeFlow';
import { useGmail } from '../gmail/useGmail';
import { useGoogleAuth } from '../auth/useGoogleAuth';
import { EmailSummary } from '../gmail/gmailClient';
import { parseIntent, parseIntentFromAudio, localMatch, Intent } from '../ai/intentParser';

export interface TytoLoopState {
  appState: AppState;
  transcript: string;
  response: string;
}

export interface TytoLoopActions {
  handlePressIn: () => void;
  handlePressOut: () => void;
}

export function useTytoLoop(): TytoLoopState & TytoLoopActions {
  const [appState, setAppState] = useState<AppState>('idle');
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState('');
  const processingRef = useRef(false);

  // Mirrors appState so press handlers always read the current value.
  // Also updated synchronously inside tyto() to close the race window
  // between setAppState('speaking') and the useEffect flush.
  const appStateRef = useRef<AppState>('idle');

  // Set true the moment recording starts — before async setup resolves —
  // so handlePressOut doesn't discard the recording while isRecording is still false.
  const recordingInitiatedRef = useRef(false);

  // Triple-tap send confirmation
  const pressStartRef = useRef(0);
  const confirmTapCountRef = useRef(0);
  const confirmTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Conversation context for follow-up questions
  const lastUserTextRef = useRef('');
  const lastResponseRef = useRef('');

  const lastEmailsRef = useRef<EmailSummary[]>([]);
  const currentEmailIdxRef = useRef(0);

  const { speak, stop: stopSpeech } = useSpeech();
  const { speed, voiceId } = useVoiceSettings();
  const { isActiveRef: voiceOverRef } = useVoiceOver();
  const { readEmails, readEmailThread, sendNewEmail, replyToLatest } = useGmail();
  const { connect: connectGmail, status: gmailStatus } = useGoogleAuth();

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
  const { composeState, isComposing, startCompose, advanceCompose, cancelCompose } = useComposeFlow();
  // Ref so press handlers always read the current compose step without stale closures
  const composeStepRef = useRef(composeState.step);
  composeStepRef.current = composeState.step;
  const { startRecording, stopRecording } = useAudioRecorder();
  const { start: startSTT, stop: stopSTT, isAvailable: isSTTAvailable } =
    useSpeechRecognition(handleSTTResult, handleSTTError);

  // ─── Core speak helper ────────────────────────────────────────────────────
  const INTERIM_PHRASES = new Set(['Sending…', 'Sending your reply…', 'One moment…']);

  const tyto = useCallback(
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
      tyto("Hey, I'm Tyto. Hold to speak.", 'idle');
    }, 800);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Read a single email by index ────────────────────────────────────────
  const readEmailAtIndex = useCallback(async (idx: number) => {
    const emails = lastEmailsRef.current;
    if (!emails.length) {
      tyto("Say 'read my emails' first so I know what to open.");
      return;
    }
    if (idx < 0) {
      tyto('Already at the first email.');
      return;
    }
    if (idx >= emails.length) {
      tyto(`That's the last email. You have ${emails.length} in total.`);
      return;
    }
    currentEmailIdxRef.current = idx;
    const { message } = await readEmailThread(emails[idx].threadId);
    tyto(`Email ${idx + 1} of ${emails.length}. ${message}`);
  }, [readEmailThread, tyto]);

  // ─── Intent executor ─────────────────────────────────────────────────────
  const executeIntent = useCallback(
    async (intent: Intent) => {
      switch (intent.action) {
        case 'repeat':
          if (lastResponseRef.current) {
            tyto(lastResponseRef.current);
          } else {
            tyto("I haven't said anything yet.");
          }
          break;

        case 'help':
          tyto(
            "I can read your emails, compose and send emails. Just tell me what you need.",
          );
          break;

        case 'read_emails': {
          const filter = intent.params.filter ?? 'unread';
          const { message, emails } = await readEmails(filter);
          lastEmailsRef.current = emails;
          currentEmailIdxRef.current = 0;
          tyto(message);
          break;
        }

        case 'compose_email': {
          const prompt = startCompose({
            to: intent.params.to,
            subject: intent.params.subject,
            body: intent.params.body,
          });
          tyto(prompt, 'idle');
          break;
        }

        case 'reply_email': {
          const from = intent.params.from ?? '';
          const body = intent.params.body ?? '';
          if (!from) { tyto('Who do you want to reply to?', 'idle'); break; }
          if (!body) { tyto(startCompose({ to: from }), 'idle'); break; }
          tyto('Sending your reply…');
          const { message } = await replyToLatest(from, body);
          tyto(message);
          break;
        }

        case 'connect_gmail': {
          if (gmailStatus === 'connected') {
            tyto('Gmail is already connected.');
          } else {
            tyto('Opening Gmail connection. Come back when you are done.', 'idle', () => connectGmail());
          }
          break;
        }

        case 'read_email': {
          await readEmailAtIndex(parseInt(intent.params.index ?? '0', 10));
          break;
        }

        case 'next_email': {
          await readEmailAtIndex(currentEmailIdxRef.current + 1);
          break;
        }

        case 'previous_email': {
          await readEmailAtIndex(currentEmailIdxRef.current - 1);
          break;
        }

        case 'greeting':
        default:
          tyto(intent.spoken_message);
      }
    },
    [readEmails, replyToLatest, startCompose, connectGmail, gmailStatus, readEmailAtIndex, tyto],
  );

  // ─── Compose flow helper ──────────────────────────────────────────────────
  const handleComposeStep = useCallback(
    async (text: string) => {
      const result = advanceCompose(text);
      if ('cancelled' in result) { cancelCompose(); tyto(result.prompt); return; }
      if (result.done) {
        tyto('Sending…');
        const { message } = await sendNewEmail(result.to, result.subject, result.body);
        tyto(message);
        return;
      }
      tyto(result.prompt, 'idle');
    },
    [advanceCompose, cancelCompose, sendNewEmail, tyto],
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

  // ─── STT callbacks ───────────────────────────────────────────────────────
  function handleSTTResult(text: string) {
    handleTextInput(text);
  }

  function handleSTTError() {
    processingRef.current = false;
    setAppState('error');
    tyto("Sorry, I didn't catch that.", 'idle');
  }

  // ─── Triple-tap send confirmation ─────────────────────────────────────────
  function handleConfirmTap() {
    // Synchronously reset so the next tap can register immediately
    setAppState('idle');
    appStateRef.current = 'idle';
    processingRef.current = false;
    recordingInitiatedRef.current = false;

    if (confirmTapTimerRef.current) clearTimeout(confirmTapTimerRef.current);
    confirmTapCountRef.current += 1;
    const count = confirmTapCountRef.current;

    if (count >= 3) {
      confirmTapCountRef.current = 0;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      handleComposeStep('send');
      return;
    }

    // Escalating haptic — 1st tap medium, 2nd tap heavy
    Haptics.impactAsync(count === 1 ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Heavy);

    // Reset count if no third tap arrives within 3 seconds
    confirmTapTimerRef.current = setTimeout(() => {
      if (confirmTapCountRef.current > 0 && confirmTapCountRef.current < 3) {
        confirmTapCountRef.current = 0;
        tyto('Send not confirmed. Triple-tap to send.', 'idle');
      }
    }, 3000);
  }

  // ─── Press handlers (push-to-talk) ────────────────────────────────────────
  const handlePressIn = useCallback(async () => {
    pressStartRef.current = Date.now();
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

    const pressDuration = Date.now() - pressStartRef.current;
    const isTap = pressDuration < 400;

    if (isSTTAvailable) {
      stopSTT();
      if (isTap && composeStepRef.current === 'confirm') {
        handleConfirmTap();
      }
      return;
    }

    if (!recordingInitiatedRef.current) return;
    recordingInitiatedRef.current = false;

    const result = await stopRecording();

    if (isTap && composeStepRef.current === 'confirm') {
      handleConfirmTap();
      return;
    }

    if (!result || result.durationMs < 500) {
      setAppState('idle');
      processingRef.current = false;
      return;
    }

    await handleAudioInput(result.base64);
  }, [isSTTAvailable, stopSTT, stopRecording, handleAudioInput]);

  return {
    appState,
    transcript,
    response,
    handlePressIn,
    handlePressOut,
  };
}
