import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState, GestureResponderEvent, LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { errorTag } from '../lib/errorTag';
import { useStore } from '../lib/store';
import { closeSettings, openSettings, settingsStore } from '../settingsScreen';
import { conversation, sendSignal } from '../session';
import { SCREEN } from '../voice/screenWords';
import { spokenLineStore, wordBeatStore } from '../voice/speaker';
import { announceForVoiceOver, focusForVoiceOver, letVoiceOverFinish, STARTS_AUDIO } from '../voice/voiceover';
import Dust, { DustSend, Tap } from './Dust';
import FitOrScroll from './FitOrScroll';
import HomeBar, { HomeHint } from './HomeBar';
import { homeWords } from './homeWords';
import { homeBarMetrics, insetsFor, planHorizon, receiptRing } from './layout';
import { magicTap } from './magicTap';
import Recovery from './Recovery';
import Settings from './Settings';
import VoicePicker from './VoicePicker';
import { currentSentence, screenModel, STILL_SENDING_MS } from './screenModel';
import { colors, space, type } from './theme';
import { useAppActive, useReduceMotion, useScreenReader } from './useAccessibility';

// Never changes: a label that followed the state could make VoiceOver talk
// over Tyto, or into the open mic. The chime says when to speak.
const MAIN_LABEL = SCREEN.mainLabel;
// Under VoiceOver a single tap only reads the label; someone still learning
// VoiceOver would tap once and wait. Fixed per session, like the label above.
const MAIN_LABEL_VOICEOVER = SCREEN.mainLabelVoiceOver;
// Short, because Tyto waits for VoiceOver to read it before starting.
// The label already says "talk", so the hint doesn't repeat it.
const MAIN_HINT = SCREEN.mainHint;
const HINT_WAIT_MS = 6000;
// How long the black field takes to grow after Gmail accepts.
const INK_MS = 420;
// How long a press counts as holding. Long enough for a slow or unsteady tap.
const HOLD_MS = 800;
// VoiceOver's Actions rotor. The new architecture reads `name` aloud and
// ignores `label`, so both are the spoken words.
const ACTION = {
  pause: 'Pause or resume',
  done: 'Done speaking',
  help: 'Help',
  voice: 'Choose voice',
};
// Then the way out without speaking: the same as the Home bar, under whichever
// name is true at the time.
const named = (words: string) => ({ name: words, label: words });
const MAIN_ACTIONS = Object.values(ACTION).map(named);
// Two activations closer than this are one gesture.
const SAME_GESTURE_MS = 350;
const NO_STRETCH = { top: 0, bottom: 0, left: 0, right: 0 };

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
  const homeMetrics = homeBarMetrics(width, height);
  const settings = useStore(settingsStore);

  const [graphics, setGraphics] = useState(true);
  const [recovery, setRecovery] = useState(false);
  const [voicePicker, setVoicePicker] = useState(false);
  const [tap, setTap] = useState<Tap>();
  const [mainHeight, setMainHeight] = useState(Math.max(320, height - homeMetrics.totalHeight));
  const [textBottom, setTextBottom] = useState(0);
  const [actionTop, setActionTop] = useState(Math.max(320, height - homeMetrics.totalHeight));
  const [optionsHeight, setOptionsHeight] = useState(0);
  const [optionsShown, setOptionsShown] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [inkedId, setInkedId] = useState<number | null>(null);
  const [settingsHeight, setSettingsHeight] = useState(64);
  const buttonRef = useRef<View>(null);
  const settingsRef = useRef<View>(null);
  // Who opened Settings, to put VoiceOver back where it came from.
  const settingsBy = useRef<'button' | 'voice' | null>(null);
  const leftByHome = useRef(false);
  const fingerDown = useRef(false);
  const lastActivation = useRef(0);
  // Bumped by anything the user does, so that something still waiting for
  // VoiceOver can't start Tyto behind their back.
  const waiting = useRef(0);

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
    focusForVoiceOver(buttonRef);
    // Wait for VoiceOver to finish reading the focused control before
    // starting so the chime and microphone never overlap system speech.
    if (autoStart) {
      afterVoiceOver({ spokenLabel: `${MAIN_LABEL}. ${MAIN_HINT}`, maxMs: HINT_WAIT_MS }, () => conversation.start());
    }
    // Leaving the app (home, app switcher, phone call, Siri) turns the voice
    // and the microphone off and keeps the place. Returning
    // restores VoiceOver focus without opening the mic or replaying anything.
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') {
        conversation.pause({ quiet: true });
        sendSignal.quiet();
        if (s === 'background') {
          waiting.current++;
          sendSignal.acknowledge();
          setRecovery(false);
          leftByHome.current = true;
          closeSettings();
        }
      } else focusForVoiceOver(buttonRef);
    });
    return () => {
      waiting.current++;
      sub.remove();
      sendSignal.quiet();
      conversation.end();
      // Signed out or erased: Settings mustn't be waiting for the next account.
      closeSettings();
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
  const afterVoiceOver = (opts: { spokenLabel: string; maxMs?: number }, start: () => void) => {
    const mine = ++waiting.current;
    letVoiceOverFinish({ ...opts, waitForAnnouncement: true }).then(() => {
      const onScreen = AppState.currentState !== 'inactive' && AppState.currentState !== 'background';
      if (mine === waiting.current && onScreen) start();
    });
  };

  // Touch and VoiceOver activation both arrive here, once per gesture.
  const activate = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    waiting.current++;
    conversation.tap();
  };

  // Two-finger double-tap (VoiceOver), the Actions rotor, a hold, or the Stop/Pause/Resume button.
  const pauseOrResume = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    waiting.current++;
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
    waiting.current++;
    conversation.done?.();
  };

  // Standard accessible Help button (contextual, on request only).
  const askHelp = () => {
    const t = Date.now();
    if (t - lastActivation.current < SAME_GESTURE_MS) return;
    lastActivation.current = t;
    waiting.current++;
    conversation.help?.();
  };

  const openOptions = useCallback(() => {
    waiting.current++;
    // Recognition pauses while the choices own the screen and VoiceOver.
    conversation.pause({ quiet: true });
    sendSignal.quiet();
    setRecovery(true);
  }, []);
  const closeOptions = useCallback((command?: 'check sent' | 'read it back') => {
    setRecovery(false);
    if (command && !voiceOver) {
      conversation.perform(command);
      return;
    }
    requestAnimationFrame(() => {
      focusForVoiceOver(buttonRef);
      // VoiceOver reads the control it lands on; Tyto answers after it.
      if (command) afterVoiceOver({ spokenLabel: `${MAIN_LABEL_VOICEOVER}. ${MAIN_HINT}`, maxMs: HINT_WAIT_MS }, () => conversation.perform(command));
    });
  }, [voiceOver]);

  const openVoices = useCallback(() => {
    // Like Options: the list owns the screen and VoiceOver; listening pauses.
    waiting.current++;
    conversation.pause({ quiet: true });
    setVoicePicker(true);
  }, []);
  const closeVoices = useCallback(() => {
    setVoicePicker(false);
    requestAnimationFrame(() => focusForVoiceOver(buttonRef));
  }, []);

  const openFromButton = () => {
    waiting.current++;
    // Pausing keeps everything and ends any send review, so nothing said before
    // can be approved by what happens after leaving Settings.
    conversation.pause({ quiet: true });
    sendSignal.quiet();
    openSettings('button');
  };

  // One place for every way out: Done, the scrub, Home and "close settings".
  useEffect(() => {
    if (settings.open) {
      settingsBy.current = settings.by;
      waiting.current++;
      setRecovery(false);
      setVoicePicker(false);
      return;
    }
    const by = settingsBy.current;
    if (!by) return;
    settingsBy.current = null;
    const toMain = leftByHome.current || by === 'voice';
    leftByHome.current = false;
    // While Tyto is talking or listening, moving focus would talk over it.
    if (!conversation.active) requestAnimationFrame(() => focusForVoiceOver(toMain ? buttonRef : settingsRef));
  }, [settings.open, settings.by]);

  const goHome = useCallback(() => {
    waiting.current++;
    setRecovery(false);
    setVoicePicker(false);
    leftByHome.current = settingsStore.get().open;
    closeSettings();
    sendSignal.acknowledge();
    conversation.goHome().catch((e) => console.warn('[home]', errorTag(e)));
  }, []);

  const onMainLayout = (e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0) setMainHeight(h);
  };
  const onText = (e: LayoutChangeEvent) => {
    const { y, height: h } = e.nativeEvent.layout;
    setTextBottom(Math.round(y + h));
  };
  const onAction = (e: LayoutChangeEvent) => setActionTop(Math.round(e.nativeEvent.layout.y));
  const onOptions = (e: LayoutChangeEvent) => setOptionsHeight(Math.round(e.nativeEvent.layout.height));

  const optionsGap = optionsShown ? optionsHeight + 16 : 0;
  const plan = planHorizon({ width, height: mainHeight, textBottom, actionTop: actionTop - optionsGap, gap: space.horizonGap });
  const ring = receiptRing(width, mainHeight, plan.y);
  const onInk = receipt;
  const private_ = !appActive;

  const home = homeWords(conv.task);
  const withHomeHint = (screen: React.ReactElement) => <HomeHint.Provider value={home.hint}>{screen}</HomeHint.Provider>;

  if (settings.open) return withHomeHint(<Settings insets={insets} onHome={goHome} />);

  if (voicePicker) return withHomeHint(<VoicePicker insets={insets} onDone={closeVoices} onHome={goHome} />);

  if (recovery) {
    return withHomeHint(
      <Recovery
        draftKept={conv.task.kind === 'draft'}
        recipient={send?.recipient || conv.task.draft?.toName || ''}
        insets={insets}
        onChoose={closeOptions}
        onHome={goHome}
      />,
    );
  }

  // VoiceOver's "go back" (two-finger scrub) is the first escape people learn.
  // Here it stops Tyto talking or listening; nothing is lost and a tap resumes.
  const escape = () => {
    waiting.current++;
    if (conversation.active) pauseOrResume();
  };

  return withHomeHint(
    // The two-finger gestures work wherever VoiceOver's focus is, Home included.
    <View style={styles.root} onAccessibilityEscape={escape} {...magicTap(pauseOrResume)}>
      <StatusBar style={onInk ? 'light' : 'dark'} />
      <View style={styles.main} onLayout={onMainLayout}>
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
          pressRetentionOffset={NO_STRETCH}
          onPressIn={onPressIn}
          onPressOut={onPressOut}
          onPress={activate}
          // At rest a long press is just a slow tap, so it still starts Tyto.
          onLongPress={() => (conversation.active ? pauseOrResume() : activate())}
          delayLongPress={HOLD_MS}
          {...magicTap(pauseOrResume)}
          accessibilityActions={[...MAIN_ACTIONS, named(home.action)]}
          onAccessibilityAction={(e) => {
            const action = e.nativeEvent.actionName;
            if (action === ACTION.pause) pauseOrResume();
            else if (action === ACTION.done) finishListening();
            else if (action === ACTION.help) askHelp();
            // Either name: it may have changed while the rotor was open.
            else if (action === SCREEN.homeLabel || action === SCREEN.homeActionDraft) goHome();
            else if (action === ACTION.voice) openVoices();
            else activate();
          }}
          accessible
          accessibilityRole={STARTS_AUDIO}
          accessibilityLabel={voiceOver ? MAIN_LABEL_VOICEOVER : MAIN_LABEL}
          accessibilityHint={MAIN_HINT}
          accessibilityValue={model.summary ? { text: model.summary } : undefined}
        >
          <ScrollView
            style={[styles.upper, { marginBottom: optionsGap }]}
            // Starts below the Settings button, whatever the text size.
            contentContainerStyle={{ paddingTop: insets.top + settingsHeight + 12, paddingHorizontal: space.edge }}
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
            style={[styles.lower, { paddingBottom: space.edge }]}
            onLayout={onAction}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <FitOrScroll>
              <View style={styles.actionPlate}>
                {!!model.state && <Text style={[type.state, styles.inkSoft, styles.center]}>{model.state}</Text>}
                <Text style={[type.action, styles.ink, styles.center]}>{model.action}</Text>
                {!!model.hint && <Text style={[type.state, styles.inkSoft, styles.center]}>{model.hint}</Text>}
              </View>
            </FitOrScroll>
          </View>
        </Pressable>
        {/* After the main control, so VoiceOver goes: main, Settings, Home. At
            the top, far from Home and from where a thumb lands to talk. */}
        {!private_ && (
          <Pressable
            ref={settingsRef}
            onLayout={(e) => setSettingsHeight(Math.round(e.nativeEvent.layout.height))}
            onPress={openFromButton}
            pressRetentionOffset={NO_STRETCH}
            style={({ pressed }) => [styles.settings, { top: insets.top + 4 }, pressed && styles.optionsPressed]}
            accessibilityRole="button"
            accessibilityLabel={SCREEN.settingsLabel}
            accessibilityHint={SCREEN.settingsHint}
          >
            {({ pressed }) => <Text style={[type.action, pressed ? styles.onInk : styles.ink, styles.center]}>Settings</Text>}
          </Pressable>
        )}
        {optionsShown && !private_ && (
          <Pressable
            onLayout={onOptions}
            onPress={openOptions}
            pressRetentionOffset={NO_STRETCH}
            style={({ pressed }) => [styles.options, { bottom: mainHeight - actionTop + 12 }, pressed && styles.optionsPressed]}
            accessibilityRole="button"
            accessibilityLabel={SCREEN.optionsLabel}
            accessibilityHint={SCREEN.optionsHint}
          >
            {({ pressed }) => <Text style={[type.action, pressed ? styles.onInk : styles.ink, styles.center]}>Options</Text>}
          </Pressable>
        )}
      </View>
      <HomeBar onPress={goHome} onDark={onInk} />
    </View>,
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  main: { flex: 1, overflow: 'hidden' },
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
  // The words above keep at least this much room at large text sizes.
  lower: { paddingHorizontal: space.edge, paddingTop: 12, maxHeight: '60%' },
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
  settings: {
    position: 'absolute',
    right: space.edge,
    minHeight: 64,
    minWidth: 128,
    justifyContent: 'center',
    paddingVertical: 12,
    // Narrow enough that "Settings" stays one word at the largest text size.
    paddingHorizontal: 20,
    borderWidth: 2,
    borderColor: colors.rule,
    borderRadius: 32,
    backgroundColor: colors.paper,
  },
});
