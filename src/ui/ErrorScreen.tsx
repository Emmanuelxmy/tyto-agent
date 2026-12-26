import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Updates from 'expo-updates';
import { errorTag } from '../lib/errorTag';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver, letVoiceOverFinish } from '../voice/voiceover';
import { colors } from './theme';

const MESSAGE = 'Sorry, Tyto ran into a problem. Tap anywhere to restart it.';
const HINT = 'Double-tap anywhere to restart Tyto';

interface State {
  error: Error | null;
}

// Last line of defence. Instead of a frozen or blank screen, say what happened
// and make the whole screen a restart button.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };
  private button = React.createRef<View>();

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[tyto] render error', errorTag(error));
    // The screen VoiceOver was on is gone.
    focusForVoiceOver(this.button);
    letVoiceOverFinish({ spokenLabel: `${MESSAGE} ${HINT}`, maxMs: 7000 }).then(() => {
      if (this.state.error) speaker.speak(MESSAGE).catch(() => {});
    });
  }

  private restart = async () => {
    speaker.stop();
    try {
      await Updates.reloadAsync();
    } catch {
      // iOS couldn't restart the app (or a build without expo-updates):
      // rebuild the screens instead. A second failure lands back here.
      this.setState({ error: null });
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={styles.root} onAccessibilityEscape={() => speaker.stop()}>
        {/* Scrolls only at the largest text sizes. */}
        <ScrollView contentContainerStyle={styles.scroll} bounces={false}>
          <Pressable
            ref={this.button}
            style={styles.button}
            onPress={this.restart}
            accessible
            accessibilityRole="button"
            accessibilityLabel={MESSAGE}
            accessibilityHint={HINT}
          >
            <Text style={styles.title}>Something went wrong</Text>
            <Text style={styles.body}>Tap anywhere to restart Tyto.</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  scroll: { flexGrow: 1 },
  button: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  title: { color: colors.text, fontSize: 28, fontWeight: '700', textAlign: 'center' },
  body: { color: colors.dim, fontSize: 20, textAlign: 'center' },
});
