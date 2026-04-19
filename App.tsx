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
import { StatusBar } from 'expo-status-bar';
import {
  useFonts,
  Outfit_400Regular,
  Outfit_600SemiBold,
} from '@expo-google-fonts/outfit';
import * as Haptics from 'expo-haptics';
import { Session } from '@supabase/supabase-js';
import { supabase } from './src/lib/supabase';
import ParticleField from './src/ui/ParticleField';
import StatusLayer from './src/ui/StatusLayer';
import AuthScreen from './src/ui/AuthScreen';
import { COLORS, TYPOGRAPHY } from './src/design/tokens';
import { useIrisLoop } from './src/voice/useIrisLoop';
import { useGoogleAuth } from './src/auth/useGoogleAuth';

const HAPTIC_MAP = {
  idle: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  listening: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  processing: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  speaking: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  settings: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
  error: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

function MainApp() {
  const { width, height } = useWindowDimensions();
  const [fallbackText, setFallbackText] = useState('');
  const prevStateRef = useRef('idle');

  const {
    appState,
    transcript,
    response,
    isSTTAvailable,
    handleTap,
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

  const onTap = () => {
    HAPTIC_MAP[appState]?.();
    handleTap();
  };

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
      <Pressable
        style={styles.root}
        onPress={onTap}
        onLongPress={handleLongPress}
        delayLongPress={600}
        accessibilityLabel="Tap to speak with Iris. Long press for settings."
      >
        <ParticleField state={appState} width={width} height={height} />
        <StatusLayer state={appState} transcript={transcript} response={response} />
        <StatusBar style="light" hidden />
      </Pressable>

      {!isSTTAvailable && (
        <View style={styles.fallbackBar} pointerEvents="box-none">
          <TextInput
            style={styles.fallbackInput}
            placeholder="Type a command…"
            placeholderTextColor={COLORS.textSecondary}
            value={fallbackText}
            onChangeText={setFallbackText}
            onSubmitEditing={submitFallback}
            returnKeyType="send"
            accessibilityLabel="Type your command here"
          />
          <Text style={styles.fallbackHint}>Voice unavailable — type to test</Text>
        </View>
      )}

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
  const [fontsLoaded] = useFonts({ Outfit_400Regular, Outfit_600SemiBold });

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  if (!fontsLoaded || session === undefined) {
    return <View style={styles.root} />;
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
    alignItems: 'center',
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
  fallbackHint: {
    marginTop: 6,
    color: COLORS.textSecondary,
    fontFamily: TYPOGRAPHY.regular,
    fontSize: 12,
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
