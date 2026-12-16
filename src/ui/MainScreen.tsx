import React, { useEffect, useState } from 'react';
import { AppState, GestureResponderEvent, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useStore } from '../lib/store';
import { conversation } from '../session';
import { spokenLineStore } from '../voice/speaker';
import { letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust, { Tap } from './Dust';
import { colors, statusText } from './theme';

// Top of the dust circle: words go above it, the status inside it.
const HORIZON = 0.54;

// The whole screen is one button. See Conversation for what a tap does.
export default function MainScreen({ autoStart }: { autoStart?: boolean }) {
  const { phase, heard } = useStore(conversation.state);
  const line = useStore(spokenLineStore);
  const [tap, setTap] = useState<Tap>();
  const { width } = useWindowDimensions();
  const onPressIn = (e: GestureResponderEvent) => {
    const at = e.nativeEvent.pageX / width;
    setTap((last) => ({ at, id: (last?.id ?? 0) + 1 }));
  };

  useEffect(() => {
    let left = false;
    if (autoStart) {
      letVoiceOverFinish().then(() => {
        if (!left && AppState.currentState === 'active') conversation.start();
      });
    }
    // Leaving the app (home, app switcher, phone call, Siri) ends the
    // conversation cleanly instead of stranding a dead microphone.
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') conversation.end();
    });
    return () => {
      left = true;
      sub.remove();
      conversation.end();
    };
  }, [autoStart]);

  const status = statusText[phase];
  return (
    <Pressable
      style={styles.root}
      onPressIn={onPressIn}
      onPress={() => conversation.tap()}
      accessible
      accessibilityRole={STARTS_AUDIO}
      // Never changes: a label that followed the status could make VoiceOver
      // talk over Tyto, or into the open mic. The chime says when to speak.
      accessibilityLabel="Tyto. Tap to talk"
    >
      <Dust phase={phase} horizon={HORIZON} tap={tap} />
      <View style={styles.safe}>
        <View style={styles.captions} accessible={false}>
          {!!heard && phase !== 'speaking' && (
            <Text style={styles.heard} numberOfLines={3}>
              “{heard}”
            </Text>
          )}
          {phase === 'speaking' && !!line && (
            <Text style={styles.line} numberOfLines={7}>
              {line}
            </Text>
          )}
        </View>
        <Text style={styles.status} accessible={false}>
          {status}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  // Fixed insets rather than a safe-area library: no new native module, so
  // this screen can ship to existing installs as an over-the-air update.
  safe: { flex: 1, paddingHorizontal: 28, paddingTop: 64, paddingBottom: 36 },
  captions: { flex: 1, paddingTop: 24 },
  status: { color: colors.text, fontSize: 26, fontWeight: '600', textAlign: 'center', letterSpacing: 0.2, paddingBottom: 96 },
  heard: { color: colors.dim, fontSize: 20, lineHeight: 28, textAlign: 'center', marginBottom: 12 },
  line: { color: colors.text, fontSize: 24, lineHeight: 33, fontWeight: '500', textAlign: 'center' },
});
