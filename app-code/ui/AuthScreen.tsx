import React, { useState, useCallback } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  KeyboardAvoidingView, Platform, useWindowDimensions,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { supabase } from '../lib/supabase';
import ParticleField from './ParticleField';
import { COLORS, TYPOGRAPHY, SPACING, TEXT_STYLES } from '../design/tokens';

type Mode = 'signin' | 'signup';

interface Props {
  isFirstTime?: boolean;
  onDone?: () => void;
}

export default function AuthScreen({ isFirstTime = false, onDone }: Props) {
  const { width, height } = useWindowDimensions();
  const [mode, setMode]         = useState<Mode>(isFirstTime ? 'signup' : 'signin');
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading]   = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const toggleMode = useCallback((next: Mode) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setErrorMsg('');
    setMode(next);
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
      onDone?.();
    } catch (err: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const msg = err.message ?? 'Something went wrong. Please try again.';
      setErrorMsg(msg);
      Speech.stop();
      Speech.speak(msg, { rate: 1.0 });
    } finally {
      setLoading(false);
    }
  }, [email, password, mode, onDone]);

  const ready = !!email && !!password && !loading;

  // Design system auth layout: orb at 29.5%, form starts at 39%
  const formTop = height * 0.390;

  return (
    <View style={styles.root}>
      {/* Auth orb — sits in upper 30% of screen */}
      <ParticleField state="auth" width={width} height={height} authMode />

      <KeyboardAvoidingView
        style={StyleSheet.absoluteFill}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={[styles.form, { top: formTop }]}>

          {/* Wordmark */}
          <Text style={styles.wordmark}>tyto</Text>
          <Text style={styles.subtitle}>
            {isFirstTime ? 'this is how I remember you' : 'welcome back'}
          </Text>

          {/* Mode tab row */}
          <View style={styles.modeRow}>
            <Pressable
              onPress={() => toggleMode('signup')}
              style={[styles.modeTab, mode === 'signup' && styles.modeTabActive]}
              accessibilityLabel="Create account"
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'signup' }}
            >
              <Text style={[styles.modeTabText, mode === 'signup' && styles.modeTabTextActive]}>
                create account
              </Text>
            </Pressable>
            <Pressable
              onPress={() => toggleMode('signin')}
              style={[styles.modeTab, mode === 'signin' && styles.modeTabActive]}
              accessibilityLabel="Sign in"
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'signin' }}
            >
              <Text style={[styles.modeTabText, mode === 'signin' && styles.modeTabTextActive]}>
                sign in
              </Text>
            </Pressable>
          </View>

          {/* Fields with floating label + glowing underline */}
          <View style={styles.fields}>
            <View style={styles.fieldWrap}>
              <Text style={styles.fieldLabel}>email</Text>
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                keyboardType="email-address"
                autoComplete="email"
                returnKeyType="next"
                accessibilityLabel="Email address"
                placeholderTextColor={COLORS.textDim}
              />
              <View style={[styles.underline, email.length > 0 && styles.underlineFocus]} />
            </View>

            <View style={styles.fieldWrap}>
              <Text style={styles.fieldLabel}>password</Text>
              <TextInput
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                returnKeyType="done"
                onSubmitEditing={handleContinue}
                accessibilityLabel="Password"
                placeholderTextColor={COLORS.textDim}
              />
              <View style={[styles.underline, password.length > 0 && styles.underlineFocus]} />
            </View>
          </View>

          {/* Error — spoken by Iris, also shown for sighted users */}
          {!!errorMsg && (
            <Text style={styles.error} accessibilityLiveRegion="polite">{errorMsg}</Text>
          )}

          {/* CTA — lights up only when both fields filled */}
          <Pressable
            style={({ pressed }) => [styles.cta, ready && styles.ctaReady, pressed && styles.ctaPressed]}
            onPress={handleContinue}
            disabled={!ready}
            accessibilityLabel={mode === 'signin' ? 'Sign in' : 'Create account'}
            accessibilityRole="button"
          >
            <Text style={[styles.ctaText, ready && styles.ctaTextReady]}>
              {loading ? '…' : mode === 'signin' ? 'continue' : 'create account'}
            </Text>
          </Pressable>

        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
  form: {
    position: 'absolute',
    left:  SPACING.lg,
    right: SPACING.lg,
    gap:   SPACING.md,
  },
  wordmark: {
    ...TEXT_STYLES.hero,
    color:         COLORS.accent,
    letterSpacing: 8,
    textAlign:     'center',
    marginBottom:  4,
  },
  subtitle: {
    fontFamily:    TYPOGRAPHY.regular,
    fontSize:      TYPOGRAPHY.xs,
    letterSpacing: TYPOGRAPHY.xs * TYPOGRAPHY.trackingStatus,
    color:         COLORS.textSecondary,
    textAlign:     'center',
    marginBottom:  SPACING.xs,
  },
  modeRow: {
    flexDirection:     'row',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.canvasHigh,
    marginBottom:      SPACING.xs,
  },
  modeTab: {
    flex:          1,
    paddingBottom: 10,
    alignItems:    'center',
  },
  modeTabActive: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.accent,
  },
  modeTabText: {
    fontFamily:    TYPOGRAPHY.regular,
    fontSize:      TYPOGRAPHY.xs,
    letterSpacing: TYPOGRAPHY.xs * TYPOGRAPHY.trackingStatus,
    color:         COLORS.textDim,
  },
  modeTabTextActive: {
    color: COLORS.accent,
  },
  fields: {
    gap: SPACING.md,
  },
  fieldWrap: {
    gap: 6,
  },
  fieldLabel: {
    fontFamily:    TYPOGRAPHY.regular,
    fontSize:      TYPOGRAPHY.xs,
    letterSpacing: TYPOGRAPHY.xs * TYPOGRAPHY.trackingWide,
    color:         COLORS.textSecondary,
  },
  input: {
    fontFamily:      TYPOGRAPHY.regular,
    fontSize:        TYPOGRAPHY.md,
    color:           COLORS.textPrimary,
    paddingVertical: 8,
    paddingHorizontal: 0,
  },
  underline: {
    height:          1,
    backgroundColor: COLORS.canvasHigh,
  },
  underlineFocus: {
    backgroundColor: COLORS.accent,
    shadowColor:     COLORS.accent,
    shadowOffset:    { width: 0, height: 0 },
    shadowOpacity:   0.6,
    shadowRadius:    4,
  },
  error: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize:   TYPOGRAPHY.xs,
    color:      COLORS.error,
    textAlign:  'center',
  },
  cta: {
    marginTop:       SPACING.xs,
    paddingVertical: 16,
    alignItems:      'center',
    borderWidth:     1,
    borderColor:     COLORS.canvasHigh,
    minHeight:       44,
  },
  ctaReady: {
    borderColor: COLORS.accent,
  },
  ctaPressed: {
    opacity: 0.7,
  },
  ctaText: {
    fontFamily:    TYPOGRAPHY.semibold,
    fontSize:      TYPOGRAPHY.md,
    letterSpacing: TYPOGRAPHY.md * TYPOGRAPHY.trackingStatus,
    color:         COLORS.textDim,
  },
  ctaTextReady: {
    color:            COLORS.accent,
    textShadowColor:  `${COLORS.accent}40`,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 8,
  },
});
