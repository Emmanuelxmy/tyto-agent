import React, { useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useStore } from '../lib/store';
import { conversation } from '../session';
import { spokenLineStore } from '../voice/speaker';
import Owl from './Owl';
import { colors, statusText } from './theme';

// The whole screen is one button. See Conversation for what a tap does.
export default function MainScreen({ autoStart }: { autoStart?: boolean }) {
  const { phase, heard } = useStore(conversation.state);
  const line = useStore(spokenLineStore);
  const [taps, setTaps] = useState(0);

  useEffect(() => {
    if (autoStart) conversation.start();
    // Leaving the app (home, app switcher, phone call, Siri) ends the
    // conversation cleanly instead of stranding a dead microphone.
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') conversation.end();
    });
    return () => {
      sub.remove();
      conversation.end();
    };
  }, [autoStart]);

  const status = statusText[phase];
  return (
    <Pressable
      style={styles.root}
      onPressIn={() => setTaps((n) => n + 1)}
      onPress={() => conversation.tap()}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Tyto. ${status}`}
    >
      <View style={styles.safe}>
        <Text style={[styles.status, phase === 'idle' && styles.statusIdle]} accessible={false}>
          {status}
        </Text>
        <View style={styles.center}>
          <Owl phase={phase} tap={taps} />
        </View>
        <View style={styles.captions} accessible={false}>
          {!!heard && phase !== 'speaking' && (
            <Text style={styles.heard} numberOfLines={3}>
              “{heard}”
            </Text>
          )}
          {phase === 'speaking' && !!line && (
            <Text style={styles.line} numberOfLines={8}>
              {line}
            </Text>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  // Fixed insets rather than a safe-area library: no new native module, so
  // this screen can ship to existing installs as an over-the-air update.
  safe: { flex: 1, paddingHorizontal: 28, paddingTop: 64, paddingBottom: 36 },
  status: { marginTop: 24, color: colors.text, fontSize: 22, fontWeight: '600', textAlign: 'center', letterSpacing: 0.3 },
  statusIdle: { color: colors.dim },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  captions: { minHeight: 200, justifyContent: 'flex-end', paddingBottom: 32 },
  heard: { color: colors.dim, fontSize: 20, lineHeight: 28, textAlign: 'center', marginBottom: 12 },
  line: { color: colors.text, fontSize: 24, lineHeight: 33, fontWeight: '500', textAlign: 'center' },
});
