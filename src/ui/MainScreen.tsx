import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState, GestureResponderEvent, LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useStore } from '../lib/store';
import { conversation, sendSignal } from '../session';
import { spokenLineStore, wordBeatStore } from '../voice/speaker';
import { announceForVoiceOver, focusForVoiceOver, isVoiceOverEnabled, letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust, { DustSend, Tap } from './Dust';
import { insetsFor, planHorizon, receiptRing } from './layout';
import Recovery from './Recovery';
import { currentSentence, screenModel, STILL_SENDING_MS } from './screenModel';
import { colors, space, type } from './theme';
import { useAppActive, useReduceMotion, useScreenReader } from './useAccessibility';

// Never changes: a label that followed the state could make VoiceOver talk
// over Tyto, or into the open mic. The chime says when to speak.
const MAIN_LABEL = 'Tyto. Tap to talk';
const MAIN_HINT = 'Double-tap to start talking, interrupt Tyto, or finish speaking. Double-tap with two fingers to pause or resume.';
// How long the black field takes to grow after Gmail accepts.
const INK_MS = 420;
// How long a press counts as holding. Long enough for a slow or unsteady tap.
const HOLD_MS = 800;
// Also in VoiceOver's Actions rotor alongside standard visible buttons.
const MAIN_ACTIONS = [
  { name: 'activate' },
  { name: 'pause', label: 'Pause or resume' },
  { name: 'done', label: 'Done speaking' },
  { name: 'help', label: 'Help' },
];
// Two activations closer than this are one gesture.
const SAME_GESTURE_MS = 350;

// The whole screen is one control; Conversation decides what a tap does. The
// words above the dust say what is happening or just happened; the words in
// the lower field say what a touch does now.
export default function MainScreen({ autoStart }: { autoStart?: boolean }) {
  const conv = useStore(conversation.state);
  const send = useStore(sendSignal.store);
  const chunk = useStore(spokenLineStore);
  const beats = useStore(wordBeatStore);
  const voiceOver = useScreenReader();
  const reduceMotion = useReduceMotion();
  const appActive = useAppActive();
  const { width, height } = useWindowDimensions();
  const insets = insetsFor(width, height);

  const [graphics, setGraphics] = useState(true);
  const [recovery, setRecovery] = useState(false);
  const [tap, setTap] = useState<Tap>();
  const [textBottom, setTextBottom] = useState(0);
  const [actionTop, setActionTop] = useState(height);
  const [optionsHeight, setOptionsHeight] = useState(0);
  const [optionsShown, setOptionsShown] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [inkedId, setInkedId] = useState<number | null>(null);
  const buttonRef = useRef<View>(null);
  const fingerDown = useRef(false);
  const lastActivation = useRef(0);

  // Captions page by real sentences, following the words iOS has started.
  const chunkBase = useRef({ chunk: '', base: 0 });
  if (chunkBase.current.chunk !== chunk) chunkBase.current = { chunk, base: beats };
  const line = chunk ? currentSentence(chunk, beats - chunkBase.current.base) : '';

  // "Still sending" appears once, three seconds in; nothing else ticks.
  useEffect(() => {
    if (send?.status !== 'pending') return;
    const wait = Math.max(0, send.pendingSince + STILL_SENDING_MS - Date.now()) + 20;
    const t = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(t);
  }, [send?.id, send?.status, send?.pendingSince]);

  const model = screenModel({
    phase: conv.phase,
    micReady: conv.micReady,
    paused: conv.paused,
    task: conv.task,
    send,
    now: Math.max(now, Date.now()),
    voiceOver,
    line,
    heard: conv.heard,
  });

  // Whether this acceptance gets the full motion, decided once per attempt so
  // a re-render or remount can never play it again.
  const animated = graphics && !reduceMotion;
  const decided = useRef(new Map<number, boolean>());
  if (send?.status === 'accepted' && !decided.current.has(send.id)) {
    decided.current.set(send.id, animated && !sendSignal.hasPlayed(send.id));
  }
  const animateAccept = !!send && (decided.current.get(send.id) ?? false);
  useEffect(() => {
    if (send?.status !== 'accepted') return;
    sendSignal.markPlayed(send.id);
    if (!animateAccept) return;
    const t = setTimeout(() => setInkedId(send.id), INK_MS);
    return () => clearTimeout(t);
  }, [send?.id, send?.status, animateAccept]);
  const receipt = model.tone === 'receipt' && (!animateAccept || !animated || inkedId === send?.id);
  const inking = model.tone === 'receipt' && !receipt;

  const dustSend: DustSend | null = send
    ? {
        id: send.id,
        status: send.status === 'accepted' && model.outcome !== 'accepted' ? 'cleared' : send.status,
        animate: animated && (send.status !== 'accepted' || animateAccept),
      }
    : null;

  // The recovery choices appear only between touches, never under a finger.
  useEffect(() => {
    if (!model.options) setOptionsShown(false);
    else if (!fingerDown.current) setOptionsShown(true);
  }, [model.options, conv.phase]);

  useEffect(() => {
    let left = false;
    focusForVoiceOver(buttonRef);
    if (autoStart) {
      // With VoiceOver on, the first microphone waits for a deliberate
      // double-tap; it should never open while VoiceOver is still talking.
      isVoiceOverEnabled().then((on) => {
        if (on || left) return;
        letVoiceOverFinish({ spokenLabel: `${MAIN_LABEL}. ${MAIN_HINT}`, waitForAnnouncement: true }).then(() => {
          if (!left && AppState.currentState === 'active') conversation.start();
        });
      });
    }
    // Leaving the app (home, app switcher, phone call, Siri) turns the voice
    // and the microphone off and keeps the place. Returning
    // restores VoiceOver focus without opening the mic or replaying anything.
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') {
        conversation.pause({ quiet: true });
        sendSignal.quiet();
        if (s === 'background') {
          sendSignal.acknowledge();
          setRecovery(false);
        }
      } else focusForVoiceOver(buttonRef);
    });
    return () => {
      left = true;
      sub.remove();
      sendSignal.quiet();
      conversation.end();
    };
  }, [autoStart]);

  const onPressIn = (e: GestureResponderEvent) => {
    fingerDown.current = true;
    const at = e.nativeEvent.pageX / width;
    setTap((last) => ({ at, id: (last?.id ?? 0) + 1 }));
  };
  const onPressOut = () => {
    fingerDown.current = false;
    if (model.options) setOptionsShown(true);
  };
  // Touch and VoiceOver activation both arrive here, once per gesture.
  const activate = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    conversation.tap();
  };

  // Two-finger double-tap (VoiceOver), the Actions rotor, a hold, or the Stop/Pause/Resume button.
  const pauseOrResume = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    const pausing = conversation.active;
    conversation.togglePause();
    // Safe to speak: Tyto has just gone silent and the mic is off.
    if (pausing) announceForVoiceOver('Paused', 'state-paused').catch(() => {});
  };

  // Standard accessible Done button while listening/dictating (never sends).
  const finishListening = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    conversation.done?.();
  };

  // Standard accessible Help button (contextual, on request only).
  const askHelp = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    conversation.help?.();
  };

  const openOptions = useCallback(() => {
    // Recognition pauses while the choices own the screen and VoiceOver.
    conversation.pause({ quiet: true });
    sendSignal.quiet();
    setRecovery(true);
  }, []);
  const closeOptions = useCallback((command?: 'check sent' | 'read it back') => {
    setRecovery(false);
    if (command) conversation.perform(command);
    else requestAnimationFrame(() => focusForVoiceOver(buttonRef));
  }, []);

  const onText = (e: LayoutChangeEvent) => {
    const { y, height: h } = e.nativeEvent.layout;
    setTextBottom(Math.round(y + h));
  };
  const onAction = (e: LayoutChangeEvent) => setActionTop(Math.round(e.nativeEvent.layout.y));
  const onOptions = (e: LayoutChangeEvent) => setOptionsHeight(Math.round(e.nativeEvent.layout.height));

  const optionsGap = optionsShown ? optionsHeight + 16 : 0;
  const plan = planHorizon({ width, height, textBottom, actionTop: actionTop - optionsGap, gap: space.horizonGap });
  const ring = receiptRing(width, height, plan.y);
  const onInk = receipt;
  const private_ = !appActive;

  if (recovery) {
    return (
      <Recovery
        draftKept={conv.task.kind === 'draft'}
        recipient={send?.recipient || conv.task.draft?.toName || ''}
        insets={insets}
        onChoose={closeOptions}
      />
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar style={onInk ? 'light' : 'dark'} />
      {plan.mode !== 'none' && (
        <Dust
          phase={model.dust}
          horizon={plan.horizon}
          tap={tap}
          send={dustSend}
          quiet={plan.mode === 'quiet'}
          onUnavailable={() => setGraphics(false)}
        />
      )}
      {receipt && (
        <View
          pointerEvents="none"
          style={[styles.ring, { left: ring.left, top: ring.top, width: ring.size, height: ring.size, borderRadius: ring.radius, borderWidth: ring.border }]}
        />
      )}
      <Pressable
        ref={buttonRef}
        style={styles.fill}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        onPress={activate}
        // At rest a long press is just a slow tap, so it still starts Tyto.
        onLongPress={() => (conversation.active ? pauseOrResume() : activate())}
        delayLongPress={HOLD_MS}
        onMagicTap={pauseOrResume}
        accessibilityActions={MAIN_ACTIONS}
        onAccessibilityAction={(e) => {
          const action = e.nativeEvent.actionName;
          if (action === 'pause') pauseOrResume();
          else if (action === 'done') finishListening();
          else if (action === 'help') askHelp();
          else activate();
        }}
        accessible
        accessibilityRole={STARTS_AUDIO}
        accessibilityLabel={MAIN_LABEL}
        accessibilityHint={MAIN_HINT}
      >
        <ScrollView
          style={[styles.upper, { marginBottom: optionsGap }]}
          contentContainerStyle={{ paddingTop: insets.top + space.edge, paddingHorizontal: space.edge }}
          showsVerticalScrollIndicator={false}
          // Only when the words don't fit; otherwise a drag would eat a tap.
          scrollEnabled={textBottom > actionTop - optionsGap}
          bounces={false}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <View onLayout={onText} style={[styles.textBlock, inking && styles.hidden]}>
            {private_ ? (
              <Text style={[type.title, onInk ? styles.onInk : styles.ink]}>Tyto</Text>
            ) : (
              <>
                <Text style={[type.title, onInk ? styles.onInk : styles.ink]}>{model.heading}</Text>
                {!!model.detail && (
                  <Text style={[type.caption, onInk ? styles.onInkSoft : styles.inkSoft, styles.detail]}>{model.detail}</Text>
                )}
                {!!model.caption && <Text style={[type.caption, onInk ? styles.onInk : styles.ink, styles.caption]}>{model.caption}</Text>}
              </>
            )}
          </View>
        </ScrollView>
        <View
          style={[styles.lower, { paddingBottom: insets.bottom + 76 }]}
          onLayout={onAction}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <View style={styles.actionPlate}>
            {!!model.state && <Text style={[type.state, styles.inkSoft, styles.center]}>{model.state}</Text>}
            <Text style={[type.action, styles.ink, styles.center]}>{model.action}</Text>
          </View>
        </View>
      </Pressable>
      {!private_ && model.outcome !== 'pending' && (
        <View style={[styles.controls, { paddingBottom: insets.bottom + 12 }]}>
          {conv.phase === 'listening' && (
            <Pressable
              onPress={finishListening}
              style={({ pressed }) => [styles.controlButton, pressed && styles.controlButtonPressed]}
              accessibilityRole="button"
              accessibilityLabel="Done"
              accessibilityHint="Finishes speaking and reviews your input without sending."
            >
              {({ pressed }) => <Text style={[type.state, pressed ? styles.onInk : styles.ink, styles.center]}>Done</Text>}
            </Pressable>
          )}
          {(conv.phase === 'speaking' || conv.phase === 'listening' || conv.phase === 'thinking' || conv.paused) && (
            <Pressable
              onPress={pauseOrResume}
              style={({ pressed }) => [styles.controlButton, pressed && styles.controlButtonPressed]}
              accessibilityRole="button"
              accessibilityLabel={conv.phase === 'speaking' ? 'Stop' : conv.paused ? 'Resume' : 'Pause'}
              accessibilityHint={
                conv.paused
                  ? 'Resumes Tyto where you left off.'
                  : 'Stops Tyto and turns off the microphone.'
              }
            >
              {({ pressed }) => (
                <Text style={[type.state, pressed ? styles.onInk : styles.ink, styles.center]}>
                  {conv.phase === 'speaking' ? 'Stop' : conv.paused ? 'Resume' : 'Pause'}
                </Text>
              )}
            </Pressable>
          )}
          <Pressable
            onPress={askHelp}
            style={({ pressed }) => [styles.controlButton, pressed && styles.controlButtonPressed]}
            accessibilityRole="button"
            accessibilityLabel="Help"
            accessibilityHint="Explains what you can say right now."
          >
            {({ pressed }) => <Text style={[type.state, pressed ? styles.onInk : styles.ink, styles.center]}>Help</Text>}
          </Pressable>
        </View>
      )}
      {optionsShown && !private_ && (
        <Pressable
          onLayout={onOptions}
          onPress={openOptions}
          style={({ pressed }) => [styles.options, { bottom: height - actionTop + 12 }, pressed && styles.optionsPressed]}
          accessibilityRole="button"
          accessibilityLabel="Options"
          accessibilityHint="Shows Check sent and Read draft. Listening pauses while they are open."
        >
          {({ pressed }) => <Text style={[type.action, pressed ? styles.onInk : styles.ink, styles.center]}>Options</Text>}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  fill: { ...StyleSheet.absoluteFillObject },
  ring: { position: 'absolute', borderColor: colors.ink, backgroundColor: 'transparent' },
  upper: { flex: 1 },
  textBlock: { paddingBottom: 4 },
  hidden: { opacity: 0 },
  detail: { marginTop: space.textGap },
  caption: { marginTop: 16 },
  ink: { color: colors.ink },
  inkSoft: { color: colors.inkSoft },
  onInk: { color: colors.paper },
  onInkSoft: { color: colors.paperSoft },
  center: { textAlign: 'center' },
  lower: { paddingHorizontal: space.edge, paddingTop: 12 },
  // Opaque and untextured: grains never pass behind the instruction.
  actionPlate: { backgroundColor: colors.paper, paddingVertical: 14, paddingHorizontal: 16, gap: 2, alignSelf: 'stretch' },
  options: {
    position: 'absolute',
    left: space.edge,
    right: space.edge,
    minHeight: 64,
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderWidth: 2,
    borderColor: colors.rule,
    borderRadius: 32,
    backgroundColor: colors.paper,
  },
  optionsPressed: { backgroundColor: colors.ink },
  controls: {
    position: 'absolute',
    left: space.edge,
    right: space.edge,
    bottom: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
  },
  controlButton: {
    flex: 1,
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1.5,
    borderColor: colors.rule,
    borderRadius: 24,
    backgroundColor: colors.paper,
  },
  controlButtonPressed: { backgroundColor: colors.ink },
});
