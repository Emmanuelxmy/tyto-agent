import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, LayoutChangeEvent, Linking, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { signIn } from '../auth/google';
import { markOnboarded } from '../lib/onboarding';
import { cues } from '../voice/cues';
import { listener } from '../voice/listener';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver, letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust from './Dust';
import { HORIZON, insetsFor } from './layout';
import { colors, space, type } from './theme';
import { useScreenReader } from './useAccessibility';

const CONTINUE_LABEL = 'Tyto. Tap to continue';
const CONTINUE_HINT = 'Double-tap anywhere to continue';

type Step = 'welcome' | 'mic' | 'mic_denied' | 'google' | 'signing_in' | 'google_retry' | 'google_permission' | 'done';

// Title, one line under it, and what Tyto says. The spoken line never
// promises a particular Google screen and never asks anyone to accept every
// permission: Google's consent is theirs to read and decide.
const SCRIPT: Record<Step, { title: string; detail: string; say: string }> = {
  welcome: {
    title: 'Welcome to Tyto',
    detail: 'Read and reply to Gmail by voice',
    say: 'Welcome to Tyto. I read your Gmail out loud, and I write and send replies for you, all by voice. Setup takes about a minute. Tap anywhere on the screen to start.',
  },
  mic: {
    title: 'Microphone and speech',
    detail: 'Tyto needs both to hear your commands',
    say: 'First, I need to hear you. Tap the screen. Your iPhone will ask about the microphone and speech recognition. I need both.',
  },
  mic_denied: {
    title: 'Microphone is off',
    detail: 'Turn on Microphone and Speech Recognition for Tyto in Settings',
    say: "I can't hear you yet: the microphone or speech recognition is off. Tap the screen to open Settings, turn on both for Tyto, then come back here.",
  },
  google: {
    title: 'Connect Gmail',
    detail: 'Review the access Google requests',
    say: "Now let's connect Gmail. Tap the screen to open Google's sign-in. Google will show what Tyto is asking to do: read your email and send email you ask me to send. Review it and decide. If Google says Tyto hasn't been verified, its Advanced option lets you continue. You can cancel at any time and come back here.",
  },
  signing_in: { title: 'Signing in', detail: 'Finish in the Google window', say: '' },
  google_retry: {
    title: 'Sign-in didn’t finish',
    detail: 'Nothing was connected',
    say: "Sign-in didn't finish, so nothing was connected. Tap the screen to try again.",
  },
  google_permission: {
    title: 'Gmail access is off',
    detail: 'Tyto can’t read or send without it',
    say: "You signed in, but Google didn't give me access to your email, so I can't read or send it. Tap the screen to try again and review the access Google requests.",
  },
  done: {
    title: 'You’re all set',
    detail: 'Say “Check my email” after the chime',
    say: "You're all set. I'll always wait for you after each email. When you need a break, say pause, or press and hold the screen, and I'll stop talking and listening until you tap.",
  },
};

const DONE_SAY_VOICEOVER =
  "You're all set. I'll always wait for you after each email. When you need a break, say pause, or double-tap with two fingers, and I'll stop talking and listening until you double-tap again.";

const RECONNECT_SAY =
  "You're signed out of Gmail. Tap the screen to sign in again, and review the access Google requests. If Google says Tyto hasn't been verified, its Advanced option lets you continue.";

const ACTION: Record<Step, string> = {
  welcome: 'to start setup',
  mic: 'to continue',
  mic_denied: 'to open Settings',
  google: 'to sign in with Google',
  signing_in: '',
  google_retry: 'to try again',
  google_permission: 'to try again',
  done: 'to continue',
};

export default function Onboarding(props: { reconnect: boolean; onDone: () => void }) {
  const { onDone } = props;
  // Fixed at mount: signing in flips the onboarded flag mid-flow.
  const [reconnect] = useState(props.reconnect);
  const [step, setStep] = useState<Step>(reconnect ? 'google' : 'welcome');
  const busy = useRef(false);
  const buttonRef = useRef<View>(null);
  const voiceOver = useScreenReader();
  const { width, height } = useWindowDimensions();
  const insets = insetsFor(width, height);
  const voiceOverRef = useRef(voiceOver);
  voiceOverRef.current = voiceOver;
  // Whether this step has been said. Coming back from a call, Settings or
  // Google's page says it again if not; otherwise there would be only silence.
  const narrated = useRef(false);
  const [replay, setReplay] = useState(0);
  const [textHeight, setTextHeight] = useState(0);
  const [room, setRoom] = useState(0);

  // Narrate each step as it appears, waiting for VoiceOver to finish reading
  // the control label/hint across different speaking speeds.
  useEffect(() => {
    focusForVoiceOver(buttonRef);
    const line = step === 'google' && reconnect ? RECONNECT_SAY
      : step === 'done' && voiceOverRef.current ? DONE_SAY_VOICEOVER
        : SCRIPT[step].say;
    narrated.current = !line;
    if (!line) return;
    let cancelled = false;
    letVoiceOverFinish({ spokenLabel: `${CONTINUE_LABEL}. ${CONTINUE_HINT}`, waitForAnnouncement: true }).then(async () => {
      if (cancelled || AppState.currentState !== 'active') return;
      const outcome = await speaker.speak(line);
      if (!cancelled && AppState.currentState === 'active') narrated.current = true;
      if (!cancelled && step === 'done' && outcome === 'done') onDone();
    });
    return () => { cancelled = true; };
  }, [step, reconnect, onDone, replay]);

  // Stop narration when backgrounded (phone call, Settings, OAuth sheet) and
  // restore VoiceOver focus on return. Advance automatically if mic permission
  // was granted in Settings.
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (s) => {
      if (s !== 'active') {
        speaker.stop();
        return;
      }
      focusForVoiceOver(buttonRef);
      if (step === 'mic_denied' && (await listener.hasPermission())) setStep('google');
      else if (!narrated.current && !busy.current) setReplay((n) => n + 1);
    });
    return () => sub.remove();
  }, [step]);

  const advance = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    cues.tap();
    speaker.stop();
    try {
      switch (step) {
        case 'welcome':
          setStep((await listener.hasPermission()) ? 'google' : 'mic');
          break;
        case 'mic':
          setStep((await listener.requestPermission()) ? 'google' : 'mic_denied');
          break;
        case 'mic_denied':
          if (await listener.hasPermission()) setStep('google');
          else Linking.openSettings();
          break;
        case 'google':
        case 'google_permission':
        case 'google_retry': {
          setStep('signing_in');
          const result = await signIn();
          if (result === 'ok') {
            await markOnboarded();
            cues.success();
            setStep('done');
          } else {
            setStep(result === 'no_permission' ? 'google_permission' : 'google_retry');
          }
          break;
        }
        case 'done':
          onDone();
          break;
      }
    } finally {
      busy.current = false;
    }
  }, [step, onDone]);

  const { title, detail } = SCRIPT[step];
  const busyNow = step === 'signing_in';
  const action = busyNow ? 'One moment' : `${voiceOver ? 'Double-tap' : 'Tap'} ${ACTION[step]}`;
  return (
    <Pressable
      ref={buttonRef}
      style={styles.root}
      onPress={advance}
      disabled={busyNow}
      accessible
      accessibilityRole={STARTS_AUDIO}
      // Never changes, so VoiceOver has no reason to talk over the narration.
      accessibilityLabel={CONTINUE_LABEL}
      accessibilityHint={CONTINUE_HINT}
      accessibilityState={{ disabled: busyNow, busy: busyNow }}
    >
      <Dust phase={busyNow ? 'thinking' : 'idle'} horizon={HORIZON} />
      {/* Scrolls only at the largest text sizes, where the words don't fit. */}
      <ScrollView
        style={styles.upper}
        contentContainerStyle={{ paddingTop: insets.top + space.edge, paddingHorizontal: space.edge }}
        onLayout={(e: LayoutChangeEvent) => setRoom(e.nativeEvent.layout.height)}
        onContentSizeChange={(_w, h) => setTextHeight(h)}
        scrollEnabled={textHeight > room + 1}
        showsVerticalScrollIndicator={false}
        bounces={false}
        accessible={false}
      >
        <Text style={[type.title, styles.ink]}>{title}</Text>
        <Text style={[type.caption, styles.inkSoft, styles.detail]}>{detail}</Text>
      </ScrollView>
      <View style={[styles.lower, { paddingBottom: insets.bottom + space.edge }]} accessible={false}>
        <View style={styles.actionPlate}>
          <Text style={[type.action, styles.ink, styles.center]}>{action}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper, justifyContent: 'space-between' },
  upper: { flex: 1 },
  detail: { marginTop: space.textGap },
  lower: { paddingHorizontal: space.edge },
  actionPlate: { backgroundColor: colors.paper, paddingVertical: 14, paddingHorizontal: 16 },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  center: { textAlign: 'center' },
});
