import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  Linking,
  AppState as RNAppState,
  useWindowDimensions,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import ParticleField from './ParticleField';
import StatusLayer from './StatusLayer';
import { useSpeech } from '../voice/useSpeech';
import { useVoiceSettings } from '../voice/useVoiceSettings';
import { useSpeechRecognition } from '../voice/useSpeechRecognition';
import { useVoiceOver } from '../voice/useVoiceOver';
import { useGoogleAuth } from '../auth/useGoogleAuth';
import { track } from '../analytics/analytics';
import { safeEffect } from './ErrorBoundary';
import { AppState, COLORS } from '../design/tokens';

export const ONBOARDED_KEY = 'tyto_onboarded';

export type Step =
  | 'moment_0_welcome'
  | 'step_1_what_is_tyto'
  | 'step_2_mic_pre'
  | 'step_2_mic_denied'
  | 'step_privacy'
  | 'step_3_google_pre'
  | 'step_3_google_failed'
  | 'step_4_done';

interface Props {
  onComplete: () => void;
  // Optional entry point. Defaults to the full welcome tour. App.tsx passes
  // 'step_3_google_pre' when an already-onboarded user just needs to reconnect
  // Gmail (token lapsed) — so we don't replay the whole intro every reconnect.
  startStep?: Step;
}

// Onboarding runs once. After `markOnboarded()` writes the flag to SecureStore,
// subsequent cold launches skip straight to the main app.
// To re-run onboarding for testing: say "restart the onboarding" via voice
// (clears the flag + re-mounts immediately), or delete and reinstall the app.
export async function hasOnboarded(): Promise<boolean> {
  try {
    const value = await SecureStore.getItemAsync(ONBOARDED_KEY);
    return value === 'true';
  } catch {
    return false;
  }
}

async function markOnboarded() {
  try {
    await SecureStore.setItemAsync(ONBOARDED_KEY, 'true');
  } catch {}
}

/** Clear the onboarded flag so the welcome tour plays again on next cold launch. */
export async function clearOnboarded(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(ONBOARDED_KEY);
  } catch {}
}

// ─── Restart pub/sub ─────────────────────────────────────────────────────────
// Lets a deeply-nested component (e.g. useIrisLoop) ask App.tsx to re-mount
// the onboarding flow without a force-quit. App.tsx subscribes; the listener
// flips its `onboarded` state to false, which causes a re-render into
// <OnboardingFlow>.
type RestartListener = () => void;
const restartListeners = new Set<RestartListener>();

export function subscribeToRestartOnboarding(cb: RestartListener): () => void {
  restartListeners.add(cb);
  return () => { restartListeners.delete(cb); };
}

/**
 * Clear the persisted flag AND notify any subscribed listeners so onboarding
 * re-mounts immediately. No force-quit required.
 */
export async function restartOnboarding(): Promise<void> {
  await clearOnboarded();
  restartListeners.forEach((l) => { try { l(); } catch {} });
}

const TRIPLE_TAP_WINDOW_MS = 800;

// VoiceOver users activate elements with a double-tap. Single-tap focuses but
// does NOT fire onPress, so spoken prompts that say "tap to continue" leave the
// user single-tapping in confusion — Mike Fish raised exactly this on the
// cohort-1 beta. When VoiceOver is active, swap standalone "tap" → "double tap"
// in narration (leave compounds like "triple-tap" alone).
function forVO(text: string, voiceOverActive: boolean): string {
  if (!voiceOverActive) return text;
  return text
    .replace(/(?<!(?:triple|double)-)\bTap\b/g, 'Double tap')
    .replace(/(?<!(?:triple|double)-)\btap\b/g, 'double tap');
}

// Short verb-targets — VoiceOver appends "button, double-tap to activate"
// automatically. Avoid the word "tap" since that implies single-tap to a
// sighted user but VoiceOver users actually need double-tap.
const ACCESSIBILITY_LABELS: Record<Step, string> = {
  moment_0_welcome:     'Continue',
  step_1_what_is_tyto:  'Continue',
  step_2_mic_pre:       'Allow microphone',
  step_2_mic_denied:    'Retry microphone',
  step_privacy:         'Continue to Google sign-in',
  step_3_google_pre:    'Sign in with Google',
  step_3_google_failed: 'Retry Google sign-in',
  step_4_done:          'Finish setup',
};

export default function OnboardingFlow({ onComplete, startStep }: Props) {
  const { width, height } = useWindowDimensions();
  const [step, setStep] = useState<Step>(startStep ?? 'moment_0_welcome');
  const [particleState, setParticleState] = useState<AppState>('onboarding');
  const [responseText, setResponseText] = useState('');

  const { speak } = useSpeech();
  const { speed } = useVoiceSettings();
  const { isActive: voiceOverActive } = useVoiceOver();
  const { requestPermissions: requestMicPermission } = useSpeechRecognition(() => {});
  const { status: gmailStatus, connect: connectGoogle, response: googleResponse } = useGoogleAuth();

  const spokenRef      = useRef<Set<Step>>(new Set());
  const speakingRef    = useRef(false);
  const denialCountRef = useRef(0);

  // Every narration line is spoken at the user's persisted speed (default 1.0),
  // so the whole flow — including the long privacy disclosure — plays at their
  // pace. They tune it by voice ("faster" / "slower" / "change voice") once
  // they're in the app; there's no speed step in onboarding anymore.
  const iris = useCallback((text: string, onDone?: () => void) => {
    setResponseText(text);
    setParticleState('speaking');
    speakingRef.current = true;
    speak(text, {
      speed,
      onDone: () => {
        setParticleState('onboarding');
        speakingRef.current = false;
        onDone?.();
      },
    });
  }, [speak, speed]);

  // ─── Onboarding completion (guarded) ─────────────────────────────────────
  // Single funnel so speech-onDone, a tap, and the safety watchdog below can't
  // double-fire onComplete. markOnboarded() is also called before the long
  // closing line plays (see step_4_done), so a force-quit still lands the user
  // in the app rather than back at the welcome screen.
  const completedRef = useRef(false);
  const finishOnboarding = useCallback((fromTap = false) => {
    // Auto-paths (speech onDone, watchdog) fire once via this guard. A TAP
    // always re-attempts completion even after the guard is set — otherwise a
    // first onComplete that didn't visibly transition would leave the finish
    // screen permanently un-advanceable (the "it won't let me past the end"
    // freeze). onComplete is idempotent, so re-firing is safe.
    if (completedRef.current && !fromTap) return;
    completedRef.current = true;
    markOnboarded().catch(() => {});
    onComplete();
  }, [onComplete]);

  // Safety net for the finish screen: iOS Speech.speak's onDone is flaky and
  // the closing line is long (~90 words ≈ 30s at 1.0x, ~40s at 0.75x). This is
  // a pure BACKSTOP — normal completion is onDone or a (double-)tap, both far
  // sooner. It MUST outlast the narration at any speed, or it would cut Tyto
  // off mid-sentence and yank the user into MainApp. 60s clears the slowest
  // case with margin while still guaranteeing the finish screen can't freeze
  // permanently (the symptom Mike Fish reported after Gmail sign-in).
  useEffect(() => {
    if (step !== 'step_4_done') return;
    // Backstop only — the closing line is now short (~20s). Outlast it, then
    // complete regardless so the finish screen can never hang permanently.
    const t = setTimeout(() => finishOnboarding(), 40000);
    return () => clearTimeout(t);
  }, [step, finishOnboarding]);

  // ─── Step narration ─────────────────────────────────────────────────────
  useEffect(() => safeEffect(`OnboardingFlow.stepNarration.${step}`, () => {
    if (spokenRef.current.has(step)) return;
    spokenRef.current.add(step);

    // Helper: localize narration for VoiceOver users right before speaking.
    const say = (text: string, onDone?: () => void) =>
      iris(forVO(text, voiceOverActive), onDone);

    switch (step) {
      case 'moment_0_welcome':
        track('onboarding_started');
        say("Welcome to Tyto — your voice-first email assistant. Tap anywhere on the screen to get started.");
        break;
      case 'step_1_what_is_tyto':
        say("Tyto reads your emails and lets you send them by voice. There's no menu to navigate — tap the screen to start a conversation, then just talk. I'll listen, respond, and keep the mic open between turns so you can keep going. Say 'goodbye' when you're done. Tap to continue.");
        break;
      case 'step_2_mic_pre':
        say("I need access to your microphone so you can talk to me. iOS will ask you in a moment — please tap Allow.");
        break;
      case 'step_2_mic_denied':
        say(
          denialCountRef.current > 1
            ? "Still no microphone access. Triple-tap to open Settings, then come back when it's enabled."
            : "Without microphone access, I can't hear you. Tap the screen to try again, or triple-tap to open Settings.",
        );
        break;
      case 'step_privacy':
        say(
          "Before we connect your Gmail, here's what Tyto can and can't see. " +
          "I can read your unread emails so I can read them aloud to you, and I can send emails on your behalf when you explicitly ask. " +
          "I cannot read your older read mail, I cannot delete anything, and I do not share your data with anyone else. " +
          "Your sign-in stays on your phone, encrypted. " +
          "The AI that drafts and summarizes only ever sees the email you're currently working on. " +
          "Tap when you're ready to continue."
        );
        break;
      case 'step_3_google_pre':
        if (gmailStatus === 'connected') {
          // Tokens already in SecureStore — skip without narrating sign-in.
          setStep('step_4_done');
          return;
        }
        say("Last step — sign in with Google. This creates your account and connects your Gmail in one go. Tap the screen when you're ready, and tap Allow when Google asks.");
        break;
      case 'step_3_google_failed':
        say("Sign-in didn't complete. Tap the screen to try again.");
        break;
      case 'step_4_done':
        track('onboarding_completed');
        // markOnboarded persists BEFORE the long closing line. Flaky iOS speech
        // onDone + the finish watchdog above are the backstops against a freeze.
        markOnboarded().catch(() => {});
        say(
          "You're all set. Whenever you're ready, tap the screen and I'll start listening — then just talk. Try 'read my emails', or 'send Alex a message'. Say 'help' anytime, or 'goodbye' when you're done.",
          () => finishOnboarding(),
        );
        break;
    }
  }), [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Google auth observers ──────────────────────────────────────────────
  useEffect(() => safeEffect('OnboardingFlow.googleStatusWatcher', () => {
    if (step === 'step_3_google_pre' && gmailStatus === 'connected') {
      track('google_signin_success');
      setStep('step_4_done');
    }
  }), [step, gmailStatus]);

  useEffect(() => safeEffect('OnboardingFlow.googleResponseWatcher', () => {
    if (step !== 'step_3_google_pre' || !googleResponse) return;
    if (googleResponse.type === 'success') return; // success handled by status watcher above
    if (gmailStatus !== 'connected') {
      track('google_signin_failed', { responseType: googleResponse.type });
      setStep('step_3_google_failed');
    }
  }), [step, googleResponse, gmailStatus]);

  // ─── Re-check mic permission when returning from Settings ───────────────
  useEffect(() => safeEffect('OnboardingFlow.micPermissionRecheck', () => {
    if (step !== 'step_2_mic_denied') return;
    const sub = RNAppState.addEventListener('change', async (status) => {
      if (status !== 'active') return;
      const granted = await requestMicPermission();
      if (granted) {
        denialCountRef.current = 0;
        setStep('step_privacy');
      }
    });
    return () => sub.remove();
  }), [step, requestMicPermission]);

  // ─── Triple-tap detection (mic_denied) ──────────────────────────────────
  const tapCountRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleTap = useCallback(async () => {
    // Info-only steps are tap-through: their tap action just advances, so an
    // impatient or returning user can skip the narration instead of being
    // forced to sit through it (the #1 annoyance with re-running the tour).
    // Action steps (mic, Google) still wait for narration to finish so the
    // permission prompt never appears before the user knows what's coming.
    // Step 4 stays tappable so a stuck speech onDone can't strand anyone.
    const tapThroughSteps: Step[] = ['moment_0_welcome', 'step_1_what_is_tyto', 'step_privacy', 'step_4_done'];
    if (speakingRef.current && !tapThroughSteps.includes(step)) return;

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    switch (step) {
      case 'moment_0_welcome':
        setStep('step_1_what_is_tyto');
        return;
      case 'step_1_what_is_tyto':
        setStep('step_2_mic_pre');
        return;
      case 'step_2_mic_pre': {
        const granted = await requestMicPermission();
        track(granted ? 'mic_granted' : 'mic_denied', { attempt: 1 });
        if (granted) {
          setStep('step_privacy');
        } else {
          denialCountRef.current += 1;
          setStep('step_2_mic_denied');
        }
        return;
      }
      case 'step_2_mic_denied': {
        tapCountRef.current += 1;
        if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
        if (tapCountRef.current >= 3) {
          tapCountRef.current = 0;
          Linking.openSettings();
          return;
        }
        tapTimerRef.current = setTimeout(async () => {
          const count = tapCountRef.current;
          tapCountRef.current = 0;
          if (count >= 3) return;
          const granted = await requestMicPermission();
          if (granted) {
            denialCountRef.current = 0;
            setStep('step_privacy');
          } else {
            denialCountRef.current += 1;
            iris(
              forVO(
                denialCountRef.current > 1
                  ? "Still no microphone access. Triple-tap to open Settings, then come back when it's enabled."
                  : "Without microphone access, I can't hear you. Tap the screen to try again, or triple-tap to open Settings.",
                voiceOverActive,
              ),
            );
          }
        }, TRIPLE_TAP_WINDOW_MS);
        return;
      }
      case 'step_privacy':
        setStep('step_3_google_pre');
        return;
      case 'step_3_google_pre':
        connectGoogle();
        return;
      case 'step_3_google_failed':
        spokenRef.current.delete('step_3_google_pre');
        setStep('step_3_google_pre');
        setTimeout(() => connectGoogle(), 50);
        return;
      case 'step_4_done':
        // A tap ALWAYS completes — even if onDone/watchdog already fired the
        // guarded path without visibly transitioning. This is the escape hatch
        // from the "end screen won't advance" freeze.
        finishOnboarding(true);
        return;
      default:
        return;
    }
  }, [step, requestMicPermission, connectGoogle, iris, finishOnboarding]);

  return (
    <View style={styles.root}>
      <Pressable
        style={styles.root}
        onPress={handleTap}
        accessible
        accessibilityLabel={ACCESSIBILITY_LABELS[step]}
        accessibilityRole="button"
        accessibilityHint="Double-tap to continue."
        // CRITICAL: must NOT hide this from VoiceOver. The whole screen IS the
        // tap target — if VoiceOver can't focus it, blind users can't double-tap
        // to advance and end up stuck (the exact failure mode Mike + Holger
        // reported on AppleVis). Keep the Pressable focusable for assistive
        // tech at all times.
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
