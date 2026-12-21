import React, { useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { focusForVoiceOver } from '../voice/voiceover';
import HomeBar from './HomeBar';
import type { Insets } from './layout';
import { colors, space, type } from './theme';

export type RecoveryChoice = 'check sent' | 'read it back';

// After a send that Gmail never confirmed: two large, opposing surfaces, each
// a separate native button, with Back in a footer outside both. Nothing here
// can send. Listening is paused while this is open.
//
// VoiceOver order follows the layout: heading, Check sent, Read draft, Back.
// A finger that crosses from one surface to the other activates neither:
// presses don't stretch past their own edge.
const NO_STRETCH = { top: 0, bottom: 0, left: 0, right: 0 };

export default function Recovery(props: {
  draftKept: boolean;
  recipient: string;
  insets: Insets;
  onChoose: (choice?: RecoveryChoice) => void;
  onHome?: () => void;
}) {
  const { draftKept, recipient, insets, onChoose, onHome } = props;
  const headingRef = useRef<Text>(null);

  useEffect(() => {
    // Let the screen settle, then start VoiceOver at the top.
    const t = setTimeout(() => focusForVoiceOver(headingRef), 60);
    return () => clearTimeout(t);
  }, []);

  return (
    <View style={styles.root} onAccessibilityEscape={() => onChoose()} accessibilityViewIsModal>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + space.edge }]}
        bounces={false}
      >
        <View style={styles.head}>
          <Text ref={headingRef} accessibilityRole="header" style={[type.title, styles.ink]}>
            Send unconfirmed
          </Text>
          <Text style={[type.caption, styles.inkSoft, styles.gap]}>
            {recipient ? `To ${recipient}. ` : ''}Nothing on this screen sends.
          </Text>
        </View>

        <Pressable
          style={({ pressed }) => [styles.surface, styles.upper, pressed && styles.upperPressed]}
          pressRetentionOffset={NO_STRETCH}
          onPress={() => onChoose('check sent')}
          accessibilityRole="button"
          accessibilityLabel="Check sent"
          accessibilityHint="Looks in your Sent folder for this email and tells you what it finds."
        >
          <Text style={[type.button, styles.onInk]}>Check sent</Text>
          <Text style={[type.caption, styles.onInkSoft, styles.gap]}>Look for it in your Sent folder</Text>
        </Pressable>

        {draftKept && (
          <Pressable
            style={({ pressed }) => [styles.surface, styles.lower, pressed && styles.lowerPressed]}
            pressRetentionOffset={NO_STRETCH}
            onPress={() => onChoose('read it back')}
            accessibilityRole="button"
            accessibilityLabel="Read draft"
            accessibilityHint="Reads your draft aloud. It does not send it."
          >
            <Text style={[type.button, styles.ink]}>Read draft</Text>
            <Text style={[type.caption, styles.inkSoft, styles.gap]}>Hear it without sending</Text>
          </Pressable>
        )}
      </ScrollView>

      <Pressable
        style={({ pressed }) => [styles.footer, { paddingBottom: onHome ? 16 : insets.bottom + 16 }, pressed && styles.footerPressed]}
        pressRetentionOffset={NO_STRETCH}
        onPress={() => onChoose()}
        accessibilityRole="button"
        accessibilityLabel="Back to conversation"
        accessibilityHint="Returns to the main screen. Nothing is sent."
      >
        <Text style={[type.action, styles.ink, styles.center]}>Back to conversation</Text>
      </Pressable>
      {onHome && <HomeBar onPress={onHome} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  scroll: { flexGrow: 1 },
  head: { paddingHorizontal: space.edge, paddingBottom: space.edge },
  surface: { flexGrow: 1, minHeight: 168, justifyContent: 'center', paddingHorizontal: space.edge, paddingVertical: 28 },
  // Black above, white below; the edge between them is the dividing line.
  upper: { backgroundColor: colors.ink },
  upperPressed: { backgroundColor: '#2A2A2E' },
  lower: { backgroundColor: colors.paper, borderTopWidth: 2, borderTopColor: colors.rule },
  lowerPressed: { backgroundColor: '#EDEDF0' },
  footer: {
    borderTopWidth: 2,
    borderTopColor: colors.rule,
    paddingTop: 18,
    paddingHorizontal: space.edge,
    minHeight: 64,
    backgroundColor: colors.paper,
  },
  footerPressed: { backgroundColor: '#EDEDF0' },
  gap: { marginTop: space.textGap },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  onInk: { color: colors.paper },
  onInkSoft: { color: colors.paperSoft },
  center: { textAlign: 'center' },
});
