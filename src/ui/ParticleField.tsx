/**
 * ParticleField — Expo Go compatible version using react-native-svg.
 * Swap this file for ParticleField.skia.tsx when building for production.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Rect, Defs, RadialGradient, Stop } from 'react-native-svg';
import {
  AppState,
  CG_CYAN, CG_VIOLET, CG_EMERALD, CG_AMBER, CG_ERROR,
  COLOR_MAP, COLORS,
} from '../design/tokens';

// ─── Particle data ────────────────────────────────────────────────────────────
// kind: 0=drift  1=orbital  2=radiate
export interface ParticleData {
  kind: number;
  x0: number; y0: number; vx: number; vy: number; phase: number;
  angle0: number; rx: number; ry: number; orbSpeed: number;
  radAngle: number; radSpeed: number; maxR: number; radPhase: number;
  r: number;
  cg: number;
}

function rnd(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function blank(): ParticleData {
  return { kind: 0, x0: 0, y0: 0, vx: 0, vy: 0, phase: 0, angle0: 0, rx: 0, ry: 0, orbSpeed: 0, radAngle: 0, radSpeed: 0, maxR: 0, radPhase: 0, r: 1, cg: 0 };
}

export function generateParticles(state: AppState, W: number, H: number): ParticleData[] {
  const particles: ParticleData[] = [];

  switch (state) {
    case 'idle': {
      const cgPool = [CG_CYAN, CG_CYAN, CG_CYAN, CG_VIOLET, CG_EMERALD];
      for (let i = 0; i < 40; i++) {
        particles.push({ ...blank(), kind: 0, x0: rnd(0, W), y0: rnd(0, H), vx: rnd(-12, 12), vy: rnd(-12, 12), phase: rnd(0, Math.PI * 2), r: rnd(1, 3), cg: cgPool[Math.floor(Math.random() * cgPool.length)] });
      }
      break;
    }
    case 'listening': {
      for (let i = 0; i < 80; i++) {
        const baseAngle = (i / 80) * Math.PI * 2;
        particles.push({ ...blank(), kind: 2, radAngle: baseAngle + rnd(-0.15, 0.15), radSpeed: rnd(90, 160), maxR: Math.min(W, H) * 0.52, radPhase: rnd(0, Math.min(W, H) * 0.52), r: rnd(1, 2.5), cg: CG_CYAN });
      }
      break;
    }
    case 'processing': {
      for (let o = 0; o < 5; o++) {
        const rx = 28 + o * 20;
        const ry = rx * 0.52;
        const speed = 0.35 + o * 0.12;
        for (let j = 0; j < 12; j++) {
          particles.push({ ...blank(), kind: 1, angle0: (j / 12) * Math.PI * 2, rx, ry, orbSpeed: speed, r: rnd(1, 2), cg: CG_VIOLET });
        }
      }
      break;
    }
    case 'speaking': {
      const maxR = Math.min(W, H) * 0.48;
      for (let ring = 0; ring < 6; ring++) {
        const phase = (ring / 6) * maxR;
        for (let j = 0; j < 14; j++) {
          particles.push({ ...blank(), kind: 2, radAngle: (j / 14) * Math.PI * 2, radSpeed: 88, maxR, radPhase: phase, r: rnd(1, 2.2), cg: CG_EMERALD });
        }
      }
      break;
    }
    case 'settings': {
      for (let i = 0; i < 50; i++) {
        particles.push({ ...blank(), kind: 0, x0: rnd(0, W), y0: rnd(0, H), vx: rnd(-8, 8), vy: rnd(-8, 8), phase: rnd(0, Math.PI * 2), r: rnd(1, 2.5), cg: CG_AMBER });
      }
      break;
    }
    case 'error': {
      for (let i = 0; i < 50; i++) {
        particles.push({ ...blank(), kind: 0, x0: rnd(0, W), y0: rnd(0, H), vx: rnd(-100, 100), vy: rnd(-100, 100), phase: rnd(0, Math.PI * 2), r: rnd(1, 2), cg: CG_ERROR });
      }
      break;
    }
  }
  return particles;
}

function computePos(p: ParticleData, t: number, cx: number, cy: number, W: number, H: number) {
  if (p.kind === 1) {
    const angle = p.angle0 + p.orbSpeed * t;
    return { x: cx + Math.cos(angle) * p.rx, y: cy + Math.sin(angle) * p.ry };
  }
  if (p.kind === 2) {
    const radius = (p.radSpeed * t + p.radPhase) % p.maxR;
    return { x: cx + Math.cos(p.radAngle) * radius, y: cy + Math.sin(p.radAngle) * radius };
  }
  const wobbleX = Math.sin(t * 0.4 + p.phase) * 18;
  const wobbleY = Math.cos(t * 0.28 + p.phase) * 18;
  return {
    x: ((p.x0 + p.vx * t + wobbleX) % W + W) % W,
    y: ((p.y0 + p.vy * t + wobbleY) % H + H) % H,
  };
}

// ─── Component ────────────────────────────────────────────────────────────────
interface Props {
  state: AppState;
  width: number;
  height: number;
}

const TARGET_FPS = 30;
const FRAME_MS = 1000 / TARGET_FPS;

const STATE_GLOW: Record<AppState, string> = {
  idle: '#00F5FF', listening: '#00F5FF', processing: '#7B2FFF',
  speaking: '#00FF88', settings: '#F59E0B', error: '#FF3B6B',
};

export default function ParticleField({ state, width, height }: Props) {
  const cx = width / 2;
  const cy = height / 2;

  const initsRef = useRef<ParticleData[]>([]);
  const startRef = useRef(Date.now());
  const lastFrameRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const [positions, setPositions] = useState<Array<{ x: number; y: number }>>([]);

  useEffect(() => {
    initsRef.current = generateParticles(state, width, height);
    startRef.current = Date.now();
  }, [state, width, height]);

  useEffect(() => {
    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      if (now - lastFrameRef.current < FRAME_MS) return;
      lastFrameRef.current = now;

      const t = (Date.now() - startRef.current) / 1000;
      const ps = initsRef.current;
      const next = new Array(ps.length);
      for (let i = 0; i < ps.length; i++) {
        next[i] = computePos(ps[i], t, cx, cy, width, height);
      }
      setPositions(next);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); };
  }, [cx, cy, width, height]);

  const inits = initsRef.current;
  const glowColor = STATE_GLOW[state];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width={width} height={height}>
        <Defs>
          <RadialGradient id="cg" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor={glowColor} stopOpacity={0.18} />
            <Stop offset="100%" stopColor={glowColor} stopOpacity={0} />
          </RadialGradient>
        </Defs>

        <Rect x={0} y={0} width={width} height={height} fill={COLORS.canvas} />
        <Circle cx={cx} cy={cy} r={Math.min(width, height) * 0.44} fill="url(#cg)" />

        {inits.map((p, i) => (
          <Circle
            key={i}
            cx={positions[i]?.x ?? cx}
            cy={positions[i]?.y ?? cy}
            r={p.r}
            fill={COLOR_MAP[p.cg]}
            opacity={0.85}
          />
        ))}

        {state === 'settings' && (
          <>
            <Circle cx={cx} cy={cy} r={Math.min(width, height) * 0.3} fill="none" stroke="#F59E0B" strokeWidth={1} opacity={0.35} />
            <Circle cx={cx} cy={cy} r={Math.min(width, height) * 0.38} fill="none" stroke="#FF3B6B" strokeWidth={1.5} opacity={0.45} />
          </>
        )}
      </Svg>
    </View>
  );
}
