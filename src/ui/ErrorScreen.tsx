import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import * as Updates from 'expo-updates';
import { speaker } from '../voice/speaker';
import { letVoiceOverFinish } from '../voice/voiceover';
import { colors } from './theme';

const MESSAGE = 'Sorry, Tyto ran into a problem. Tap anywhere to restart it.';

async function restart() {
  try {
    await Updates.reloadAsync();
  } catch {
    // Development builds without expo-updates: nothing better to do.
  }
}

interface State {
  error: Error | null;
}

// Last line of defence. Instead of a frozen or blank screen, say what happened
// and make the whole screen a restart button.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[tyto] render error', error);
    letVoiceOverFinish({ spokenLabel: MESSAGE }).then(() => {
      speaker.speak(MESSAGE).catch(() => {});
    });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Pressable
        style={styles.root}
        onPress={restart}
        accessible
        accessibilityRole="button"
        accessibilityLabel={MESSAGE}
        accessibilityHint="Double-tap anywhere to restart Tyto"
      >
        <Text style={styles.title}>Something went wrong</Text>
        <Text style={styles.body}>Tap anywhere to restart Tyto.</Text>
      </Pressable>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  title: { color: colors.text, fontSize: 28, fontWeight: '700', textAlign: 'center' },
  body: { color: colors.dim, fontSize: 20, textAlign: 'center' },
});
