import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AppState, STATE_COLORS, STATE_LABELS, COLORS, TYPOGRAPHY } from '../design/tokens';

interface Props {
  state: AppState;
  transcript?: string;
  response?: string;
}

// Glow color per state — approximates CSS text-shadow from design system
const STATE_GLOW: Record<AppState, string | null> = {
  idle:       null,
  listening:  '#00F5FF',
  processing: '#FFB340',
  speaking:   '#00FF88',
  settings:   '#FFB340',
  error:      '#FF3B6B',
  onboarding: '#00F5FF',
  auth:       '#5540CC',
};

export default function StatusLayer({ state, transcript, response }: Props) {
  const color     = STATE_COLORS[state];
  const label     = STATE_LABELS[state];
  const glowColor = STATE_GLOW[state];

  const glowStyle = glowColor
    ? { textShadowColor: glowColor, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 16 }
    : {};

  return (
    <View style={styles.root} pointerEvents="none">

      {/* State label — empty string means silent (idle per design system) */}
      {!!label && (
        <Text style={[styles.stateLabel, { color }, glowStyle]}>
          {label}
        </Text>
      )}

      {/* What the user said */}
      {!!transcript && (
        <Text style={styles.transcript}>{transcript}</Text>
      )}

      {/* Iris spoken response — semibold + glow */}
      {!!response && (
        <Text style={[styles.response, glowStyle]}>
          {response}
        </Text>
      )}

    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 16,
  },
  stateLabel: {
    fontFamily:    TYPOGRAPHY.regular,
    fontSize:      TYPOGRAPHY.xs,
    letterSpacing: TYPOGRAPHY.xs * TYPOGRAPHY.trackingStatus,
    textTransform: 'lowercase',
    opacity: 0.85,
  },
  transcript: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize:   TYPOGRAPHY.md,
    color:      COLORS.textSecondary,
    textAlign:  'center',
    lineHeight: TYPOGRAPHY.md * TYPOGRAPHY.bodyLineHeight,
    maxWidth:   280,
  },
  response: {
    fontFamily:    TYPOGRAPHY.semibold,
    fontSize:      TYPOGRAPHY.lg,
    letterSpacing: TYPOGRAPHY.lg * TYPOGRAPHY.trackingTight,
    color:         COLORS.textPrimary,
    textAlign:     'center',
    lineHeight:    TYPOGRAPHY.lg * TYPOGRAPHY.bodyLineHeight,
    maxWidth:      300,
  },
});
