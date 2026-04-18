import React, { useEffect, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import {
  Canvas,
  Path,
  Fill,
  Circle,
  RadialGradient,
  vec,
  Skia,
  useClock,
} from '@shopify/react-native-skia';
import { useSharedValue, useDerivedValue } from 'react-native-reanimated';
import { AppState, CG_CYAN, CG_VIOLET, CG_EMERALD, CG_AMBER, CG_ERROR, COLOR_MAP, COLORS } from '../design/tokens';

// Particle initial data — all plain numbers for worklet compatibility
// kind: 0=drift, 1=orbital, 2=radiate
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
  const cx = W / 2;
  const cy = H / 2;
  const particles: ParticleData[] = [];

  switch (state) {
    case 'idle': {
      const cgPool = [CG_CYAN, CG_CYAN, CG_CYAN, CG_VIOLET, CG_EMERALD];
      for (let i = 0; i < 60; i++) {
        particles.push({
          ...blank(), kind: 0,
          x0: rnd(0, W), y0: rnd(0, H),
          vx: rnd(-12, 12), vy: rnd(-12, 12),
          phase: rnd(0, Math.PI * 2),
          r: rnd(0.8, 2.5),
          cg: cgPool[Math.floor(Math.random() * cgPool.length)],
        });
      }
      break;
    }

    case 'listening': {
      for (let i = 0; i < 140; i++) {
        const baseAngle = (i / 140) * Math.PI * 2;
        particles.push({
          ...blank(), kind: 2,
          radAngle: baseAngle + rnd(-0.15, 0.15),
          radSpeed: rnd(90, 160),
          maxR: Math.min(W, H) * 0.52,
          radPhase: rnd(0, Math.min(W, H) * 0.52),
          r: rnd(0.8, 2.2),
          cg: CG_CYAN,
        });
      }
      break;
    }

    case 'processing': {
      const orbits = 5;
      const perOrbit = 20;
      for (let o = 0; o < orbits; o++) {
        const rx = 28 + o * 20;
        const ry = rx * 0.52;
        const speed = 0.35 + o * 0.12;
        for (let j = 0; j < perOrbit; j++) {
          particles.push({
            ...blank(), kind: 1,
            angle0: (j / perOrbit) * Math.PI * 2,
            rx, ry, orbSpeed: speed,
            r: rnd(0.8, 1.8),
            cg: CG_VIOLET,
          });
        }
      }
      break;
    }

    case 'speaking': {
      const numRings = 8;
      const perRing = 16;
      const maxR = Math.min(W, H) * 0.48;
      for (let ring = 0; ring < numRings; ring++) {
        const phase = (ring / numRings) * maxR;
        for (let j = 0; j < perRing; j++) {
          particles.push({
            ...blank(), kind: 2,
            radAngle: (j / perRing) * Math.PI * 2,
            radSpeed: 88,
            maxR,
            radPhase: phase,
            r: rnd(0.8, 2),
            cg: CG_EMERALD,
          });
        }
      }
      break;
    }

    case 'settings': {
      for (let i = 0; i < 80; i++) {
        particles.push({
          ...blank(), kind: 0,
          x0: rnd(0, W), y0: rnd(0, H),
          vx: rnd(-8, 8), vy: rnd(-8, 8),
          phase: rnd(0, Math.PI * 2),
          r: rnd(0.8, 2),
          cg: CG_AMBER,
        });
      }
      break;
    }

    case 'error': {
      for (let i = 0; i < 80; i++) {
        particles.push({
          ...blank(), kind: 0,
          x0: rnd(0, W), y0: rnd(0, H),
          vx: rnd(-100, 100), vy: rnd(-100, 100),
          phase: rnd(0, Math.PI * 2),
          r: rnd(0.8, 2),
          cg: CG_ERROR,
        });
      }
      break;
    }
  }

  return particles;
}

// Worklet — compute position of a single particle at time t
function computePos(
  p: ParticleData, t: number,
  cx: number, cy: number,
  W: number, H: number
): { x: number; y: number } {
  'worklet';
  if (p.kind === 1) {
    const angle = p.angle0 + p.orbSpeed * t;
    return {
      x: cx + Math.cos(angle) * p.rx,
      y: cy + Math.sin(angle) * p.ry,
    };
  }
  if (p.kind === 2) {
    const radius = (p.radSpeed * t + p.radPhase) % p.maxR;
    return {
      x: cx + Math.cos(p.radAngle) * radius,
      y: cy + Math.sin(p.radAngle) * radius,
    };
  }
  // kind === 0: drift with gentle wobble
  const wobbleX = Math.sin(t * 0.4 + p.phase) * 18;
  const wobbleY = Math.cos(t * 0.28 + p.phase) * 18;
  const x = ((p.x0 + p.vx * t + wobbleX) % W + W) % W;
  const y = ((p.y0 + p.vy * t + wobbleY) % H + H) % H;
  return { x, y };
}

// Worklet — build a Skia path for one color group
function buildPath(
  ps: ParticleData[], cg: number, t: number,
  cx: number, cy: number, W: number, H: number
) {
  'worklet';
  const path = Skia.Path.Make();
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.cg !== cg) continue;
    const { x, y } = computePos(p, t, cx, cy, W, H);
    path.addCircle(x, y, p.r);
  }
  return path;
}

interface Props {
  state: AppState;
  width: number;
  height: number;
}

export default function ParticleField({ state, width, height }: Props) {
  const cx = width / 2;
  const cy = height / 2;

  const inits = useMemo(
    () => generateParticles(state, width, height),
    [state, width, height]
  );
  const initsShared = useSharedValue<ParticleData[]>(inits);

  useEffect(() => {
    initsShared.value = generateParticles(state, width, height);
  }, [state, width, height]);

  const clock = useClock();

  // One path per color group (fixed hooks — no conditionals)
  const path0 = useDerivedValue(() => buildPath(initsShared.value, CG_CYAN, clock.value / 1000, cx, cy, width, height));
  const path1 = useDerivedValue(() => buildPath(initsShared.value, CG_VIOLET, clock.value / 1000, cx, cy, width, height));
  const path2 = useDerivedValue(() => buildPath(initsShared.value, CG_EMERALD, clock.value / 1000, cx, cy, width, height));
  const path3 = useDerivedValue(() => buildPath(initsShared.value, CG_AMBER, clock.value / 1000, cx, cy, width, height));
  const path4 = useDerivedValue(() => buildPath(initsShared.value, CG_ERROR, clock.value / 1000, cx, cy, width, height));

  // Animated center glow radius
  const glowR = useDerivedValue(() => {
    const t = clock.value / 1000;
    const pulse = Math.sin(t * 1.4) * 0.12 + 0.88;
    return (Math.min(width, height) * 0.38) * pulse;
  });

  // Settings halo rings — outer red ring pulses
  const haloR = useDerivedValue(() => {
    const t = clock.value / 1000;
    const pulse = Math.sin(t * 2.2) * 0.08 + 0.92;
    return (Math.min(width, height) * 0.38) * pulse;
  });

  const stateColorHex = STATE_GLOW_COLOR[state];

  return (
    <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
      <Fill color={COLORS.canvas} />

      {/* Center ambient glow */}
      <Circle cx={cx} cy={cy} r={glowR}>
        <RadialGradient
          c={vec(cx, cy)}
          r={Math.min(width, height) * 0.42}
          colors={[`${stateColorHex}28`, `${COLORS.canvas}00`]}
        />
      </Circle>

      {/* Particle layers */}
      <Path path={path0} color={COLOR_MAP[CG_CYAN]} opacity={0.85} />
      <Path path={path1} color={COLOR_MAP[CG_VIOLET]} opacity={0.85} />
      <Path path={path2} color={COLOR_MAP[CG_EMERALD]} opacity={0.85} />
      <Path path={path3} color={COLOR_MAP[CG_AMBER]} opacity={0.85} />
      <Path path={path4} color={COLOR_MAP[CG_ERROR]} opacity={0.9} />

      {/* Settings: double halo ring — amber inner, red outer pulsing */}
      {state === 'settings' && (
        <>
          <Circle cx={cx} cy={cy} r={Math.min(width, height) * 0.32} color="transparent">
            <RadialGradient
              c={vec(cx, cy)}
              r={Math.min(width, height) * 0.33}
              colors={['#F59E0B00', '#F59E0B44', '#F59E0B00']}
            />
          </Circle>
          <Circle cx={cx} cy={cy} r={haloR} color="transparent">
            <RadialGradient
              c={vec(cx, cy)}
              r={Math.min(width, height) * 0.4}
              colors={['#FF3B6B00', '#FF3B6B55', '#FF3B6B00']}
            />
          </Circle>
        </>
      )}
    </Canvas>
  );
}

const STATE_GLOW_COLOR: Record<AppState, string> = {
  idle: '#00F5FF',
  listening: '#00F5FF',
  processing: '#7B2FFF',
  speaking: '#00FF88',
  settings: '#F59E0B',
  error: '#FF3B6B',
};
