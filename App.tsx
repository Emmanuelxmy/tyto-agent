import React, { useState, useCallback, useEffect } from 'react';
import { View, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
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
import { AppState, COLORS } from './src/design/tokens';

const STATE_CYCLE: AppState[] = ['idle', 'listening', 'processing', 'speaking', 'settings'];

const DEMO_RESPONSES: Partial<Record<AppState, { transcript?: string; response?: string }>> = {
  listening: { transcript: 'read my unread emails' },
  processing: {},
  speaking: { response: 'You have 3 unread emails. The latest is from Sarah, sent 2 minutes ago.' },
  settings: { response: 'Say slower, faster, change voice, or done.' },
};

const HAPTIC_STYLES: Partial<Record<AppState, () => Promise<void>>> = {
  idle: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  listening: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  processing: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  speaking: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  settings: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
};

export default function App() {
  const { width, height } = useWindowDimensions();
  const [appState, setAppState] = useState<AppState>('idle');
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [fontsLoaded] = useFonts({ Outfit_400Regular, Outfit_600SemiBold });

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  const handlePress = useCallback(() => {
    setAppState(prev => {
      const next = STATE_CYCLE[(STATE_CYCLE.indexOf(prev) + 1) % STATE_CYCLE.length];
      (HAPTIC_STYLES[next] ?? HAPTIC_STYLES.idle)?.();
      return next;
    });
  }, []);

  // Dark canvas while fonts or session load
  if (!fontsLoaded || session === undefined) {
    return <View style={styles.root} />;
  }

  if (!session) {
    return <AuthScreen />;
  }

  const demo = DEMO_RESPONSES[appState] ?? {};

  return (
    <Pressable style={styles.root} onPress={handlePress} accessibilityLabel="Tap to interact with Iris">
      <ParticleField state={appState} width={width} height={height} />
      <StatusLayer state={appState} transcript={demo.transcript} response={demo.response} />
      <StatusBar style="light" hidden />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
});
