import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  useWindowDimensions, TouchableOpacity,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import * as SecureStore from 'expo-secure-store';
import ParticleField from './ParticleField';
import { COLORS, TYPOGRAPHY, SPACING, STATE_COLORS, AppState } from '../design/tokens';

export const ONBOARDED_KEY = 'iris_onboarded';

interface Step {
  headline: string;
  sub: string;
  cta: string;
  spoken: string;
  state: AppState;
}

const STEPS: Step[] = [
  {
    headline: 'Hi.\nI\'m Iris.',
    sub: 'A voice assistant built for you.\nNo tapping. No looking. Just talk.',
    cta: 'Continue',
    spoken: "Hi. I'm Iris. A voice assistant built for you — no tapping, no looking, just talk. Tap Continue to get started.",
    state: 'idle',
  },
  {
    headline: 'I\'ll need\nyour mic.',
    sub: 'Everything stays on your device.\nIris listens only when you speak.',
    cta: 'Allow microphone',
    spoken: "I need microphone access to hear your voice. Everything stays on your device — Iris listens only when you speak. Tap Allow microphone to continue.",
    state: 'listening',
  },
  {
    headline: 'You\'re set.',
    sub: 'Hold anywhere on the screen to speak.\nRelease when you\'re done.',
    cta: 'Start',
    spoken: "You're all set. Hold anywhere on the screen to speak to me, and release when you're done. Tap Start to begin.",
    state: 'speaking',
  },
];

interface Props {
  onComplete: () => void;
}

export default function OnboardingScreen({ onComplete }: Props) {
  const { width, height } = useWindowDimensions();
  const [stepIdx, setStepIdx] = useState(0);
  const step = STEPS[stepIdx];
  const accentColor = STATE_COLORS[step.state];

  // Speak on each step
  useEffect(() => {
    Speech.stop();
    const timer = setTimeout(() => {
      Speech.speak(step.spoken, { rate: 1.0 });
    }, 300);
    return () => clearTimeout(timer);
  }, [stepIdx, step.spoken]);

  useEffect(() => () => { Speech.stop(); }, []);

  const advance = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    if (stepIdx === 1) {
      // Mic permission step
      let mod: any = null;
      try { mod = require('expo-speech-recognition'); } catch {}
      if (mod) {
        await mod.ExpoSpeechRecognitionModule.requestPermissionsAsync();
      }
    }

    if (stepIdx < STEPS.length - 1) {
      setStepIdx(i => i + 1);
    } else {
      Speech.stop();
      await SecureStore.setItemAsync(ONBOARDED_KEY, 'true');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onComplete();
    }
  }, [stepIdx, onComplete]);

  return (
    <View style={styles.root}>
      <ParticleField state={step.state} width={width} height={height} />

      {/* Step dots */}
      <View style={styles.dots} pointerEvents="none" accessibilityElementsHidden>
        {STEPS.map((_, i) => (
          <View
            key={i}
            style={[
              styles.dot,
              {
                width: i === stepIdx ? 20 : 6,
                backgroundColor: i === stepIdx ? accentColor : COLORS.canvasHigh,
              },
            ]}
          />
        ))}
      </View>

      {/* Main content */}
      <View style={styles.content} pointerEvents="none" accessibilityElementsHidden>
        <Text style={[styles.headline, { textShadowColor: accentColor }]}>
          {step.headline}
        </Text>
        <Text style={styles.sub}>{step.sub}</Text>
      </View>

      {/* CTA */}
      <View style={styles.ctaContainer}>
        <TouchableOpacity
          onPress={advance}
          accessibilityLabel={step.cta}
          accessibilityHint={stepIdx === STEPS.length - 1 ? 'Starts the app' : 'Goes to the next step'}
          accessibilityRole="button"
          style={styles.ctaHitArea}
        >
          <Text style={[styles.cta, { color: accentColor, textShadowColor: accentColor }]}>
            {step.cta}
          </Text>
          <Text style={styles.ctaHint}>double-tap to {stepIdx === STEPS.length - 1 ? 'begin' : 'continue'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
  dots: {
    position: 'absolute',
    top: 60,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  content: {
    position: 'absolute',
    left: 36,
    right: 36,
    top: '35%',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  headline: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: 40,
    letterSpacing: -0.8,
    lineHeight: 46,
    color: COLORS.textPrimary,
    textAlign: 'center',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 28,
  },
  sub: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.md,
    lineHeight: TYPOGRAPHY.md * 1.5,
    color: COLORS.textSecondary,
    textAlign: 'center',
    maxWidth: 280,
  },
  ctaContainer: {
    position: 'absolute',
    bottom: 64,
    left: 0,
    right: 0,
    alignItems: 'center',
    gap: 12,
  },
  ctaHitArea: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 40,
    minHeight: 44,
  },
  cta: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: TYPOGRAPHY.md,
    letterSpacing: -0.3,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 14,
  },
  ctaHint: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    color: COLORS.textDim,
    letterSpacing: 0.5,
  },
});
