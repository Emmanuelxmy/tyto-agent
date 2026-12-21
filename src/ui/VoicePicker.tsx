import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { chooseVoice, currentVoiceId, installedVoices } from '../voice/settings';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver } from '../voice/voiceover';
import type { Insets } from './layout';
import { colors, space, type } from './theme';
import { describeVoice, WHERE_VOICES_ARE } from '../voice/voices';

// The installed English voices as a plain list of buttons, best first. A
// double-tap picks a voice and plays a short sample in it, so choosing and
// hearing are one gesture. VoiceOver order: heading, the voices, Done.
// Listening is paused while this is open; the two-finger scrub closes it.
export default function VoicePicker(props: { insets: Insets; onDone: () => void }) {
  const { insets, onDone } = props;
  const headingRef = useRef<Text>(null);
  const [chosen, setChosen] = useState(currentVoiceId());
  const voices = installedVoices();

  useEffect(() => {
    const t = setTimeout(() => focusForVoiceOver(headingRef), 60);
    return () => { clearTimeout(t); speaker.cancel(); };
  }, []);

  const pick = (id: string, name: string) => {
    setChosen(id);
    chooseVoice(id).catch(() => {});
    speaker.speak(`Hi, I'm ${name}. This is how I'll read your email.`).catch(() => {});
  };

  return (
    <View style={styles.root} onAccessibilityEscape={onDone} accessibilityViewIsModal>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: insets.top + space.edge }]} bounces={false}>
        <Text ref={headingRef} accessibilityRole="header" style={[type.title, styles.ink, styles.pad]}>Voice</Text>
        <Text style={[type.caption, styles.inkSoft, styles.pad, styles.gap]}>
          {voices.length > 1 ? 'Double-tap a voice to hear it. It is kept straight away.' : `Only one English voice is installed. ${WHERE_VOICES_ARE}`}
        </Text>
        <View style={styles.list}>
          {voices.map((v) => {
            const selected = v.id === chosen;
            return (
              <Pressable
                key={v.id}
                onPress={() => pick(v.id, v.name)}
                style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={describeVoice(v)}
                accessibilityHint="Uses this voice and plays a sample."
              >
                <Text style={[type.action, selected ? styles.onInk : styles.ink]}>{v.name}</Text>
                <Text style={[type.caption, selected ? styles.onInkSoft : styles.inkSoft]}>
                  {[v.quality === 'standard' ? '' : v.quality[0].toUpperCase() + v.quality.slice(1), v.accent].filter(Boolean).join(' · ')}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {voices.length > 1 && (
          <Text style={[type.caption, styles.inkSoft, styles.pad, styles.gap]}>{WHERE_VOICES_ARE}</Text>
        )}
      </ScrollView>
      <Pressable
        onPress={onDone}
        style={({ pressed }) => [styles.footer, { paddingBottom: insets.bottom + 16 }, pressed && styles.rowPressed]}
        accessibilityRole="button"
        accessibilityLabel="Done"
        accessibilityHint="Back to Tyto."
      >
        <Text style={[type.action, styles.ink, styles.center]}>Done</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  scroll: { flexGrow: 1, paddingBottom: space.edge },
  pad: { paddingHorizontal: space.edge },
  gap: { marginTop: space.textGap },
  list: { marginTop: space.edge, borderTopWidth: 2, borderTopColor: colors.rule },
  row: { minHeight: 64, justifyContent: 'center', paddingHorizontal: space.edge, paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: colors.rule },
  rowSelected: { backgroundColor: colors.ink },
  rowPressed: { backgroundColor: '#EDEDF0' },
  footer: { borderTopWidth: 2, borderTopColor: colors.rule, paddingTop: 18, minHeight: 64, backgroundColor: colors.paper },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  onInk: { color: colors.paper },
  onInkSoft: { color: colors.paperSoft },
  center: { textAlign: 'center' },
});
