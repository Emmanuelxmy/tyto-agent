import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { setAudioModeAsync } from 'expo-audio';
import { StatusBar } from 'expo-status-bar';
import {
  useFonts,
  Outfit_400Regular,
  Outfit_600SemiBold,
} from '@expo-google-fonts/outfit';
import * as Haptics from 'expo-haptics';
import ParticleField from './app-code/ui/ParticleField';
import StatusLayer from './app-code/ui/StatusLayer';
import { COLORS } from './app-code/design/tokens';
import { useTytoLoop } from './app-code/voice/useIrisLoop';
import { useGoogleAuth } from './app-code/auth/useGoogleAuth';
import OnboardingFlow, { hasOnboarded, subscribeToRestartOnboarding } from './app-code/ui/OnboardingFlow';
import { initAnalytics, track } from './app-code/analytics/analytics';
import { ErrorBoundary, recordError, safeEffect } from './app-code/ui/ErrorBoundary';

// DIAGNOSTIC: capture any unhandled JS error before RCTExceptionsManager
// promotes it to a native fatal abort. Routes it through ErrorBoundary so
// the screen shows the error instead of the app dying. Remove once the
// build-15 launch crash is diagnosed.
type RNErrorUtilsShape = { setGlobalHandler?: (h: (e: Error, isFatal: boolean) => void) => void };
const RNErrorUtils = (globalThis as unknown as { ErrorUtils?: RNErrorUtilsShape }).ErrorUtils;
RNErrorUtils?.setGlobalHandler?.((error) => {
  recordError(error);
});

initAnalytics();

// Heavier haptics across all state transitions so the user can feel the app
// breathing without looking. Listening + speaking get the strongest pulses
// since those are the moments that matter most (mic open / Tyto responding).
const HAPTIC_MAP: Partial<Record<import('./app-code/design/tokens').AppState, () => void>> = {
  idle:       () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  listening:  () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy),
  processing: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  speaking:   () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  error:      () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

interface MainAppProps {
  suppressOpeningGreeting?: boolean;
}

function MainApp({ suppressOpeningGreeting }: MainAppProps) {
  const { width, height } = useWindowDimensions();
  const prevStateRef = useRef('idle');

  useEffect(() => safeEffect('MainApp.setAudioMode', () => {
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false });
  }), []);

  const {
    appState,
    transcript,
    response,
    voiceAmplitudeRef,
    handlePressIn,
    handlePressOut,
    handleTap,
  } = useTytoLoop({ suppressOpeningGreeting });

  useEffect(() => {
    if (appState !== prevStateRef.current) {
      prevStateRef.current = appState;
      HAPTIC_MAP[appState]?.();
    }
  }, [appState]);

  return (
    <View style={styles.root}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        // VoiceOver swallows onPressIn/onPressOut entirely — its double-tap
        // activation gesture only fires onPress. We route VoiceOver-style taps
        // through handleTap so blind users can actually start / interrupt /
        // resume conversations. handleTap short-circuits if a touch gesture
        // just fired (i.e. it's a sighted user, not VoiceOver double-tap).
        onPress={handleTap}
        accessible
        accessibilityRole="button"
        accessibilityLabel="Tyto"
        accessibilityHint="Double-tap to start or interrupt the conversation."
        accessibilityState={{ busy: appState === 'processing' || appState === 'listening' }}
      >
        <ParticleField state={appState} width={width} height={height} voiceAmplitudeRef={voiceAmplitudeRef} />
        <StatusLayer state={appState} transcript={transcript} response={response} />
        <StatusBar style="light" hidden />
      </Pressable>
    </View>
  );
}

function AppInner() {
  const [onboarded, setOnboarded] = useState<boolean | undefined>(undefined);
  // Set true once we transition out of onboarding so MainApp's first render
  // doesn't double up Tyto's greeting on top of the closing line.
  const [justOnboarded, setJustOnboarded] = useState(false);
  const [fontsLoaded] = useFonts({ Outfit_400Regular, Outfit_600SemiBold });
  const { status: gmailStatus } = useGoogleAuth();

  useEffect(() => safeEffect('AppInner.boot', () => {
    hasOnboarded().then(setOnboarded);
    track('app_opened');
  }), []);

  // Listen for "restart onboarding" from anywhere in the tree — flips
  // onboarded back to false so OnboardingFlow re-mounts immediately.
  useEffect(() => safeEffect('AppInner.restartListener', () => {
    return subscribeToRestartOnboarding(() => {
      setJustOnboarded(false);
      setOnboarded(false);
    });
  }), []);

  if (!fontsLoaded || onboarded === undefined || gmailStatus === 'unknown') {
    return <View style={styles.root} />;
  }

  // Identity is Google. If they finished onboarding but tokens were cleared
  // (expired/revoked grant), re-enter onboarding straight at the Google step to
  // reconnect — no need to replay the whole welcome tour. A brand-new user
  // (never onboarded) still gets the full flow from the top.
  //
  // `justOnboarded` short-circuits the gmailStatus check for the rest of THIS
  // session: a user who just finished onboarding goes straight to MainApp even
  // if gmailStatus momentarily reads non-connected. A transient blip at that
  // exact handoff used to trap the finish screen (it couldn't advance to
  // MainApp). A real token lapse on a LATER cold launch resets justOnboarded to
  // false, so the reconnect-at-Google-step path still works then.
  const needsOnboarding = !onboarded || (gmailStatus !== 'connected' && !justOnboarded);
  const reconnectOnly = !justOnboarded && onboarded === true && gmailStatus !== 'connected';

  if (needsOnboarding) {
    return (
      <OnboardingFlow
        startStep={reconnectOnly ? 'step_3_google_pre' : undefined}
        onComplete={() => {
          setJustOnboarded(true);
          setOnboarded(true);
        }}
      />
    );
  }

  return <MainApp suppressOpeningGreeting={justOnboarded} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
});
