import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState, GestureResponderEvent, LayoutChangeEvent, Linking, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { signIn } from '../auth/google';
import { markOnboarded } from '../lib/onboarding';
import { cues } from '../voice/cues';
import { listener } from '../voice/listener';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver, isVoiceOverEnabled, letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust, { Tap } from './Dust';
import FitOrScroll from './FitOrScroll';
import HomeBar from './HomeBar';
import { homeBarMetrics, insetsFor, planHorizon } from './layout';
import { magicTap } from './magicTap';
import { colors, space, type } from './theme';
import { useReduceMotion, useScreenReader } from './useAccessibility';

type Step =
  | 'welcome'
  | 'mic'
  | 'mic_denied'
  | 'google'
  | 'signing_in'
  | 'google_retry'
  | 'google_closed'
  | 'google_permission'
  | 'done';

interface StepCopy {
  stepNumber?: number;
  title: string;
  subtitle: string;
  disclosure?: string;
  say: (gesture: 'Tap' | 'Double-tap') => string;
  action: string;
  hintAction: string;
}

const GOOGLE_DISCLOSURE = 'Google verification is pending. Review permissions and decide freely.';

// Concise, direct copy for each step. Speaks clearly prior to each system prompt
// (microphone & speech recognition, Google sign-in, and the listening chime),
// while preserving the pending verification disclosure and free user choice.
const SCRIPT: Record<Step, StepCopy> = {
  welcome: {
    stepNumber: 1,
    title: "Hi, I'm Tyto.",
    subtitle: 'Your inbox, by voice.',
    say: (g) => `Hi, I'm Tyto. I can read and reply to your emails by voice. ${g} to get started.`,
    action: 'Get started',
    hintAction: 'to get started',
  },
  mic: {
    stepNumber: 2,
    title: "Let's hear you.",
    subtitle: 'Uses Apple speech recognition.',
    say: (g) => `I need to hear you. Tyto uses Apple speech recognition, which may process your voice on Apple's servers. Please allow microphone and speech recognition when your iPhone asks. ${g} to continue.`,
    action: 'Continue',
    hintAction: 'to continue',
  },
  mic_denied: {
    title: 'Microphone is off.',
    subtitle: 'Turn on Microphone and Speech Recognition for Tyto in Settings.',
    say: (g) => `I can't hear you yet. Microphone or speech recognition is off. ${g} to open Settings, turn both on for Tyto, then come back.`,
    action: 'Open Settings',
    hintAction: 'to open Settings',
  },
  google: {
    stepNumber: 3,
    title: 'Connect your Gmail.',
    subtitle: 'You control your email.',
    disclosure: GOOGLE_DISCLOSURE,
    say: (g) => `Now let's connect your Gmail so I can read and send emails when you ask. ${GOOGLE_DISCLOSURE} ${g} to connect Gmail.`,
    action: 'Connect Gmail',
    hintAction: 'to connect Gmail',
  },
  signing_in: {
    title: 'Signing in.',
    subtitle: 'Finish in the Google window.',
    say: () => '',
    action: 'One moment',
    hintAction: '',
  },
  google_retry: {
    title: 'Sign-in didn’t finish.',
    subtitle: 'Nothing was connected. Check your internet connection.',
    say: (g) => `Sign-in didn't finish, so nothing was connected. Check that you're online. ${g} to try again.`,
    action: 'Try again',
    hintAction: 'to try again',
  },
  // Google's page was closed or turned them away, which is not their
  // connection: most often it is the unverified warning, or a blocked account.
  google_closed: {
    title: 'Sign-in didn’t finish.',
    subtitle: 'Nothing was connected.',
    say: (g) => `Google's page closed before sign-in finished, so nothing was connected. If Google warned that it hasn't verified Tyto, you can decide whether to go on: the way past is under Advanced. If Google said access is blocked, try a different account. ${g} to try again.`,
    action: 'Try again',
    hintAction: 'to try again',
  },
  google_permission: {
    title: 'Gmail access is off.',
    subtitle: 'On Google’s page, tick the Gmail box.',
    say: (g) => `You signed in, but Gmail access wasn't granted. ${g} to try again, then tick the Gmail box on Google's page.`,
    action: 'Try again',
    hintAction: 'to try again',
  },
  done: {
    stepNumber: 4,
    title: "You're ready.",
    subtitle: 'Try saying “Check my email.”',
    // Tyto's own first words follow at once, with the first thing to try.
    say: () => "You're all set. I'll read your email out and write your replies.",
    action: '',
    hintAction: '',
  },
};

const RECONNECT_SUBTITLE = "You're signed out of Gmail.";
const reconnectSay = (g: 'Tap' | 'Double-tap') =>
  `You're signed out of Gmail. Connect your Gmail so I can read and send emails when you ask. ${GOOGLE_DISCLOSURE} ${g} to connect Gmail.`;

// Two activations closer than this are one gesture, as on the main screen.
const SAME_GESTURE_MS = 350;
// A step's label and hint can take this long under VoiceOver.
const LABEL_WAIT_MS = 8000;

// 'unknown' (before the first iOS AppState event on cold launch) is on screen.
const isOnScreen = () => AppState.currentState !== 'inactive' && AppState.currentState !== 'background';

// Short step + action label for VoiceOver so VoiceOver communicates where you
// are and what activating does, without repeating Tyto's spoken sentence.
function accessibilityFor(step: Step, reconnect: boolean): { label: string; hint: string } {
  const copy = SCRIPT[step];
  const stepPrefix = !reconnect && copy.stepNumber ? `Step ${copy.stepNumber} of 4.` : '';
  if (step === 'done') {
    return {
      label: [stepPrefix, copy.title].filter(Boolean).join(' '),
      hint: '',
    };
  }
  if (step === 'signing_in') {
    return { label: `${copy.title} ${copy.subtitle}`, hint: '' };
  }
  const action = copy.action ? `${copy.action}.` : '';
  // Where the title and button alone don't say what to do, the label carries
  // the line shown under the title, so touching it again is enough.
  const detail = step === 'mic_denied' || step === 'google_permission' ? copy.subtitle
    : step === 'google' && reconnect ? RECONNECT_SUBTITLE : '';
  const parts = [stepPrefix, copy.title, detail, action].filter(Boolean);
  const hint = copy.hintAction ? `Double-tap anywhere ${copy.hintAction}.` : '';
  return { label: parts.join(' '), hint };
}

const NO_STRETCH = { top: 0, bottom: 0, left: 0, right: 0 };

export default function Onboarding(props: { reconnect: boolean; onDone: (opts?: { autoStart?: boolean }) => void }) {
  const { onDone } = props;
  // Fixed at mount: signing in flips the onboarded flag mid-flow.
  const [reconnect] = useState(props.reconnect);
  const [step, setStep] = useState<Step>(reconnect ? 'google' : 'welcome');
  const busy = useRef(false);
  const speaking = useRef(false);
  const finished = useRef(false);
  const lastActivation = useRef(0);
  const sentToSettings = useRef(false);
  const hushed = useRef(false);
  const buttonRef = useRef<View>(null);
  const voiceOver = useScreenReader();
  const reduceMotion = useReduceMotion();
  const { width, height } = useWindowDimensions();
  const insets = insetsFor(width, height);
  const homeMetrics = homeBarMetrics(width, height);
  // Whether this step has been spoken. Coming back from a call, Settings or
  // Google's page speaks it again if not; otherwise there would be only silence.
  const narrated = useRef(false);
  const [replay, setReplay] = useState(0);
  const [tap, setTap] = useState<Tap>();
  const [mainHeight, setMainHeight] = useState(Math.max(320, height - homeMetrics.totalHeight));
  const [textHeight, setTextHeight] = useState(0);
  const [room, setRoom] = useState(0);
  const [textBottom, setTextBottom] = useState(0);
  const [actionTop, setActionTop] = useState(Math.max(320, height - homeMetrics.totalHeight));

  const finish = useCallback((opts?: { autoStart?: boolean }) => {
    if (finished.current) return;
    finished.current = true;
    onDone(opts);
  }, [onDone]);

  // Stop any onboarding speech if unmounted cleanly.
  useEffect(() => () => speaker.stop(), []);

  // Narrate every step as it appears, waiting for VoiceOver to finish reading
  // the concise step/action label first so the two voices never collide.
  useEffect(() => {
    focusForVoiceOver(buttonRef);
    const hasSpeech = step !== 'signing_in';
    narrated.current = !hasSpeech;
    hushed.current = false;
    if (!hasSpeech) return;
    let cancelled = false;
    const a11y = accessibilityFor(step, reconnect);
    const spokenLabel = [a11y.label, a11y.hint].filter(Boolean).join(' ');

    (async () => {
      const voOn = await isVoiceOverEnabled();
      if (cancelled || !isOnScreen()) return;
      if (voOn) {
        await letVoiceOverFinish({ spokenLabel, waitForAnnouncement: true, maxMs: LABEL_WAIT_MS });
        if (cancelled || hushed.current || !isOnScreen()) return;
      }
      const gesture = voOn ? 'Double-tap' : 'Tap';
      const line = step === 'google' && reconnect ? reconnectSay(gesture) : SCRIPT[step].say(gesture);
      speaking.current = true;
      let outcome = 'failed';
      try {
        outcome = await speaker.speak(line);
      } finally {
        speaking.current = false;
      }
      if (!cancelled && isOnScreen()) narrated.current = true;
      // Move on unless the voice was cut off. iOS sometimes can't confirm a
      // line finished, and nothing on this last screen says what to do next.
      const cutOff = outcome === 'stopped' || outcome === 'cancelled' || outcome === 'interrupted';
      if (!cancelled && isOnScreen() && step === 'done' && !cutOff) finish();
    })();

    return () => {
      cancelled = true;
    };
  }, [step, reconnect, finish, replay]);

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
      if (step === 'mic_denied') {
        if (await listener.hasPermission()) {
          setStep('google');
          return;
        }
        // Back from Settings with it still off: say again what to do.
        if (sentToSettings.current) {
          sentToSettings.current = false;
          narrated.current = false;
        }
      }
      if (!narrated.current && !speaking.current && !busy.current) setReplay((n) => n + 1);
    });
    return () => sub.remove();
  }, [step]);

  const onPressIn = (e: GestureResponderEvent) => {
    if (reduceMotion || typeof e?.nativeEvent?.pageX !== 'number' || width <= 0) return;
    const at = e.nativeEvent.pageX / width;
    setTap((last) => ({ at, id: (last?.id ?? 0) + 1 }));
  };

  const advance = useCallback(async () => {
    const now = Date.now();
    if (busy.current || now - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = now;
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
          // Asking again shows nothing once iOS has both answers. If speech was
          // refused first, the microphone was never asked about and Settings has
          // no switch for it, so this is the only way to get the question.
          if (await listener.requestPermission()) setStep('google');
          else {
            sentToSettings.current = true;
            Linking.openSettings();
          }
          break;
        case 'google':
        case 'google_permission':
        case 'google_retry':
        case 'google_closed': {
          setStep('signing_in');
          const result = await signIn();
          if (result === 'ok') {
            await markOnboarded();
            cues.success();
            setStep('done');
          } else {
            setStep(result === 'no_permission' ? 'google_permission' : result === 'cancelled' ? 'google_closed' : 'google_retry');
          }
          break;
        }
        case 'done':
          finish();
          break;
      }
    } finally {
      busy.current = false;
    }
  }, [step, finish]);

  // During incomplete setup, Home safely returns to the start of setup without
  // bypassing required permissions or Gmail authentication. Once setup is
  // complete (on 'done'), Home lands directly on the neutral silent Home screen.
  const handleHome = useCallback(() => {
    if (step === 'signing_in') return;
    cues.home();
    speaker.stop();
    if (step === 'done') {
      finish({ autoStart: false });
      return;
    }
    const startStep: Step = reconnect ? 'google' : 'welcome';
    if (step !== startStep) {
      setStep(startStep);
    } else {
      narrated.current = false;
      setReplay((n) => n + 1);
    }
  }, [step, reconnect, finish]);

  // VoiceOver's two-finger scrub and double-tap stop Tyto talking. They never
  // move on, go back or finish.
  const hush = () => {
    hushed.current = true;
    narrated.current = true;
    speaker.stop();
  };

  const copy = SCRIPT[step];
  const subtitle = step === 'google' && reconnect ? RECONNECT_SUBTITLE : copy.subtitle;
  const busyNow = step === 'signing_in';
  const showAction = !!copy.action;
  const gestureHint = !busyNow && showAction ? `${voiceOver ? 'Double-tap' : 'Tap'} anywhere` : '';
  const a11y = accessibilityFor(step, reconnect);

  const onMainLayout = (e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0) setMainHeight(h);
  };
  const onText = (e: LayoutChangeEvent) => {
    const { y, height: h } = e.nativeEvent.layout;
    setTextBottom(Math.round(y + h));
  };
  const onAction = (e: LayoutChangeEvent) => setActionTop(Math.round(e.nativeEvent.layout.y));

  const effectiveActionTop = showAction ? actionTop : mainHeight - space.edge;
  const plan = planHorizon({ width, height: mainHeight, textBottom, actionTop: effectiveActionTop, gap: space.horizonGap });

  return (
    <View style={styles.root} onAccessibilityEscape={hush} {...magicTap(hush)}>
      <View style={styles.main} onLayout={onMainLayout}>
        <Pressable
          ref={buttonRef}
          style={styles.surface}
          pressRetentionOffset={NO_STRETCH}
          onPressIn={onPressIn}
          onPress={advance}
          disabled={busyNow}
          accessible
          accessibilityRole={STARTS_AUDIO}
          accessibilityLabel={a11y.label}
          accessibilityHint={a11y.hint || undefined}
          accessibilityState={{ disabled: busyNow, busy: busyNow }}
        >
          {plan.mode !== 'none' && (
            <Dust
              phase={busyNow ? 'thinking' : 'idle'}
              horizon={plan.horizon}
              tap={reduceMotion ? undefined : tap}
              quiet={reduceMotion || plan.mode === 'quiet'}
            />
          )}
          {/* Scrolls only at the largest Dynamic Type sizes, where the words don't fit. */}
          <ScrollView
            style={styles.upper}
            contentContainerStyle={{ paddingTop: insets.top + space.edge, paddingHorizontal: space.edge }}
            onLayout={(e: LayoutChangeEvent) => setRoom(e.nativeEvent.layout.height)}
            onContentSizeChange={(_w, h) => setTextHeight(h)}
            scrollEnabled={textHeight > room + 1}
            showsVerticalScrollIndicator={false}
            bounces={false}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <View onLayout={onText} style={styles.textBlock}>
              <Text style={[type.title, styles.ink]}>{copy.title}</Text>
              <Text style={[type.caption, styles.inkSoft, styles.detail]}>{subtitle}</Text>
              {!!copy.disclosure && (
                <Text style={[type.state, styles.inkSoft, styles.disclosure]}>{copy.disclosure}</Text>
              )}
            </View>
          </ScrollView>
          {showAction && (
            <View
              style={[styles.lower, { paddingBottom: space.edge }]}
              onLayout={onAction}
              accessible={false}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <FitOrScroll>
                <View style={styles.actionPlate}>
                  <Text style={[type.action, styles.ink, styles.center]}>{copy.action}</Text>
                  {!!gestureHint && (
                    <Text style={[type.state, styles.inkSoft, styles.center]}>{gestureHint}</Text>
                  )}
                </View>
              </FitOrScroll>
            </View>
          )}
        </Pressable>
      </View>
      <HomeBar
        onPress={handleHome}
        disabled={busyNow}
        accessibilityHint={
          step === 'done'
            ? 'Saves your draft and returns to the home screen.'
            : 'Returns to the start of setup.'
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  main: { flex: 1, overflow: 'hidden' },
  surface: { flex: 1, justifyContent: 'space-between' },
  upper: { flex: 1 },
  textBlock: { paddingBottom: 4 },
  detail: { marginTop: space.textGap },
  disclosure: { marginTop: 16, fontWeight: '400' },
  // The words above keep at least this much room at large text sizes.
  lower: { paddingHorizontal: space.edge, maxHeight: '60%' },
  actionPlate: { backgroundColor: colors.paper, paddingVertical: 14, paddingHorizontal: 16, gap: 2 },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  center: { textAlign: 'center' },
});
