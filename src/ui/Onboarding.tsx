import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { signIn } from '../auth/google';
import { markOnboarded } from '../lib/onboarding';
import { cues } from '../voice/cues';
import { listener } from '../voice/listener';
import { speaker } from '../voice/speaker';
import { letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust from './Dust';
import { colors } from './theme';

type Step = 'welcome' | 'mic' | 'mic_denied' | 'google' | 'signing_in' | 'google_retry' | 'google_permission' | 'done';

const SCRIPT: Record<Step, { title: string; say: string }> = {
  welcome: {
    title: 'Welcome to Tyto',
    say: 'Welcome to Tyto. I read your Gmail out loud, and I write and send emails for you, all by voice. Setup takes about a minute. Tap anywhere on the screen to start.',
  },
  mic: {
    title: 'Microphone',
    say: 'First, I need to be able to hear you. Tap the screen, and when your iPhone asks, allow the microphone and speech recognition.',
  },
  mic_denied: {
    title: 'Microphone is off',
    say: "I can't work without the microphone. Tap the screen to open Settings, turn on Microphone and Speech Recognition for Tyto, then come back here.",
  },
  google: {
    title: 'Connect Gmail',
    say: "Now let's connect your Gmail. Tap the screen and a Google sign-in page will open. Because Tyto is a small independent app, Google will warn you that it hasn't verified it. To continue, choose Advanced, then Go to Tyto. If Google shows checkboxes, tick all of them, then choose Continue. I only read and send email when you ask me to.",
  },
  signing_in: { title: 'Signing in…', say: '' },
  google_retry: {
    title: 'Sign-in didn’t finish',
    say: "Sign-in didn't finish. Tap the screen to try again.",
  },
  google_permission: {
    title: 'Gmail access is off',
    say: "You signed in, but Google didn't give me access to your email. Tap the screen to try again. This time, when Google shows checkboxes, tick all of them before you choose Continue.",
  },
  done: {
    title: 'You’re all set',
    say: "You're all set.",
  },
};

const RECONNECT_SAY =
  "You're signed out of Gmail. Tap the screen to sign in again. Google will warn that Tyto isn't verified; choose Advanced, then Go to Tyto. If Google shows checkboxes, tick all of them.";

export default function Onboarding(props: { reconnect: boolean; onDone: () => void }) {
  const { onDone } = props;
  // Fixed at mount: signing in flips the onboarded flag mid-flow.
  const [reconnect] = useState(props.reconnect);
  const [step, setStep] = useState<Step>(reconnect ? 'google' : 'welcome');
  const busy = useRef(false);

  // Narrate each step as it appears.
  useEffect(() => {
    const line = step === 'google' && reconnect ? RECONNECT_SAY : SCRIPT[step].say;
    if (!line) return;
    let cancelled = false;
    letVoiceOverFinish().then(async () => {
      if (cancelled) return;
      const outcome = await speaker.speak(line);
      if (!cancelled && step === 'done' && outcome === 'done') onDone();
    });
    return () => { cancelled = true; };
  }, [step, reconnect, onDone]);

  // Coming back from Settings with the mic now allowed.
  useEffect(() => {
    if (step !== 'mic_denied') return;
    const sub = AppState.addEventListener('change', async (s) => {
      if (s === 'active' && (await listener.hasPermission())) setStep('google');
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

  const { title } = SCRIPT[step];
  return (
    <Pressable
      style={styles.root}
      onPress={advance}
      disabled={step === 'signing_in'}
      accessible
      accessibilityRole={STARTS_AUDIO}
      // Never changes, so VoiceOver has no reason to talk over the narration.
      accessibilityLabel="Tyto. Tap to continue"
    >
      <Dust phase={step === 'signing_in' ? 'thinking' : 'idle'} horizon={0.4} />
      <View style={styles.text} accessible={false}>
        <Text style={styles.title}>{title}</Text>
        {step !== 'signing_in' && <Text style={styles.hint}>Tap anywhere to continue</Text>}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, justifyContent: 'flex-end', paddingHorizontal: 28, paddingBottom: 96 },
  text: { alignItems: 'center', gap: 12 },
  title: { color: colors.text, fontSize: 34, fontWeight: '700', textAlign: 'center' },
  hint: { color: colors.dim, fontSize: 19, textAlign: 'center' },
});
