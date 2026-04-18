import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AppState, STATE_COLORS, STATE_LABELS, COLORS, TYPOGRAPHY } from '../design/tokens';

interface Props {
  state: AppState;
  transcript?: string;
  response?: string;
}

export default function StatusLayer({ state, transcript, response }: Props) {
  const color = STATE_COLORS[state];
  const label = STATE_LABELS[state];

  return (
    <View style={styles.root} pointerEvents="none">
      <Text style={[styles.stateLabel, { color }]}>{label}</Text>

      {!!transcript && (
        <Text style={styles.transcript}>{transcript}</Text>
      )}

      {!!response && (
        <Text style={styles.response}>{response}</Text>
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
    opacity: 0.8,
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
