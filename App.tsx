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
import { Session } from '@supabase/supabase-js';
import { supabase } from './app-code/lib/supabase';
import ParticleField from './app-code/ui/ParticleField';
import StatusLayer from './app-code/ui/StatusLayer';
import AuthScreen from './app-code/ui/AuthScreen';
import { COLORS } from './app-code/design/tokens';
import { useTytoLoop } from './app-code/voice/useIrisLoop';
import OnboardingFlow, { hasOnboarded } from './app-code/ui/OnboardingFlow';

const HAPTIC_MAP: Partial<Record<import('./app-code/design/tokens').AppState, () => void>> = {
  idle:       () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  listening:  () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  processing: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  speaking:   () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  error:      () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

function MainApp() {
  const { width, height } = useWindowDimensions();
  const prevStateRef = useRef('idle');

  useEffect(() => {
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false });
  }, []);

  const {
    appState,
    transcript,
    response,
    handlePressIn,
    handlePressOut,
  } = useTytoLoop();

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
        accessible
        accessibilityRole="button"
        accessibilityLabel="Tyto voice interface"
        accessibilityHint="Double tap and hold to start recording your message. Release when done. Double tap to interrupt."
        accessibilityState={{ busy: appState === 'processing' || appState === 'listening' }}
      >
        <ParticleField state={appState} width={width} height={height} />
        <StatusLayer state={appState} transcript={transcript} response={response} />
        <StatusBar style="light" hidden />
      </Pressable>
    </View>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [onboarded, setOnboarded] = useState<boolean | undefined>(undefined);
  const [fontsLoaded] = useFonts({ Outfit_400Regular, Outfit_600SemiBold });

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    hasOnboarded().then(setOnboarded);
  }, []);

  if (!fontsLoaded || session === undefined || onboarded === undefined) {
    return <View style={styles.root} />;
  }

  if (!onboarded) {
    return (
      <OnboardingFlow
        onComplete={() => setOnboarded(true)}
        renderAuth={(onDone) => <AuthScreen isFirstTime onDone={onDone} />}
      />
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  return <MainApp />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
});
