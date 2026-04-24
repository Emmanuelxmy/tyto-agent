import React, { useState, useCallback } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  KeyboardAvoidingView, Platform, useWindowDimensions,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { supabase } from '../lib/supabase';
import ParticleField from './ParticleField';
import { COLORS, TYPOGRAPHY, SPACING } from '../design/tokens';

type Mode = 'signin' | 'signup';

export default function AuthScreen() {
  const { width, height } = useWindowDimensions();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const toggleMode = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setErrorMsg('');
    setMode(m => (m === 'signin' ? 'signup' : 'signin'));
  }, []);

  const handleContinue = useCallback(async () => {
    if (!email || !password) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);
    setErrorMsg('');

    try {
      if (mode === 'signup') {
        const { error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const msg = err.message ?? 'Something went wrong. Please try again.';
      setErrorMsg(msg);
      Speech.stop();
      Speech.speak(msg, { rate: 1.0 });
    } finally {
      setLoading(false);
    }
  }, [email, password, mode]);

  const ready = !!email && !!password && !loading;

  return (
    <View style={styles.root}>
      <ParticleField state="idle" width={width} height={height} />

      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        {/* Glowing wordmark */}
        <Text style={styles.wordmark}>iris</Text>

        {/* Mode toggle */}
        <View style={styles.modeRow}>
          <Pressable
            onPress={() => { setMode('signin'); setErrorMsg(''); }}
            accessibilityRole="button"
            accessibilityLabel="Sign in"
            accessibilityState={{ selected: mode === 'signin' }}
          >
            <Text style={[styles.modeTab, mode === 'signin' && styles.modeTabActive]}>
              sign in
            </Text>
          </Pressable>
          <Text style={styles.modeSep}>/</Text>
          <Pressable
            onPress={() => { setMode('signup'); setErrorMsg(''); }}
            accessibilityRole="button"
            accessibilityLabel="Create account"
            accessibilityState={{ selected: mode === 'signup' }}
          >
            <Text style={[styles.modeTab, mode === 'signup' && styles.modeTabActive]}>
              create account
            </Text>
          </Pressable>
        </View>

        {/* Fields */}
        <View style={styles.form}>
          <View style={styles.fieldWrap}>
            <TextInput
              style={styles.input}
              placeholder="email"
              placeholderTextColor={COLORS.textDim}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              returnKeyType="next"
              accessibilityLabel="Email address"
            />
            <View style={styles.underline} />
          </View>

          <View style={styles.fieldWrap}>
            <TextInput
              style={styles.input}
              placeholder="password"
              placeholderTextColor={COLORS.textDim}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              returnKeyType="done"
              onSubmitEditing={handleContinue}
              accessibilityLabel="Password"
            />
            <View style={styles.underline} />
          </View>
        </View>

        {/* Error — visible + spoken */}
        {!!errorMsg && (
          <Text
            style={styles.error}
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
          >
            {errorMsg}
          </Text>
        )}

        {/* CTA */}
        <Pressable
          style={({ pressed }) => [
            styles.continueBtn,
            ready && styles.continueBtnReady,
            pressed && styles.continueBtnPressed,
          ]}
          onPress={handleContinue}
          disabled={!ready}
          accessibilityRole="button"
          accessibilityLabel={mode === 'signin' ? 'Sign in' : 'Create account'}
          accessibilityState={{ disabled: !ready, busy: loading }}
        >
          <Text style={[styles.continueBtnText, ready && styles.continueBtnTextReady]}>
            {loading ? '…' : mode === 'signin' ? 'continue' : 'create account'}
          </Text>
        </Pressable>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.lg,
    gap: SPACING.md,
  },
  wordmark: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: TYPOGRAPHY.xl,
    color: COLORS.cyan,
    letterSpacing: 10,
    marginBottom: SPACING.sm,
    textShadowColor: COLORS.cyan,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 18,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginBottom: SPACING.xs,
  },
  modeTab: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    color: COLORS.textDim,
    letterSpacing: 0.5,
    paddingVertical: 4,
  },
  modeTabActive: {
    color: COLORS.cyan,
  },
  modeSep: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    color: COLORS.textDim,
  },
  form: {
    width: '100%',
    gap: SPACING.md,
  },
  fieldWrap: {
    width: '100%',
  },
  input: {
    width: '100%',
    height: 44,
    backgroundColor: 'transparent',
    color: COLORS.textPrimary,
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.md,
    paddingHorizontal: 0,
    paddingBottom: 8,
  },
  underline: {
    height: 1,
    backgroundColor: COLORS.canvasHigh,
  },
  error: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    color: COLORS.error,
    textAlign: 'center',
    maxWidth: 280,
  },
  continueBtn: {
    width: '100%',
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.xs,
  },
  continueBtnReady: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.cyan,
  },
  continueBtnPressed: {
    opacity: 0.6,
  },
  continueBtnText: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: TYPOGRAPHY.md,
    color: COLORS.textDim,
    letterSpacing: 2,
  },
  continueBtnTextReady: {
    color: COLORS.cyan,
    textShadowColor: COLORS.cyan,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
});
