/**
 * ParticleField — 3D Fibonacci sphere orb, SVG-rendered for Expo Go compatibility.
 * Each state drives rotation speed, sphere radius, color palette, and surface displacement.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, RadialGradient, Stop, Rect } from 'react-native-svg';
import { AppState, STATE_COLORS } from '../design/tokens';

// ─── State configs (match design token orbStates) ─────────────────────────────

interface OrbConfig {
  R: number;        // sphere radius in canvas px (at 390w)
  rotY: number;     // radians per second around Y axis
  colors: string[];
  glowColor: string | null;
  surfaceAmp: number; // FBM displacement amplitude
}

const ORB_CONFIGS: Record<AppState, OrbConfig> = {
  idle: {
    R: 90, rotY: 0.0035,
    colors: ['#2818A0', '#0090C8', '#5030B0'],
    glowColor: null, surfaceAmp: 4,
  },
  listening: {
    R: 96, rotY: 0.010,
    colors: ['#00F5FF', '#00C8D4', '#A0F8FF'],
    glowColor: '#00F5FF', surfaceAmp: 22,
  },
  processing: {
    R: 84, rotY: 0.022,
    colors: ['#FFB340', '#FF8A00', '#FFD050'],
    glowColor: '#FFB340', surfaceAmp: 5,
  },
  speaking: {
    R: 102, rotY: 0.005,
    colors: ['#00FF88', '#00C664', '#5AFFAC'],
    glowColor: '#00FF88', surfaceAmp: 26,
  },
  settings: {
    R: 84, rotY: 0.012,
    colors: ['#FFB340', '#CC8E30', '#FFD080'],
    glowColor: '#FFB340', surfaceAmp: 6,
  },
  error: {
    R: 80, rotY: 0.030,
    colors: ['#FF3B6B', '#CC2050', '#FF6090'],
    glowColor: '#FF3B6B', surfaceAmp: 8,
  },
};

// ─── Particle geometry (computed once) ───────────────────────────────────────

interface SpherePoint {
  nx: number; ny: number; nz: number;
  r: number;          // dot radius
  colorIdx: number;
}

const N_PARTICLES = 200;

function buildSphere(n: number, colors: string[]): SpherePoint[] {
  const phi = Math.PI * (3 - Math.sqrt(5)); // golden angle
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - (i / (n - 1)) * 2;
    const rho = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = phi * i;
    return {
      nx: Math.cos(theta) * rho,
      ny: y,
      nz: Math.sin(theta) * rho,
      r: 0.8 + Math.random() * 1.4,
      colorIdx: i % colors.length,
    };
  });
}

// ─── Math helpers ─────────────────────────────────────────────────────────────

function fbm(nx: number, ny: number, nz: number, t: number, amp: number): number {
  return amp * (
    Math.sin(nx * 3.7 + t * 0.8) * Math.cos(ny * 2.9 + t * 0.5) +
    0.5 * Math.sin(nz * 5.1 + t * 1.2) * Math.cos(nx * 4.3 + t * 0.9)
  );
}

// ─── Projected particle ───────────────────────────────────────────────────────

interface Projected {
  x: number; y: number;
  opacity: number;
  size: number;
  z: number;
  colorIdx: number;
}

function project(
  p: SpherePoint,
  cosA: number, sinA: number,
  R: number, surfaceAmp: number, t: number,
  cx: number, cy: number,
): Projected {
  // Y-axis rotation
  const rx = p.nx * cosA - p.nz * sinA;
  const ry = p.ny;
  const rz = p.nx * sinA + p.nz * cosA;

  // Surface displacement
  const disp = fbm(rx, ry, rz, t, surfaceAmp);
  const Reff = R + disp;

  // Perspective
  const fov = 420;
  const scale = fov / (fov + rz * Reff * 0.5);
  const x = cx + rx * Reff * scale;
  const y = cy + ry * Reff * scale;

  // Depth → opacity & size (back hemisphere dims out)
  const depth = (rz + 1) / 2; // 0=back 1=front
  const opacity = depth < 0.18 ? 0 : 0.15 + depth * 0.85;
  const size = p.r * (0.4 + depth * 0.6);

  return { x, y, opacity, size, z: rz, colorIdx: p.colorIdx };
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  state: AppState;
  width: number;
  height: number;
}

const TARGET_FPS = 30;
const FRAME_MS = 1000 / TARGET_FPS;

export default function ParticleField({ state, width, height }: Props) {
  const cx = width / 2;
  const cy = height / 2;

  const configRef = useRef(ORB_CONFIGS[state]);
  const sphereRef = useRef<SpherePoint[]>([]);
  const rotAngleRef = useRef(0);
  const lastFrameRef = useRef(0);
  const startRef = useRef(Date.now());
  const rafRef = useRef<number | null>(null);

  const [projected, setProjected] = useState<Projected[]>([]);

  // Rebuild sphere when state changes (new color palette)
  useEffect(() => {
    const cfg = ORB_CONFIGS[state];
    configRef.current = cfg;
    sphereRef.current = buildSphere(N_PARTICLES, cfg.colors);
    startRef.current = Date.now();
  }, [state]);

  // Animation loop
  useEffect(() => {
    sphereRef.current = buildSphere(N_PARTICLES, ORB_CONFIGS[state].colors);

    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      if (now - lastFrameRef.current < FRAME_MS) return;
      lastFrameRef.current = now;

      const cfg = configRef.current;
      const t = (Date.now() - startRef.current) / 1000;
      const dt = FRAME_MS / 1000;
      rotAngleRef.current += cfg.rotY * dt * 60; // 60 = normalise to 60fps basis

      const cosA = Math.cos(rotAngleRef.current);
      const sinA = Math.sin(rotAngleRef.current);

      const pts: Projected[] = sphereRef.current.map(p =>
        project(p, cosA, sinA, cfg.R, cfg.surfaceAmp, t, cx, cy)
      );

      // Sort back-to-front so front particles render on top
      pts.sort((a, b) => a.z - b.z);

      setProjected(pts);
    };

    rafRef.current = requestAnimationFrame(loop);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); };
  }, [cx, cy, state]);

  const cfg = ORB_CONFIGS[state];
  const glowColor = cfg.glowColor ?? STATE_COLORS[state];
  const glowR = Math.min(width, height) * 0.42;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={height}>
        <Defs>
          <RadialGradient id="orbGlow" cx="50%" cy="50%" r="50%">
            <Stop offset="0%"   stopColor={glowColor} stopOpacity={0.22} />
            <Stop offset="60%"  stopColor={glowColor} stopOpacity={0.06} />
            <Stop offset="100%" stopColor={glowColor} stopOpacity={0} />
          </RadialGradient>
        </Defs>

        {/* Background */}
        <Rect x={0} y={0} width={width} height={height} fill="#0A0A0F" />

        {/* Ambient glow around orb center */}
        <Circle cx={cx} cy={cy} r={glowR} fill="url(#orbGlow)" />

        {/* Depth-sorted particles */}
        {projected.map((p, i) => (
          <Circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={Math.max(0.3, p.size)}
            fill={cfg.colors[p.colorIdx]}
            opacity={p.opacity}
          />
        ))}
      </Svg>
    </View>
  );
}
