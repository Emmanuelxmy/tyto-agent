import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Pressable,
  TextInput,
  StyleSheet,
  useWindowDimensions,
  KeyboardAvoidingView,
  Platform,
  Text,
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
import { COLORS, TYPOGRAPHY } from './app-code/design/tokens';
import { useIrisLoop } from './app-code/voice/useIrisLoop';
import { useGoogleAuth } from './app-code/auth/useGoogleAuth';
import OnboardingFlow, { hasOnboarded } from './app-code/ui/OnboardingFlow';

const HAPTIC_MAP: Partial<Record<import('./app-code/design/tokens').AppState, () => void>> = {
  idle:       () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  listening:  () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  processing: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  speaking:   () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  settings:   () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
  error:      () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

function MainApp() {
  const { width, height } = useWindowDimensions();
  const [fallbackText, setFallbackText] = useState('');
  const prevStateRef = useRef('idle');

  // Ensure TTS plays through the speaker before any recording mode activates.
  useEffect(() => {
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false });
  }, []);

  const {
    appState,
    transcript,
    response,
    handlePressIn,
    handlePressOut,
    handleLongPress,
    handleTextFallback,
  } = useIrisLoop();

  const { status: gmailStatus, connect: connectGmail } = useGoogleAuth();

  // Haptics on state change
  useEffect(() => {
    if (appState !== prevStateRef.current) {
      prevStateRef.current = appState;
      HAPTIC_MAP[appState]?.();
    }
  }, [appState]);

  const submitFallback = () => {
    if (!fallbackText.trim()) return;
    handleTextFallback(fallbackText.trim());
    setFallbackText('');
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Full-screen push-to-talk target */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onLongPress={handleLongPress}
        delayLongPress={600}
        accessible
        accessibilityRole="button"
        accessibilityLabel="Iris voice interface"
        accessibilityHint="Double tap and hold to start recording your message. Release when done. Double tap to interrupt."
        accessibilityState={{ busy: appState === 'processing' || appState === 'listening' }}
      >
        <ParticleField state={appState} width={width} height={height} />
        <StatusLayer state={appState} transcript={transcript} response={response} />
        <StatusBar style="light" hidden />
      </Pressable>

      {/* Text bar — box-none lets touches outside the input fall through to the Pressable */}
      <View style={styles.fallbackBar} pointerEvents="box-none">
        <TextInput
          style={styles.fallbackInput}
          placeholder="Type a command to test…"
          placeholderTextColor={COLORS.textSecondary}
          value={fallbackText}
          onChangeText={setFallbackText}
          onSubmitEditing={submitFallback}
          returnKeyType="send"
          accessibilityLabel="Type your command here"
        />
      </View>

      {gmailStatus === 'disconnected' && (
        <Pressable
          style={styles.gmailBanner}
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); connectGmail(); }}
          accessibilityLabel="Connect your Gmail account"
        >
          <Text style={styles.gmailBannerText}>Tap to connect Gmail</Text>
        </Pressable>
      )}
    </KeyboardAvoidingView>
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
  fallbackBar: {
    position: 'absolute',
    bottom: 40,
    left: 24,
    right: 24,
  },
  fallbackInput: {
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: COLORS.textPrimary,
    fontFamily: TYPOGRAPHY.regular,
    fontSize: 16,
  },
  gmailBanner: {
    position: 'absolute',
    top: 56,
    alignSelf: 'center',
    backgroundColor: 'rgba(0, 245, 255, 0.1)',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  gmailBannerText: {
    color: COLORS.cyan,
    fontFamily: TYPOGRAPHY.regular,
    fontSize: 13,
  },
});
