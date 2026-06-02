import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AppState, STATE_COLORS, STATE_LABELS, COLORS, TYPOGRAPHY } from '../design/tokens';

interface Props {
  state: AppState;
  transcript?: string;
  response?: string;
}

// Glow color per state — warm earth tones matching particle ocean palette
const STATE_GLOW: Record<AppState, string | null> = {
  idle:       null,
  listening:  '#E8AF73',
  processing: '#6E9BD2',
  speaking:   '#E18264',
  settings:   '#D4A574',
  error:      '#C46050',
  onboarding: '#E8AF73',
  auth:       '#5540CC',
};

// Dark halo behind text — ensures readability over the animated ocean
const TEXT_HALO = {
  textShadowColor:  'rgba(20,17,12,0.95)',
  textShadowOffset: { width: 0, height: 0 },
  textShadowRadius: 18,
};

export default function StatusLayer({ state, transcript, response }: Props) {
  const color     = STATE_COLORS[state];
  const label     = STATE_LABELS[state];
  const glowColor = STATE_GLOW[state];

  const glowStyle = glowColor
    ? { textShadowColor: glowColor, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 16 }
    : TEXT_HALO;

  return (
    <View style={styles.root} pointerEvents="none">

      {/* Spacer pushes everything to the bottom */}
      <View style={styles.spacer} />

      {/* State label — lowercase small-caps, muted parchment */}
      {!!label && (
        <Text style={[styles.stateLabel, { color }, glowStyle]}>
          {label}
        </Text>
      )}

      {/* What the user said */}
      {!!transcript && (
        <Text style={[styles.transcript, TEXT_HALO]}>{transcript}</Text>
      )}

      {/* Tyto spoken response — semibold, warm parchment + glow */}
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
    justifyContent: 'flex-end',
    paddingHorizontal: 32,
    paddingBottom: 80,
    gap: 14,
  },
  spacer: {
    flex: 1,
  },
  stateLabel: {
    fontFamily:       TYPOGRAPHY.regular,
    fontSize:         14,
    letterSpacing:    14 * 0.08,
    textTransform:    'lowercase',
    opacity:          0.45,
    color:            '#E8DCC7',
  },
  transcript: {
    fontFamily:    TYPOGRAPHY.regular,
    fontSize:      TYPOGRAPHY.md,
    color:         '#F1E4CB',
    textAlign:     'center',
    lineHeight:    TYPOGRAPHY.md * TYPOGRAPHY.bodyLineHeight,
    letterSpacing: TYPOGRAPHY.md * TYPOGRAPHY.trackingTight,
    maxWidth:      300,
  },
  response: {
    fontFamily:    TYPOGRAPHY.semibold,
    fontSize:      TYPOGRAPHY.lg,
    letterSpacing: TYPOGRAPHY.lg * TYPOGRAPHY.trackingTight,
    color:         '#F1E4CB',
    textAlign:     'center',
    lineHeight:    TYPOGRAPHY.lg * TYPOGRAPHY.bodyLineHeight,
    maxWidth:      300,
  },
});
