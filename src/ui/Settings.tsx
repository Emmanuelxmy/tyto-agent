import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useAuth } from '../auth/google';
import { PRIVACY_URL } from '../billing/subscription';
import { errorTag } from '../lib/errorTag';
import { useStore } from '../lib/store';
import { spokenVersion } from '../lib/version';
import { connectedAddress, conversation, deleteMyData, hapticSample, hapticsStore, processingSoundStore, readInFullStore, sendSignal, setHaptics, setProcessingSound, setReadInFull, signOutOfGmail } from '../session';
import { closeSettings, settingsStore } from '../settingsScreen';
import { faster, installedVoices, slower, useVoiceSettings } from '../voice/settings';
import { announceForVoiceOver, focusForVoiceOver } from '../voice/voiceover';
import HomeBar from './HomeBar';
import type { Insets } from './layout';
import { magicTap } from './magicTap';
import { colors, space, type } from './theme';
import { useAppActive } from './useAccessibility';
import VoicePicker from './VoicePicker';

// Everything here can also just be said. This is for finding it by eye or by
// VoiceOver, so it holds only controls that really work. Volume isn't one:
// iOS speech ignores it here, and the side buttons already do the job.

type Page = 'list' | 'voice' | 'signOut' | 'delete';

const speedWords = (speed: number) => (speed === 1 ? 'Normal' : `${speed} times normal`);

// A touch takes over from Tyto, which matters when Settings was opened by voice
// and Tyto may still be talking or listening.
const takeOver = () => { conversation.pause({ quiet: true }); };

const SAMPLE_WORDS = "You'll feel three signals: ready, then sent, then not sent.";
const SAMPLE_WORDS_OLDER = 'You may not feel these on this iPhone. Three signals: ready, then sent, then not sent.';

export default function Settings({ insets, onHome }: { insets: Insets; onHome: () => void }) {
  const [page, setPage] = useState<Page>('list');
  const [address, setAddress] = useState('');
  const [problem, setProblem] = useState('');
  const { status, canModify } = useAuth();
  const inFull = useStore(readInFullStore);
  const processingSound = useStore(processingSoundStore);
  const haptics = useStore(hapticsStore);
  const [sampleNote, setSampleNote] = useState('');
  const samples = useRef(0);
  const { speed, voiceId } = useVoiceSettings();
  const shown = useAppActive();
  const headingRef = useRef<Text>(null);
  const voiceRef = useRef<View>(null);
  const signOutRef = useRef<View>(null);
  const deleteRef = useRef<View>(null);
  const came = useRef<Page>('list');
  const busy = useRef(false);

  useEffect(() => {
    let live = true;
    connectedAddress().then((a) => { if (live) setAddress(a); });
    return () => { live = false; };
  }, []);

  // A sample stops with the page it was asked for on.
  useEffect(() => () => hapticSample.stop(), [page]);

  // Start at the heading; coming back from a page, at the row that opened it.
  useEffect(() => {
    const from = came.current;
    came.current = page;
    // The voice list places its own focus.
    if (page === 'voice') return;
    // Opened by voice while Tyto is still answering: VoiceOver would talk over it.
    if (from === 'list' && page === 'list' && settingsStore.get().by === 'voice' && conversation.active) return;
    const back = from === 'voice' ? voiceRef : from === 'signOut' ? signOutRef : from === 'delete' ? deleteRef : headingRef;
    const t = setTimeout(() => focusForVoiceOver(page === 'list' ? back : headingRef), 60);
    return () => clearTimeout(t);
  }, [page]);

  const open = (next: Page) => {
    takeOver();
    setProblem('');
    setPage(next);
  };
  const say = (words: string, key: string) => { announceForVoiceOver(words, key).catch(() => {}); };

  const changeSpeed = async (change: () => Promise<number | null>, limit: string) => {
    takeOver();
    const next = await change();
    say(next === null ? limit : `Speed ${speedWords(next)}`, `speed-${next ?? limit}`);
  };

  const choose = (full: boolean) => {
    takeOver();
    setReadInFull(full).catch(() => {});
  };

  const chooseProcessingSound = (on: boolean) => {
    takeOver();
    setProcessingSound(on).catch(() => {});
  };

  const chooseHaptics = (on: boolean) => {
    takeOver();
    setSampleNote('');
    setHaptics(on).catch(() => {});
  };

  // The words first: a tap on its own doesn't say what it stands for.
  const tryHaptics = () => {
    takeOver();
    const words = !haptics ? 'Haptics are off. Turn them on to try them.' : hapticSample.canFeel() ? SAMPLE_WORDS : SAMPLE_WORDS_OLDER;
    setSampleNote(words);
    // A key of its own each time, so a second press is announced too.
    const said = announceForVoiceOver(words, `haptics-${++samples.current}`).catch(() => {});
    if (haptics) hapticSample.play(said);
  };

  const leave = async (how: () => Promise<void>) => {
    if (busy.current) return;
    // Signing out now would lose track of whether it went.
    if (sendSignal.store.get()?.status === 'pending' || conversation.state.get().task.draft?.stage === 'sending') {
      const words = 'Your email is still sending. Try again in a moment.';
      setProblem(words);
      say(words, 'still-sending');
      return;
    }
    busy.current = true;
    takeOver();
    try {
      // The app moves to sign-in or setup by itself, as it does by voice.
      await how();
      closeSettings();
    } catch (e) {
      console.warn('[settings]', errorTag(e));
      const words = "That didn't finish. Please try again.";
      setProblem(words);
      say(words, 'leave-failed');
    } finally {
      busy.current = false;
    }
  };

  if (page === 'voice') return <VoicePicker insets={insets} onDone={() => setPage('list')} onHome={onHome} />;

  const confirming = page === 'signOut' || page === 'delete';
  const voice = installedVoices().find((v) => v.id === voiceId)?.name ?? (voiceId ? 'Chosen voice' : 'iPhone default');
  const back = () => (confirming ? setPage('list') : closeSettings());

  return (
    <View style={styles.root} onAccessibilityEscape={back} accessibilityViewIsModal {...magicTap(takeOver)}>
      <StatusBar style="dark" />
      <ScrollView key={page} contentContainerStyle={[styles.scroll, { paddingTop: insets.top + space.edge }]}>
        <Text ref={headingRef} accessibilityRole="header" style={[type.title, styles.ink]}>
          {page === 'signOut' ? 'Sign out?' : page === 'delete' ? 'Delete my data?' : 'Settings'}
        </Text>

        {page === 'signOut' && (
          <>
            <Body>This signs Tyto out of Gmail on this iPhone. Your email is not affected. Any unsent draft is erased.</Body>
            <Button label="Cancel" filled onPress={back} />
            <Button label="Yes, sign out" onPress={() => leave(signOutOfGmail)} />
          </>
        )}

        {page === 'delete' && (
          <>
            <Body>
              This signs you out and erases everything Tyto keeps on this phone: your sign-in, your settings, the names it
              remembers and any unsent draft. Your emails are not touched.
            </Body>
            <Button label="Cancel" filled onPress={back} />
            <Button label="Yes, delete my data" onPress={() => leave(deleteMyData)} />
          </>
        )}

        {!!problem && <Body>{problem}</Body>}

        {page === 'list' && (
          <>
            <Section title="Voice">
              <Button ref={voiceRef} label={`Voice: ${voice}`} hint="Shows the voices and plays samples." onPress={() => open('voice')} />
            </Section>

            <Section title="Speaking speed">
              <Body>{`Speed: ${speedWords(speed)}`}</Body>
              <Button label="Slower" onPress={() => changeSpeed(slower, 'That is the slowest.')} />
              <Button label="Faster" onPress={() => changeSpeed(faster, 'That is the fastest.')} />
            </Section>

            <Section title="Reading emails">
              <Choice label="Main point first" selected={!inFull} onPress={() => choose(false)} />
              <Choice label="Read in full" selected={inFull} onPress={() => choose(true)} />
            </Section>

            <Section title="Processing sound">
              <Choice label="Processing sound off" selected={!processingSound} onPress={() => chooseProcessingSound(false)} />
              <Choice label="Processing sound on" selected={processingSound} onPress={() => chooseProcessingSound(true)} />
            </Section>

            <Section title="Haptics">
              <Choice label="Haptics on" selected={haptics} onPress={() => chooseHaptics(true)} />
              <Choice label="Haptics off" selected={!haptics} onPress={() => chooseHaptics(false)} />
              <Button label="Try the haptics" hint="Says what is coming, then plays the ready, sent and not sent haptics." onPress={tryHaptics} />
              {!!sampleNote && <Body>{sampleNote}</Body>}
            </Section>

            <Section title="Account">
              <Body>{status === 'signed_in' ? 'Gmail is connected.' : 'Gmail is not connected.'}</Body>
              {shown && !!address && <Body>{address}</Body>}
              {status === 'signed_in' && !canModify && (
                <Body>Tyto can't mark or archive email yet. Sign out, then sign in again to allow it.</Body>
              )}
              <Button ref={signOutRef} label="Sign out" hint="Asks you to confirm first." onPress={() => open('signOut')} />
            </Section>

            <Section title="Privacy">
              <Body>
                Tyto reads Gmail straight from your iPhone. Incoming email is not sent to Tyto's server or AI. What you ask
                for, and the drafts you dictate, go through Tyto's server to Anthropic's Claude. Apple turns your speech into
                text.
              </Body>
              <Button label="Read the privacy policy" link onPress={() => { takeOver(); Linking.openURL(PRIVACY_URL).catch(() => {}); }} />
            </Section>

            <Section title="Help">
              <Body>On the main screen, tap anywhere to talk, and tap again to interrupt or finish. Press and hold to pause.</Body>
              <Body>With VoiceOver, double-tap to talk, double-tap with two fingers to pause or resume, and swipe up or down for more actions.</Body>
              <Body>Try "check my email", "reply", "faster" or "change voice". Nothing is sent until you say send. Anything here can also just be said.</Body>
            </Section>

            {/* Set well apart from everything that is safe to press. */}
            <View style={styles.danger}>
              <Section title="Delete my data">
                <Body>Erases everything Tyto keeps on this phone.</Body>
                <Button ref={deleteRef} label="Delete my data" hint="Asks you to confirm first." onPress={() => open('delete')} />
              </Section>
            </View>

            <Body>{spokenVersion().replace('This is ', '')}</Body>
          </>
        )}
      </ScrollView>
      {!confirming && (
        <Pressable
          onPress={closeSettings}
          style={({ pressed }) => [styles.footer, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Done"
          accessibilityHint="Closes Settings."
        >
          <Text style={[type.action, styles.ink, styles.center]}>Done</Text>
        </Pressable>
      )}
      <HomeBar onPress={onHome} />
    </View>
  );
}

function Body({ children }: { children: React.ReactNode }) {
  return <Text style={[type.caption, styles.inkSoft]}>{children}</Text>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.action, styles.ink]}>{title}</Text>
      {children}
    </View>
  );
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  hint?: string;
  filled?: boolean;
  link?: boolean;
}

const Button = forwardRef<View, ButtonProps>(function Button({ label, onPress, hint, filled, link }, ref) {
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      style={({ pressed }) => [styles.button, filled && styles.filled, pressed && styles.pressed]}
      accessibilityRole={link ? 'link' : 'button'}
      accessibilityLabel={label}
      accessibilityHint={hint}
    >
      {({ pressed }) => (
        <Text style={[type.action, filled && !pressed ? styles.onInk : styles.ink, styles.center]}>{label}</Text>
      )}
    </Pressable>
  );
});

// One of two answers. A tick and a word say which, not colour alone.
function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.button, selected && styles.selected, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
    >
      <Text style={[type.action, styles.ink, styles.center]}>{selected ? `✓ ${label} (selected)` : label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  scroll: { flexGrow: 1, paddingHorizontal: space.edge, paddingBottom: space.edge, gap: 16 },
  section: { gap: 12, paddingTop: space.edge },
  danger: { marginTop: 40, borderTopWidth: 2, borderTopColor: colors.rule },
  button: {
    minHeight: 64,
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderWidth: 2,
    borderColor: colors.rule,
    borderRadius: 16,
    backgroundColor: colors.paper,
  },
  filled: { backgroundColor: colors.ink },
  selected: { borderWidth: 5 },
  pressed: { backgroundColor: '#EDEDF0' },
  footer: {
    minHeight: 64,
    justifyContent: 'center',
    paddingVertical: 18,
    borderTopWidth: 2,
    borderTopColor: colors.rule,
    backgroundColor: colors.paper,
  },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  onInk: { color: colors.paper },
  center: { textAlign: 'center' },
});
