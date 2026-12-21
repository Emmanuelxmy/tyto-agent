import React, { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { chooseVoice, installedVoices, useVoiceSettings } from '../voice/settings';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver, letVoiceOverFinish } from '../voice/voiceover';
import HomeBar from './HomeBar';
import type { Insets } from './layout';
import { colors, space, type } from './theme';
import { describeVoice, WHERE_VOICES_ARE } from '../voice/voices';

// The installed English voices as a plain list of buttons, best first. A
// double-tap picks a voice and plays a short sample in it, so choosing and
// hearing are one gesture. VoiceOver order: heading, the voices, Done, Home.
// Listening is paused while this is open; the two-finger scrub closes it.
// Home lives in here because a modal view hides everything outside it.
export default function VoicePicker(props: { insets: Insets; onDone: () => void; onHome?: () => void }) {
  const { insets, onDone, onHome } = props;
  const headingRef = useRef<Text>(null);
  const chosen = useVoiceSettings().voiceId;
  const voices = installedVoices();
  // Counts picks, so only the last one is heard and none after the list closes.
  const picks = useRef(0);
  const sampled = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => focusForVoiceOver(headingRef), 60);
    return () => {
      clearTimeout(t);
      picks.current++;
      // Only our own sample: Tyto may be saying something that isn't ours to cut.
      if (sampled.current) speaker.cancel();
    };
  }, []);

  const pick = (v: (typeof voices)[number]) => {
    const mine = ++picks.current;
    if (sampled.current) speaker.cancel();
    chooseVoice(v.id).catch(() => {});
    // VoiceOver says which row is now selected; the sample comes after it.
    letVoiceOverFinish({ spokenLabel: `Selected, ${describeVoice(v)}` }).then(() => {
      if (mine !== picks.current || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      sampled.current = true;
      speaker.speak(`Hi, I'm ${v.name}. This is how I'll read your email.`).catch(() => {});
    });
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
                onPress={() => pick(v)}
                style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={describeVoice(v)}
                accessibilityHint="Uses this voice and plays a sample."
              >
                <Text style={[type.action, selected ? styles.onInk : styles.ink]}>{selected ? `✓ ${v.name}` : v.name}</Text>
                <Text style={[type.caption, selected ? styles.onInkSoft : styles.inkSoft]}>
                  {[selected ? 'Selected' : '', v.quality === 'standard' ? '' : v.quality[0].toUpperCase() + v.quality.slice(1), v.accent].filter(Boolean).join(' · ')}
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
        style={({ pressed }) => [styles.footer, { paddingBottom: onHome ? 16 : insets.bottom + 16 }, pressed && styles.rowPressed]}
        accessibilityRole="button"
        accessibilityLabel="Done"
        accessibilityHint="Back to Tyto."
      >
        <Text style={[type.action, styles.ink, styles.center]}>Done</Text>
      </Pressable>
      {onHome && <HomeBar onPress={onHome} />}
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
