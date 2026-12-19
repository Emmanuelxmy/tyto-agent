import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, PixelRatio, StyleSheet, View } from 'react-native';
import type { Phase } from '../brain/conversation';
import { micLevelStore } from '../voice/listener';
import { wordBeatStore } from '../voice/speaker';
import { framesPerSecond, Load } from './dust/pace';
import { DustRenderer, GRAINS } from './dust/renderer';
import { sendStep, type DustSend } from './dust/sendStep';

export type { DustSend } from './dust/sendStep';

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

export interface DustProps {
  phase: Phase;
  horizon: number;
  tap?: Tap;
  send?: DustSend | null;
  // Text has pushed the horizon so low that the dust should be a still edge.
  quiet?: boolean;
  // Told once if the graphics can't run, so the screen shows the still
  // receipt instead of waiting for an animation that will never come.
  onUnavailable?: () => void;
}

// Tyto's face: a big circle of graphite dust filling the screen. It ripples
// with your voice while listening and with each word Tyto says, a swell runs
// along it while thinking, and a tap sends a wave out from your finger. A
// send gathers grains into a bead that lifts away when Gmail accepts it.
export default function Dust({ phase, horizon, tap, send, quiet, onUnavailable }: DustProps) {
  const renderer = useRef<DustRenderer | null>(null);
  const loop = useRef<{ wake(): void; stop(): void } | null>(null);
  const input = useRef({ phase, calm: false, quiet: !!quiet });
  const unmounted = useRef(false);
  const lastSend = useRef<DustSend | null>(null);
  const [failed, setFailed] = useState(!GLView);
  input.current.phase = phase;
  input.current.quiet = !!quiet;

  useEffect(() => {
    if (failed) onUnavailable?.();
  }, [failed, onUnavailable]);

  useEffect(() => {
    unmounted.current = false;
    const setCalm = (calm: boolean) => {
      input.current.calm = calm;
      if (calm) renderer.current?.sendReset();
    };
    AccessibilityInfo.isReduceMotionEnabled().then(setCalm).catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setCalm);
    const words = wordBeatStore.subscribe(() => {
      if (input.current.quiet) return;
      renderer.current?.word();
      loop.current?.wake();
    });
    // iOS forbids drawing in the background; pick up again on return. A send
    // that was mid-motion doesn't replay: the screen shows how it ended.
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background') {
        loop.current?.stop();
        renderer.current?.sendReset();
      } else loop.current?.wake();
    });
    return () => {
      unmounted.current = true;
      loop.current?.stop();
      renderer.current?.sendReset();
      motion.remove();
      app.remove();
      words();
    };
  }, []);

  useEffect(() => {
    renderer.current?.setHorizon(horizon);
    loop.current?.wake();
  }, [horizon]);

  useEffect(() => {
    if (tap && !input.current.calm && !input.current.quiet) renderer.current?.tap(tap.at);
    loop.current?.wake();
  }, [tap, phase]);

  // Each change in the send becomes exactly one motion.
  useEffect(() => {
    const prev = lastSend.current;
    lastSend.current = send ?? null;
    const r = renderer.current;
    if (!r) return;
    const step = sendStep(prev, send ?? null, input.current.calm || input.current.quiet);
    if (step === 'begin') r.sendBegin();
    else if (step === 'accept') r.sendAccept();
    else if (step === 'fail') r.sendFail();
    else if (step === 'clear') r.sendClear();
    else if (step === 'reset') r.sendReset();
    loop.current?.wake();
  }, [send?.id, send?.status, send?.animate]);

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
      const { phase: now, calm, quiet: still } = input.current;
      const time = Date.now();
      if (now !== 'idle' || dust.moving) busyAt = time;
      const fps = still && !dust.moving
        ? 0
        : framesPerSecond({ phase: now, moving: dust.moving, calm, idleFor: (time - busyAt) / 1000, struggling: load.struggling });
      try {
        dust.frame(
          (time - last) / 1000,
          { phase: still ? 'idle' : now, level: still ? 0 : micLevelStore.get(), calm: calm || still },
          load.grains,
        );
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
