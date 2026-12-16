import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import type { Phase } from '../brain/conversation';
import { micLevelStore } from '../voice/listener';
import { wordBeatStore } from '../voice/speaker';
import { colors } from './theme';

const OWL = require('../../assets/owl.png');
const OWL_W = 150;
const OWL_H = 178;

// The app icon, alive. The sound-wave arcs react to whoever is talking:
// they push outward with your voice while listening (inner arc first, outer
// ones trailing like real waves) and ripple with every word Tyto says. While
// thinking, light travels outward and the owl tilts its head. A tap squishes
// the owl and sends a ring out. White on black, like the icon; motion carries
// the state, not color. Everything runs on the native driver, so it costs the
// JS thread nothing. With Reduce Motion on, only brightness changes.

const ARCS = [
  { size: 236, rest: 0.5, push: 7, stiffness: 320 },
  { size: 300, rest: 0.26, push: 13, stiffness: 190 },
  { size: 364, rest: 0.11, push: 19, stiffness: 120 },
];

const PERIOD: Record<Phase, number> = { idle: 3200, listening: 1600, thinking: 1500, speaking: 700 };

type AnimatedNumber = Animated.Value | Animated.AnimatedInterpolation<number> | Animated.AnimatedAddition<number>;

function Arc({ size, side, opacity, shift }: { size: number; side: 'left' | 'right'; opacity: AnimatedNumber; shift: AnimatedNumber }) {
  return (
    <Animated.View
      style={[
        styles.arc,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          marginLeft: -size / 2,
          marginTop: -size / 2,
          opacity,
          transform: [{ translateX: shift }],
        },
        side === 'left' ? styles.arcLeft : styles.arcRight,
      ]}
    />
  );
}

export default function Owl({ phase, tap = 0 }: { phase: Phase; tap?: number }) {
  const pulse = useRef(new Animated.Value(0)).current;  // 0→1 loop driving each state's rhythm
  const energy = useRef(ARCS.map(() => new Animated.Value(0))).current;  // per arc, 0–1: how hard it's pushed out
  const press = useRef(new Animated.Value(0)).current;  // 1 = squished by a tap
  const ring = useRef(new Animated.Value(1)).current;   // 0→1 expanding ring; 1 = gone
  const [still, setStill] = useState(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: PERIOD[phase], easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [phase, pulse]);

  // Springs with falling stiffness: the inner arc answers first, the outer
  // ones follow, so a change in level reads as a wave moving outward.
  const pushTo = (target: number) => {
    energy.forEach((v, i) =>
      Animated.spring(v, { toValue: target, stiffness: ARCS[i].stiffness, damping: 12, mass: 1, useNativeDriver: true }).start(),
    );
  };

  const sendRing = () => {
    ring.setValue(0);
    Animated.timing(ring, { toValue: 1, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };

  useEffect(() => {
    if (phase === 'listening') {
      sendRing();  // the mic just opened
      pushTo(micLevelStore.get());
      return micLevelStore.subscribe(() => pushTo(micLevelStore.get()));
    }
    if (phase === 'speaking') {
      // Each word kicks the arcs out; they settle back between words.
      return wordBeatStore.subscribe(() => {
        energy.forEach((v, i) =>
          Animated.sequence([
            Animated.delay(i * 45),
            Animated.timing(v, { toValue: 0.9, duration: 80, easing: Easing.out(Easing.quad), useNativeDriver: true }),
            Animated.spring(v, { toValue: 0.12, stiffness: ARCS[i].stiffness * 0.6, damping: 10, mass: 1, useNativeDriver: true }),
          ]).start(),
        );
      });
    }
    pushTo(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    if (!tap) return;
    sendRing();
    Animated.sequence([
      Animated.timing(press, { toValue: 1, duration: 70, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(press, { toValue: 0, stiffness: 260, damping: 9, mass: 1, useNativeDriver: true }),
    ]).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tap]);

  // Per-arc brightness for the current state, before the push from voice.
  const baseOpacity = (i: number) => {
    const rest = ARCS[i].rest;
    switch (phase) {
      case 'idle':
        return pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [rest * 0.45, rest * 0.8, rest * 0.45] });
      case 'thinking': {
        // A light travelling outward: each arc peaks a third of a cycle later.
        const peak = i / 3 + 1 / 6;
        return pulse.interpolate({
          inputRange: [0, Math.max(0.001, peak - 0.17), peak, Math.min(0.999, peak + 0.17), 1],
          outputRange: [0.1, 0.1, 0.95, 0.1, 0.1],
        });
      }
      case 'speaking':
        return pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [rest * 0.8, rest, rest * 0.8] });
      case 'listening':
      default:
        return pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [rest + 0.2, rest + 0.3, rest + 0.2] });
    }
  };

  const arcOpacity = (i: number) => Animated.add(baseOpacity(i), energy[i].interpolate({ inputRange: [0, 1], outputRange: [0, 0.6] }));
  const arcShift = (i: number, dir: 1 | -1) =>
    energy[i].interpolate({ inputRange: [0, 1], outputRange: [0, still ? 0 : dir * ARCS[i].push] });

  const voice = energy[0];
  const owlTransform = still
    ? []
    : [
        { translateY: voice.interpolate({ inputRange: [0, 1], outputRange: [0, -6] }) },
        {
          rotate: phase === 'thinking'
            ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['-6deg', '6deg', '-6deg'] })
            : '0deg',
        },
        {
          scale: phase === 'idle'
            ? pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.02, 1] })
            : voice.interpolate({ inputRange: [0, 1], outputRange: [1, phase === 'listening' ? 1.08 : 1.04] }),
        },
        { scale: press.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }) },
      ];

  return (
    <View style={styles.wrap} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
      <Animated.View
        style={[
          styles.ring,
          {
            opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
            transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.55, still ? 0.55 : 1.9] }) }],
          },
        ]}
      />
      {ARCS.map((arc, i) => (
        <React.Fragment key={arc.size}>
          <Arc size={arc.size} side="left" opacity={arcOpacity(i)} shift={arcShift(i, -1)} />
          <Arc size={arc.size} side="right" opacity={arcOpacity(i)} shift={arcShift(i, 1)} />
        </React.Fragment>
      ))}
      <Animated.Image source={OWL} style={[styles.owl, { transform: owlTransform }]} resizeMode="contain" />
    </View>
  );
}

const RING = 200;

const styles = StyleSheet.create({
  wrap: { width: 380, height: 380, alignItems: 'center', justifyContent: 'center' },
  owl: { width: OWL_W, height: OWL_H },
  arc: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    borderWidth: 7,
    borderColor: 'transparent',
  },
  // Only one side of each circle is drawn, leaving a crescent like the icon's arcs.
  arcLeft: { borderLeftColor: colors.text },
  arcRight: { borderRightColor: colors.text },
  ring: {
    position: 'absolute',
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 2,
    borderColor: colors.text,
  },
});
