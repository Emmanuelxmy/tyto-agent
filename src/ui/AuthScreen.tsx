import React, { useState, useCallback } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  KeyboardAvoidingView, Platform, useWindowDimensions, Alert,
} from 'react-native';
import * as Haptics from 'expo-haptics';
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

  const toggleMode = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setMode(m => (m === 'signin' ? 'signup' : 'signin'));
  }, []);

  const handleContinue = useCallback(async () => {
    if (!email || !password) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);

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
      const spoken_message = err.message ?? 'Something went wrong. Please try again.';
      Alert.alert('Error', spoken_message);
    } finally {
      setLoading(false);
    }
  }, [email, password, mode]);

  return (
    <View style={styles.root}>
      <ParticleField state="idle" width={width} height={height} />

      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Text style={styles.wordmark}>iris</Text>

        <View style={styles.form}>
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
        </View>

        <Pressable
          style={({ pressed }) => [styles.continueBtn, pressed && styles.continueBtnPressed]}
          onPress={handleContinue}
          disabled={loading || !email || !password}
          accessibilityLabel={mode === 'signin' ? 'Sign in' : 'Create account'}
        >
          <Text style={styles.continueBtnText}>
            {loading ? '…' : mode === 'signin' ? 'continue' : 'create account'}
          </Text>
        </Pressable>

        <Pressable onPress={toggleMode} style={styles.toggleBtn}>
          <Text style={styles.toggleText}>
            {mode === 'signin'
              ? "don't have an account? sign up"
              : 'already have an account? sign in'}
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
    letterSpacing: 8,
    marginBottom: SPACING.lg,
  },
  form: {
    width: '100%',
    gap: SPACING.sm,
  },
  input: {
    width: '100%',
    height: 52,
    backgroundColor: COLORS.canvasMid,
    color: COLORS.textPrimary,
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.md,
    paddingHorizontal: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.canvasHigh,
  },
  continueBtn: {
    width: '100%',
    height: 56,
    backgroundColor: COLORS.canvasMid,
    borderWidth: 1,
    borderColor: COLORS.cyan,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.xs,
  },
  continueBtnPressed: {
    borderColor: COLORS.cyanDim,
    opacity: 0.8,
  },
  continueBtnText: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: TYPOGRAPHY.md,
    color: COLORS.cyan,
    letterSpacing: 2,
  },
  toggleBtn: {
    paddingVertical: SPACING.sm,
  },
  toggleText: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    color: COLORS.textSecondary,
    letterSpacing: 0.5,
  },
});
