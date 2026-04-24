import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AppState, STATE_COLORS, STATE_LABELS, COLORS, TYPOGRAPHY } from '../design/tokens';

interface Props {
  state: AppState;
  transcript?: string;
  response?: string;
}

// Glow shadow per state — approximates the CSS text-shadow in the design
const STATE_GLOW: Record<AppState, string> = {
  idle:       'transparent',
  listening:  '#00F5FF',
  processing: '#FFB340',
  speaking:   '#00FF88',
  settings:   '#FFB340',
  error:      '#FF3B6B',
};

export default function StatusLayer({ state, transcript, response }: Props) {
  const color    = STATE_COLORS[state];
  const label    = STATE_LABELS[state];
  const glowColor = STATE_GLOW[state];

  return (
    <View style={styles.root} pointerEvents="none">
      {/* State label */}
      <Text
        style={[
          styles.stateLabel,
          { color },
          glowColor !== 'transparent' && {
            textShadowColor: glowColor,
            textShadowOffset: { width: 0, height: 0 },
            textShadowRadius: 12,
          },
        ]}
      >
        {label}
      </Text>

      {/* What the user said */}
      {!!transcript && (
        <Text style={styles.transcript}>{transcript}</Text>
      )}

      {/* Iris's spoken response */}
      {!!response && (
        <Text
          style={[
            styles.response,
            glowColor !== 'transparent' && {
              textShadowColor: glowColor,
              textShadowOffset: { width: 0, height: 0 },
              textShadowRadius: 20,
            },
          ]}
        >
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
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.xs,
    letterSpacing: 2,
    textTransform: 'lowercase',
    opacity: 0.85,
  },
  transcript: {
    fontFamily: TYPOGRAPHY.regular,
    fontSize: TYPOGRAPHY.md,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: TYPOGRAPHY.md * 1.4,
    maxWidth: 280,
  },
  response: {
    fontFamily: TYPOGRAPHY.semibold,
    fontSize: TYPOGRAPHY.lg,
    color: COLORS.textPrimary,
    textAlign: 'center',
    lineHeight: TYPOGRAPHY.lg * 1.3,
    letterSpacing: -0.3,
    maxWidth: 300,
  },
});
