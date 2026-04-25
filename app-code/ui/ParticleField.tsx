/**
 * ParticleField — Skia OrbEngine port.
 * 3D Fibonacci sphere particle system from the Iris Vision Design System.
 * Replaces the SVG version. Requires @shopify/react-native-skia.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Circle, Rect, Group } from '@shopify/react-native-skia';
import { AppState, COLORS } from '../design/tokens';

// ─── Per-state orb configs (Iris Vision Design System — OrbEngine.js) ─────────

type OrbConfig = {
  R: number;
  rotY: number;
  colors: [number, number, number][];
  glow: [number, number, number] | null;
  surfaceAmp: number;
  amp: (t: number) => number;
};

const ORB_CONFIGS: Record<AppState, OrbConfig> = {
  auth: {
    R: 58, rotY: 0.003,
    colors: [[45,28,180],[0,160,210],[100,60,200]],
    glow: null, surfaceAmp: 3,
    amp: (t) => 0.04 + Math.sin(t * 0.009) * 0.03,
  },
  idle: {
    R: 90, rotY: 0.0035,
    colors: [[40,24,150],[0,140,190],[80,44,170]],
    glow: null, surfaceAmp: 4,
    amp: (t) => 0.05 + Math.sin(t * 0.008) * 0.04,
  },
  onboarding: {
    R: 90, rotY: 0.0035,
    colors: [[40,24,150],[0,140,190],[80,44,170]],
    glow: null, surfaceAmp: 4,
    amp: (t) => 0.05 + Math.sin(t * 0.008) * 0.04,
  },
  listening: {
    R: 96, rotY: 0.010,
    colors: [[0,245,255],[20,210,240],[160,248,255]],
    glow: [0,245,255], surfaceAmp: 22,
    amp: (t) => Math.max(0, Math.min(1,
      Math.pow(Math.abs(Math.sin(t*0.17 + Math.sin(t*0.07)*1.8)), 0.65)
      + Math.sin(t*0.31+1.1)*0.2
    )),
  },
  processing: {
    R: 84, rotY: 0.022,
    colors: [[255,175,60],[255,138,0],[255,208,80]],
    glow: [255,170,55], surfaceAmp: 5,
    amp: (t) => 0.28 + Math.sin(t * 0.045) * 0.12,
  },
  speaking: {
    R: 102, rotY: 0.005,
    colors: [[0,255,136],[0,198,100],[90,255,172]],
    glow: [0,255,136], surfaceAmp: 26,
    amp: (t) => Math.pow(Math.abs(Math.sin(t*0.11)) * Math.abs(Math.cos(t*0.085+0.8)), 0.55),
  },
  settings: {
    R: 84, rotY: 0.015,
    colors: [[255,179,64],[200,130,40],[255,210,80]],
    glow: [255,179,64], surfaceAmp: 5,
    amp: (t) => 0.20 + Math.sin(t * 0.030) * 0.10,
  },
  error: {
    R: 80, rotY: 0.020,
    colors: [[255,59,107],[200,32,80],[255,100,130]],
    glow: [255,59,107], surfaceAmp: 15,
    amp: (t) => 0.50 + Math.sin(t * 0.10) * 0.30,
  },
};

// ─── Fibonacci sphere particles ───────────────────────────────────────────────

interface OrbParticle {
  nx: number; ny: number; nz: number;
  rShell: number;
  phase: number; phaseSlow: number;
  size: number;
  ci: number;
  eR: number;
  spd: number;
}

const PARTICLE_COUNT = 200;
const X_TILT = 0.22;
const FL = 300;

function buildParticles(): OrbParticle[] {
  const phi = Math.PI * (Math.sqrt(5) - 1);
  return Array.from({ length: PARTICLE_COUNT }, (_, i) => {
    const yy = 1 - (i / (PARTICLE_COUNT - 1)) * 2;
    const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
    const th = phi * i;
    return {
      nx: rr * Math.cos(th), ny: yy, nz: rr * Math.sin(th),
      rShell:    0.82 + Math.random() * 0.18,
      phase:     Math.random() * Math.PI * 2,
      phaseSlow: Math.random() * Math.PI * 2,
      size:      1.1 + Math.random() * 0.9,
      ci:        Math.floor(Math.random() * 3),
      eR: 0, spd: 0.6 + Math.random() * 0.8,
    };
  });
}

// ─── Engine state (mutated each frame) ───────────────────────────────────────

interface EngineState {
  t: number; yAngle: number;
  sR: number; sRotY: number; sVoice: number; dF: number;
  simAmp: number; simTgt: number; simNxt: number;
}

function makeEngineState(): EngineState {
  return { t: 0, yAngle: 0, sR: 90, sRotY: 0.0035, sVoice: 0, dF: 0, simAmp: 0, simTgt: 0, simNxt: 0 };
}

interface DrawnParticle { sx: number; sy: number; sz: number; alpha: number; color: string; z: number; }

function computeFrame(
  particles: OrbParticle[], eng: EngineState, cfg: OrbConfig,
  state: AppState, held: boolean, cx: number, cy: number,
): DrawnParticle[] {
  eng.t++;
  const t = eng.t;
  eng.sR    += (cfg.R    - eng.sR)    * 0.035;
  eng.sRotY += (cfg.rotY - eng.sRotY) * 0.040;

  const isAmbient = state === 'idle' || state === 'auth' || state === 'onboarding';
  let rawV: number;
  if (isAmbient) {
    rawV = cfg.amp(t);
  } else {
    if (t > eng.simNxt) {
      eng.simTgt = Math.random() * 0.85 + 0.15;
      eng.simNxt = t + 10 + Math.random() * 22;
    }
    eng.simTgt *= 0.92;
    eng.simAmp += (eng.simTgt - eng.simAmp) * 0.16;
    rawV = eng.simAmp;
  }
  eng.sVoice += (rawV - eng.sVoice) * 0.10;
  const vA = eng.sVoice;

  const dTgt = held ? 1 : 0;
  eng.dF += (dTgt - eng.dF) * (held ? 0.08 : 0.028);
  const dF = eng.dF;

  const R = eng.sR;
  eng.yAngle += eng.sRotY * (1 + vA * 2.2 + dF * 5.0);
  const cosY = Math.cos(eng.yAngle), sinY = Math.sin(eng.yAngle);
  const cosX = Math.cos(X_TILT),    sinX = Math.sin(X_TILT);

  const drawn: DrawnParticle[] = [];
  for (const p of particles) {
    const { nx, ny, nz } = p;
    const wave = cfg.amp(t) * cfg.surfaceAmp
      * Math.sin(nx*2.8 + ny*3.2 + t*0.10 + p.phase)
      * Math.sin(nz*2.2 + t*0.07 + p.phaseSlow);
    const rr = p.rShell * R + wave;
    let x = nx*rr, y = ny*rr, z = nz*rr;

    if (dF > 0) {
      const ef = dF * dF;
      p.eR += p.spd * R * 0.20 * dF;
      if (p.eR > R * 3.8) p.eR = R * 3.8;
      x += nx*p.eR*ef; y += ny*p.eR*ef; z += nz*p.eR*ef;
    } else { p.eR *= 0.80; }

    const x1 = x*cosY + z*sinY, z1 = -x*sinY + z*cosY;
    const y2 = y*cosX - z1*sinX, z2 =  y*sinX + z1*cosX;
    const sc = FL / (FL + z2 + R);
    const sx = cx + x1*sc, sy = cy + y2*sc;

    const depth = Math.max(0, Math.min(1, (z2 + R) / (2*R)));
    let alpha = Math.pow(depth, 1.6) * 0.88 + 0.04;
    if (dF > 0 && p.eR > 0) alpha *= Math.max(0, 1 - (p.eR / (R*3.2)) ** 2);
    alpha = Math.min(1, alpha);
    if (alpha < 0.02) continue;

    const sz = Math.max(0.3, p.size * (0.5 + depth*0.7) * sc);
    const [cr, cg, cb] = cfg.colors[p.ci];
    drawn.push({ sx, sy, sz, alpha, color: `rgb(${cr},${cg},${cb})`, z: z2 });
  }
  drawn.sort((a, b) => a.z - b.z);
  return drawn;
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  state: AppState;
  width: number;
  height: number;
  held?: boolean;      // true while user is pressing (triggers dissolve effect)
  authMode?: boolean;  // positions orb in upper 30% for auth screen layout
}

const TARGET_FPS = 30;
const FRAME_MS   = 1000 / TARGET_FPS;

export default function ParticleField({ state, width, height, held = false, authMode = false }: Props) {
  const cx = width / 2;
  const cy = authMode ? height * 0.295 : height * 0.435;

  const particlesRef  = useRef<OrbParticle[]>(buildParticles());
  const engRef        = useRef<EngineState>(makeEngineState());
  const lastFrameRef  = useRef(0);
  const stateRef      = useRef<AppState>(state);
  const heldRef       = useRef(held);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { heldRef.current  = held;  }, [held]);

  const [frame,   setFrame]   = useState<DrawnParticle[]>([]);
  const [breathe, setBreathe] = useState(0);

  useEffect(() => {
    let rafId: number;
    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      if (now - lastFrameRef.current < FRAME_MS) return;
      lastFrameRef.current = now;

      const cfg   = ORB_CONFIGS[stateRef.current];
      const drawn = computeFrame(particlesRef.current, engRef.current, cfg, stateRef.current, heldRef.current, cx, cy);
      setFrame(drawn);
      setBreathe(Math.sin(engRef.current.t * 0.009) * 0.5 + 0.5);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [cx, cy]);

  const cfg       = ORB_CONFIGS[state];
  const isAmbient = state === 'idle' || state === 'auth' || state === 'onboarding';
  const R         = engRef.current.sR || cfg.R;

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Canvas style={{ width, height }}>
        {/* Background */}
        <Rect x={0} y={0} width={width} height={height} color={COLORS.canvas} />

        {/* Idle / auth ambient breathe glow */}
        {isAmbient && (
          <Circle
            cx={cx} cy={cy}
            r={R * 0.7}
            color={`rgba(50,30,180,${(0.10 + breathe * 0.06).toFixed(3)})`}
          />
        )}

        {/* Active state glow halo */}
        {cfg.glow && (
          <Circle
            cx={cx} cy={cy}
            r={R * 2.0}
            color={`rgba(${cfg.glow[0]},${cfg.glow[1]},${cfg.glow[2]},0.08)`}
          />
        )}

        {/* Depth-sorted sphere particles */}
        <Group>
          {frame.map((p, i) => (
            <Circle
              key={i}
              cx={p.sx} cy={p.sy} r={p.sz}
              color={p.color}
              opacity={p.alpha}
            />
          ))}
        </Group>
      </Canvas>
    </View>
  );
}
