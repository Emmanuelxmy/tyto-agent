import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, PixelRatio, StyleSheet, View } from 'react-native';
import type { Phase } from '../brain/conversation';
import { micLevelStore } from '../voice/listener';
import { wordBeatStore } from '../voice/speaker';
import { framesPerSecond, Load } from './dust/pace';
import { DustRenderer, GRAINS } from './dust/renderer';

// Native module; absent in Jest and Expo Go. The dust is decoration: if it
// can't run, the screen is plain white and everything still works.
let GLView: any = null;
try {
  GLView = require('expo-gl').GLView;
} catch {}

export interface Tap {
  at: number; // 0–1 across the screen
  id: number;
}

// Tyto's face: a big circle of graphite dust filling the screen. It ripples
// with your voice while listening and with each word Tyto says, a swell runs
// along it while thinking, and a tap sends a wave out from your finger.
// `horizon` is how far down the screen the top of the circle sits.
export default function Dust({ phase, horizon, tap }: { phase: Phase; horizon: number; tap?: Tap }) {
  const renderer = useRef<DustRenderer | null>(null);
  const loop = useRef<{ wake(): void; stop(): void } | null>(null);
  const input = useRef({ phase, calm: false });
  const unmounted = useRef(false);
  const [failed, setFailed] = useState(!GLView);
  input.current.phase = phase;

  useEffect(() => {
    unmounted.current = false;
    const setCalm = (calm: boolean) => { input.current.calm = calm; };
    AccessibilityInfo.isReduceMotionEnabled().then(setCalm).catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setCalm);
    const words = wordBeatStore.subscribe(() => {
      renderer.current?.word();
      loop.current?.wake();
    });
    // iOS forbids drawing in the background; pick up again on return.
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background') loop.current?.stop();
      else loop.current?.wake();
    });
    return () => {
      unmounted.current = true;
      loop.current?.stop();
      motion.remove();
      app.remove();
      words();
    };
  }, []);

  useEffect(() => {
    if (tap && !input.current.calm) renderer.current?.tap(tap.at);
    loop.current?.wake();
  }, [tap, phase]);

  const start = (gl: any) => {
    if (unmounted.current) return;
    let dust: DustRenderer;
    try {
      dust = renderer.current = new DustRenderer(gl, horizon, PixelRatio.get());
    } catch (e) {
      return fail(e);
    }
    let last = Date.now();
    let busyAt = last;
    let running = false;
    let drawn = 0;
    const load = new Load(GRAINS);
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Each frame books the next one: the screen's own rhythm while something
    // is happening, a slow timer at rest, and nothing at all when left alone.
    const draw = () => {
      const { phase: now, calm } = input.current;
      const time = Date.now();
      if (now !== 'idle' || dust.moving) busyAt = time;
      const fps = framesPerSecond({ phase: now, moving: dust.moving, calm, idleFor: (time - busyAt) / 1000, struggling: load.struggling });
      try {
        dust.frame((time - last) / 1000, { phase: now, level: micLevelStore.get(), calm }, load.grains);
        gl.endFrameEXP();
        // expo-gl draws on another thread and would let frames pile up behind
        // what's being said. Every few frames, wait for it (getError does).
        if (++drawn % 4 === 0) {
          gl.getError();
          load.drew(Date.now() - time);
        }
      } catch (e) {
        return fail(e);
      }
      last = time;
      timer = undefined;
      if (fps === 60) frame = requestAnimationFrame(draw);
      else if (fps > 0) timer = setTimeout(draw, 1000 / fps);
      else running = false;
    };
    loop.current = {
      wake() {
        busyAt = Date.now();
        // At rest, don't make a tap or a word wait for the slow timer.
        if (running && !timer) return;
        clearTimeout(timer);
        timer = undefined;
        running = true;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
      },
      stop() {
        running = false;
        clearTimeout(timer);
        timer = undefined;
        cancelAnimationFrame(frame);
      },
    };
    loop.current.wake();
  };

  const fail = (e: unknown) => {
    console.warn('[dust]', e);
    loop.current?.stop();
    loop.current = null;
    renderer.current = null;
    setFailed(true);
  };

  return (
    <View style={styles.fill} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
      {!failed && <GLView style={styles.fill} msaaSamples={0} onContextCreate={start} />}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, backgroundColor: '#FFFFFF' },
});
