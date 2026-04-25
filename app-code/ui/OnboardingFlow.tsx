import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import ParticleField from './ParticleField';
import StatusLayer from './StatusLayer';
import { useSpeech } from '../voice/useSpeech';
import { useSpeechRecognition } from '../voice/useSpeechRecognition';
import { useGoogleAuth } from '../auth/useGoogleAuth';
import { AppState, COLORS } from '../design/tokens';

export const ONBOARDED_KEY = 'iris_onboarded';

type Step =
  | 'mic_pre'
  | 'hook'
  | 'personalization'
  | 'demo_intro'
  | 'demo_recipient'
  | 'demo_subject'
  | 'demo_body'
  | 'demo_readback'
  | 'demo_confirmed'
  | 'demo_complete'
  | 'auth'
  | 'gmail'
  | 'done';

// Personalization responses keyed to what user says
const PERSONALIZATION_RESPONSES: Record<string, string> = {
  work:       "Got it. I'll make sure nothing work-related slips past you.",
  personal:   "Got it. I'll keep your personal life organised and noise-free.",
  everything: "Got it. I'll make sure nothing important slips past you.",
};

interface Props {
  onComplete: () => void;
  renderAuth: (onDone: () => void) => React.ReactNode;
}

export async function hasOnboarded(): Promise<boolean> {
  if (__DEV__) return false; // remove this line to stop re-running onboarding
  try {
    return (await SecureStore.getItemAsync(ONBOARDED_KEY)) === 'true';
  } catch {
    return false;
  }
}

async function markOnboarded() {
  try {
    await SecureStore.setItemAsync(ONBOARDED_KEY, 'true');
  } catch {}
}

export default function OnboardingFlow({ onComplete, renderAuth }: Props) {
  const { width, height } = useWindowDimensions();
  const [step,          setStep]          = useState<Step>('mic_pre');
  const [particleState, setParticleState] = useState<AppState>('onboarding');
  const [responseText,  setResponseText]  = useState('');

  // Compose demo fields
  const demoRef = useRef({ to: '', subject: '', body: '' });

  // Prevent re-running narration for the same step
  const spokenRef = useRef<Set<Step>>(new Set());

  const { speak, stop: stopSpeech } = useSpeech();
  const { connect: connectGmail, status: gmailStatus } = useGoogleAuth();

  // ─── Iris speak helper ────────────────────────────────────────────────────
  const iris = useCallback(
    (text: string, onDone?: () => void) => {
      setResponseText(text);
      setParticleState('speaking');
      speak(text, {
        onDone: () => {
          setParticleState('onboarding');
          onDone?.();
        },
      });
    },
    [speak],
  );

  // ─── STT handlers ─────────────────────────────────────────────────────────
  const handlePersonalization = useCallback((transcript: string) => {
    const lower = transcript.toLowerCase();
    const key = lower.includes('work') ? 'work'
      : lower.includes('personal') ? 'personal'
      : 'everything';
    iris(PERSONALIZATION_RESPONSES[key], () => setStep('demo_intro'));
  }, [iris]);

  const handleRecipient = useCallback((transcript: string) => {
    demoRef.current.to = transcript;
    iris(`Got it. ${transcript}.`, () => setStep('demo_subject'));
  }, [iris]);

  const handleSubject = useCallback((transcript: string) => {
    demoRef.current.subject = transcript;
    iris('Perfect.', () => setStep('demo_body'));
  }, [iris]);

  const handleBody = useCallback((transcript: string) => {
    demoRef.current.body = transcript;
    const { to, subject, body } = demoRef.current;
    iris(`To ${to}. Subject: ${subject}. "${body}"`, () => setStep('demo_readback'));
  }, [iris]);

  // Active STT handler — swapped per step
  const sttHandlerRef = useRef<(t: string) => void>(handlePersonalization);

  const onSTTResult = useCallback((transcript: string) => {
    sttHandlerRef.current(transcript);
  }, []);

  const { start: startSTT, stop: stopSTT, isAvailable: sttAvailable } =
    useSpeechRecognition(onSTTResult);

  // Update which handler is active
  useEffect(() => {
    if (step === 'personalization')  sttHandlerRef.current = handlePersonalization;
    if (step === 'demo_recipient')   sttHandlerRef.current = handleRecipient;
    if (step === 'demo_subject')     sttHandlerRef.current = handleSubject;
    if (step === 'demo_body')        sttHandlerRef.current = handleBody;
  }, [step, handlePersonalization, handleRecipient, handleSubject, handleBody]);

  // ─── Step narration ───────────────────────────────────────────────────────
  useEffect(() => {
    if (spokenRef.current.has(step)) return;
    spokenRef.current.add(step);

    switch (step) {
      case 'mic_pre':
        iris(
          "To hear you, I need one permission. I only listen when you tap — not in the background, not ever. Tap to allow.",
          () => {
            startSTT().then((granted) => {
              stopSTT();
              if (granted) {
                setStep('hook');
              } else {
                iris(
                  "No problem. You can enable it in Settings anytime. For now, you can type commands.",
                  () => setStep('auth'),
                );
              }
            });
          },
        );
        break;

      case 'hook':
        iris(
          "Most email apps were built to be looked at. I was built to be heard. I'm Iris.",
          () => setStep('personalization'),
        );
        break;

      case 'personalization':
        iris("What should I always keep you on top of? Say: work, personal, or everything.");
        // STT starts on tap — see tap handler
        break;

      case 'demo_intro':
        iris(
          "Let me show you how this works. We'll draft an email together — no inbox needed yet. Tap when you're ready.",
        );
        break;

      case 'demo_recipient':
        iris("Who should we send to? Just say a name.");
        break;

      case 'demo_subject':
        iris("What's the subject?");
        break;

      case 'demo_body':
        iris("What do you want to say? Just talk normally.");
        break;

      case 'demo_readback':
        // Already spoken by handleBody — just set subtext
        setResponseText(`To ${demoRef.current.to}. Subject: ${demoRef.current.subject}. "${demoRef.current.body}"`);
        break;

      case 'demo_confirmed':
        iris(
          "Perfect. Triple tap always confirms. Nothing goes through without it.",
          () => setStep('demo_complete'),
        );
        break;

      case 'demo_complete':
        iris(
          "That's all it takes. Every email. Every reply. Just like that. Ready for your real inbox? Let's make an account first.",
          () => setStep('auth'),
        );
        break;

      case 'gmail':
        iris("Now let's connect your Gmail. Your emails, your voice, nothing in between. Tap to connect.");
        break;
    }
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Gmail connected ──────────────────────────────────────────────────────
  useEffect(() => {
    if (step !== 'gmail' || gmailStatus !== 'connected') return;
    iris("Gmail connected. You're all set.", async () => {
      await markOnboarded();
      onComplete();
    });
  }, [gmailStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Tap handler ─────────────────────────────────────────────────────────
  const tapCountRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleTap = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    // Triple-tap confirm on readback
    if (step === 'demo_readback') {
      tapCountRef.current += 1;
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      tapTimerRef.current = setTimeout(() => { tapCountRef.current = 0; }, 600);
      if (tapCountRef.current >= 3) {
        tapCountRef.current = 0;
        setStep('demo_confirmed');
      }
      return;
    }

    // Listening steps — start STT on tap
    if (
      step === 'personalization' ||
      step === 'demo_recipient'  ||
      step === 'demo_subject'    ||
      step === 'demo_body'
    ) {
      if (!sttAvailable) return;
      stopSpeech();
      setParticleState('listening');
      startSTT();
      return;
    }

    if (step === 'demo_intro') {
      stopSpeech();
      setStep('demo_recipient');
      return;
    }

    if (step === 'hook') {
      stopSpeech();
      return; // hook auto-advances via onDone
    }

    if (step === 'gmail') {
      connectGmail();
      return;
    }
  }, [step, sttAvailable, stopSpeech, startSTT, stopSTT, connectGmail]);

  // ─── Auth complete ────────────────────────────────────────────────────────
  const handleAuthDone = useCallback(() => {
    setStep('gmail');
  }, []);

  // Show auth screen inline
  if (step === 'auth') {
    return <>{renderAuth(handleAuthDone)}</>;
  }

  return (
    <View style={styles.root}>
      <Pressable
        style={styles.root}
        onPress={handleTap}
        accessibilityLabel="Tap to continue Iris setup"
        accessibilityHint="Double tap to continue"
        accessibilityRole="button"
      >
        <ParticleField state={particleState} width={width} height={height} />
        <StatusLayer state={particleState} transcript="" response={responseText} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
});
