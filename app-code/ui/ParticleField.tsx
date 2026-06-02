/**
 * ParticleField v4 — Full-screen Particle Ocean.
 * Ported from Tyto Ocean.html design prototype.
 *
 * Low-angle 3D camera above a wave-displaced particle sheet.
 * Voice states change wave function + color, never geometry.
 * Tiered particle counts for graceful degradation.
 */
import React, { useEffect, useRef, useState, useMemo, MutableRefObject } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';
import { AppState, COLORS } from '../design/tokens';

// ─── Types ───────────────────────────────────────────────────────────────────

type RGB = [number, number, number];
interface OceanPalette { trough: RGB; crest: RGB; highlight: RGB; }

// ─── State palettes (from design) ────────────────────────────────────────────

const PALETTES: Record<string, OceanPalette> = {
  idle:      { trough: [30,26,22],  crest: [120,105,85],  highlight: [200,175,135] },
  listening: { trough: [40,30,22],  crest: [232,175,115], highlight: [255,220,170] },
  thinking:  { trough: [22,32,48],  crest: [110,155,210], highlight: [205,225,250] },
  speaking:  { trough: [44,28,22],  crest: [225,130,100], highlight: [255,195,155] },
};

function paletteKey(s: AppState): string {
  if (s === 'processing') return 'thinking';
  if (s === 'auth' || s === 'onboarding' || s === 'settings') return 'idle';
  if (s === 'error') return 'speaking';
  return s;
}

// ─── Camera (from design — low angle above ocean surface) ────────────────────

const CAM_H     = 0.55;
const CAM_PITCH = 0.22;   // ~12.6° look-down
const sinP = Math.sin(CAM_PITCH);
const cosP = Math.cos(CAM_PITCH);
const WORLD_NEAR_Z = 0.30;
const WORLD_FAR_Z  = 14.0;
const CENTER_Z     = 3.0;  // ripple epicenter

// ─── Tier detection ──────────────────────────────────────────────────────────

const TIER_CONFIG = {
  high: { cols: 28, rows: 22, dust: 40 },
  mid:  { cols: 22, rows: 17, dust: 25 },
  low:  { cols: 16, rows: 12, dust: 15 },
};

function detectTier(w: number, h: number): 'high' | 'mid' | 'low' {
  const px = w * h;
  if (px >= 380000) return 'high';
  if (px >= 280000) return 'mid';
  return 'low';
}

// ─── Particle types ──────────────────────────────────────────────────────────

interface SurfParticle {
  kind: 'surf';
  wx: number; wz: number;
  baseSize: number;
  phase: number;
}

interface DustParticle {
  kind: 'dust';
  wx: number; wz: number; wy0: number;
  baseSize: number;
  phase: number;
  drift: number;
}

type OceanParticle = SurfParticle | DustParticle;

// ─── Grid builder ────────────────────────────────────────────────────────────

function visibleHalfW(wz: number, focal: number, screenW: number) {
  return (screenW * 0.5 + 24) * wz / focal;
}

function buildGrid(
  cols: number, rows: number, dustCount: number,
  focal: number, screenW: number,
): OceanParticle[] {
  const particles: OceanParticle[] = [];

  for (let r = 0; r < rows; r++) {
    const rf = r / (rows - 1);
    const zCurve = Math.pow(rf, 1.8);
    const wz = WORLD_NEAR_Z + zCurve * (WORLD_FAR_Z - WORLD_NEAR_Z);
    const hw = visibleHalfW(wz, focal, screenW);
    for (let c = 0; c < cols; c++) {
      const cf = (c + 0.5) / cols;
      const wx = (cf - 0.5) * 2 * hw;
      particles.push({
        kind: 'surf',
        wx: wx + (Math.random() - 0.5) * (hw / cols) * 1.2,
        wz: wz + (Math.random() - 0.5) * 0.04,
        baseSize: 0.65 + Math.random() * 0.85,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  for (let i = 0; i < dustCount; i++) {
    const wz = WORLD_NEAR_Z + Math.random() * (WORLD_FAR_Z - WORLD_NEAR_Z);
    const hw = visibleHalfW(wz, focal, screenW);
    particles.push({
      kind: 'dust',
      wx: (Math.random() - 0.5) * 2 * hw,
      wz,
      wy0: 0.10 + Math.random() * 0.55,
      baseSize: 0.4 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      drift: (Math.random() - 0.5) * 0.12,
    });
  }

  return particles;
}

// ─── Projection ──────────────────────────────────────────────────────────────

interface ProjResult { x: number; y: number; invZ: number; cz: number; }

function projectPoint(
  wx: number, wy: number, wz: number,
  focal: number, sw: number, sh: number,
): ProjResult | null {
  const ry = wy - CAM_H;
  const cy = ry * cosP + wz * sinP;
  const cz = -ry * sinP + wz * cosP;
  if (cz < 0.05) return null;
  const inv = 1 / cz;
  return {
    x: sw * 0.5 + focal * wx * inv,
    y: sh * 0.5 - focal * cy * inv,
    invZ: inv,
    cz,
  };
}

// ─── Wave function (exact port from design) ──────────────────────────────────

function waveAt(
  wx: number, wz: number, t: number, mode: string,
  voiceAmp: number, ripplePhase: number, rippleEnergy: number,
): number {
  const ambient =
      0.13 * Math.sin(wx * 1.05 + t * 0.45) * Math.cos(wz * 0.85 + t * 0.30)
    + 0.10 * Math.sin(wx * 0.55 - wz * 0.40 + t * 0.22)
    + 0.06 * Math.sin(wz * 1.55 - t * 0.32 + wx * 0.35);

  if (mode === 'idle') return ambient * 0.65;

  if (mode === 'listening') {
    const dx = wx, dz = wz - CENTER_Z;
    const d  = Math.sqrt(dx * dx + dz * dz);
    const ring = Math.sin((d / 0.9 - ripplePhase * 2.2) * Math.PI * 2);
    const decay = Math.exp(-d * 0.30);
    const ripple = ring * decay * rippleEnergy * 0.75;
    const bulge = voiceAmp * 0.22 * Math.exp(-d * 0.35);
    return ambient + ripple + bulge;
  }

  if (mode === 'thinking') {
    const sweep = 0.32 * Math.sin(wx * 0.95 + wz * 0.75 - t * 1.05);
    const cross = 0.14 * Math.sin(wx * 1.5 - wz * 0.45 - t * 0.65 + 1.2);
    const dx = wx, dz = wz - CENTER_Z;
    const d  = Math.sqrt(dx * dx + dz * dz);
    const centerPulse = (0.10 + voiceAmp * 0.18) * Math.sin(t * 1.6) * Math.exp(-d * 0.45);
    return ambient * 0.45 + sweep + cross + centerPulse;
  }

  if (mode === 'speaking') {
    const dx = wx, dz = wz - CENTER_Z;
    const d  = Math.sqrt(dx * dx + dz * dz);
    const bulge = (voiceAmp - 0.3) * 0.38 * Math.exp(-d * 0.35);
    const ring  = Math.sin(d / 0.75 - ripplePhase * 2.8) * Math.exp(-d * 0.30);
    const ringScaled = ring * (0.22 + voiceAmp * 0.55);
    const sweep = 0.20 * Math.sin(wx * 0.85 - t * 1.75) * (0.4 + voiceAmp * 1.1);
    return ambient * 0.55 + bulge + ringScaled + sweep;
  }

  return ambient;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0],b[0],t), lerp(a[1],b[1],t), lerp(a[2],b[2],t)];
}
function clamp(v: number, lo: number, hi: number) { return v < lo ? lo : v > hi ? hi : v; }
function smoothstep(t: number) { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); }

// ─── Drawn dot ───────────────────────────────────────────────────────────────

interface DrawnDot { x: number; y: number; r: number; color: string; alpha: number; }

// ─── Engine state ────────────────────────────────────────────────────────────

interface OceanEngine {
  frameT: number;
  mode: string;
  modePrev: string;
  modeT: number;
  voiceAmp: number;
  voiceTgt: number;
  ripplePhase: number;
  rippleEnergy: number;
}

// ─── Component ───────────────────────────────────────────────────────────────

interface Props {
  state: AppState;
  width: number;
  height: number;
  held?: boolean;
  authMode?: boolean;
  voiceAmplitudeRef?: MutableRefObject<number>;
}

const TARGET_FPS = 30;
const FRAME_MS   = 1000 / TARGET_FPS;

export default function ParticleField({
  state, width, height, voiceAmplitudeRef,
}: Props) {
  const FOCAL = width * 0.718;
  const tier  = useMemo(() => detectTier(width, height), [width, height]);
  const cfg   = TIER_CONFIG[tier];

  const gridRef = useRef<OceanParticle[]>(
    buildGrid(cfg.cols, cfg.rows, cfg.dust, FOCAL, width),
  );
  const engRef = useRef<OceanEngine>({
    frameT: 0,
    mode: paletteKey(state),
    modePrev: paletteKey(state),
    modeT: 1,
    voiceAmp: 0, voiceTgt: 0,
    ripplePhase: 0, rippleEnergy: 0,
  });

  const lastFrameRef = useRef(0);
  const voiceAmpRef  = useRef(voiceAmplitudeRef);
  useEffect(() => { voiceAmpRef.current = voiceAmplitudeRef; }, [voiceAmplitudeRef]);

  // State change → start color/wave transition
  useEffect(() => {
    const eng = engRef.current;
    const key = paletteKey(state);
    if (key !== eng.mode) {
      eng.modePrev = eng.mode;
      eng.mode = key;
      eng.modeT = 0;
    }
  }, [state]);

  const [frame, setFrame] = useState<DrawnDot[]>([]);

  useEffect(() => {
    let rafId: number;
    let prevNow = performance.now();

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      if (now - lastFrameRef.current < FRAME_MS) return;
      lastFrameRef.current = now;

      const dt = Math.min(0.06, (now - prevNow) / 1000);
      prevNow = now;

      const eng = engRef.current;
      eng.frameT += dt;
      const t    = eng.frameT;
      const mode = eng.mode;

      // ── Transition morph ──
      eng.modeT = Math.min(1, eng.modeT + dt * 1.7);
      const mE = smoothstep(eng.modeT);

      // ── Voice amplitude — always read from external ref (pumped by useIrisLoop) ──
      const extAmp = voiceAmpRef.current?.current ?? 0;
      eng.voiceTgt = extAmp;
      eng.voiceAmp += (eng.voiceTgt - eng.voiceAmp) * 0.22;

      eng.ripplePhase += dt * (mode === 'speaking' ? 0.55 : 0.42);
      const targetEnergy =
        mode === 'listening' ? eng.voiceAmp
        : mode === 'speaking' ? 0.35 + eng.voiceAmp * 0.7
        : 0;
      eng.rippleEnergy += (targetEnergy - eng.rippleEnergy) * 0.10;

      // ── Palette interpolation ──
      const P  = PALETTES[mode] || PALETTES.idle;
      const Pp = PALETTES[eng.modePrev] || PALETTES.idle;
      const trough    = lerpRGB(Pp.trough,    P.trough,    mE);
      const crest     = lerpRGB(Pp.crest,     P.crest,     mE);
      const highlight = lerpRGB(Pp.highlight, P.highlight, mE);

      // ── Render surface (back → front) ──
      const particles = gridRef.current;
      const surfCount = cfg.cols * cfg.rows;
      const drawn: DrawnDot[] = [];

      for (let i = surfCount - 1; i >= 0; i--) {
        const p = particles[i] as SurfParticle;

        let wy: number;
        if (eng.modeT < 1) {
          const a = waveAt(p.wx, p.wz, t, eng.modePrev, eng.voiceAmp, eng.ripplePhase, eng.rippleEnergy);
          const b = waveAt(p.wx, p.wz, t, mode, eng.voiceAmp, eng.ripplePhase, eng.rippleEnergy);
          wy = lerp(a, b, mE);
        } else {
          wy = waveAt(p.wx, p.wz, t, mode, eng.voiceAmp, eng.ripplePhase, eng.rippleEnergy);
        }
        wy += Math.sin(t * 0.7 + p.phase) * 0.004;

        const pr = projectPoint(p.wx, wy, p.wz, FOCAL, width, height);
        if (!pr) continue;
        if (pr.x < -10 || pr.x > width + 10 || pr.y < -10 || pr.y > height + 10) continue;

        const peakness = clamp((wy + 0.25) / 0.70, 0, 1);

        let tone: RGB;
        if (peakness < 0.65) tone = lerpRGB(trough, crest, peakness / 0.65);
        else tone = lerpRGB(crest, highlight, (peakness - 0.65) / 0.35);

        const sz = p.baseSize * pr.invZ * 2.4;
        if (sz < 0.20) continue;

        const depthFade = clamp(
          (WORLD_FAR_Z - pr.cz) / (WORLD_FAR_Z - WORLD_NEAR_Z), 0, 1,
        );
        const alpha = (0.25 + peakness * 0.75) * (0.18 + depthFade * 0.82);
        if (alpha < 0.03) continue;

        drawn.push({
          x: pr.x, y: pr.y,
          r: Math.max(0.3, sz),
          color: `rgb(${tone[0]|0},${tone[1]|0},${tone[2]|0})`,
          alpha: Math.min(1, alpha),
        });
      }

      // ── Dust (floating above surface) ──
      for (let i = surfCount; i < particles.length; i++) {
        const p = particles[i] as DustParticle;
        const wy = p.wy0 + Math.sin(t * 0.4 + p.phase) * 0.06;
        const wx = p.wx + Math.sin(t * 0.18 + p.phase * 2) * p.drift;
        const pr = projectPoint(wx, wy, p.wz, FOCAL, width, height);
        if (!pr) continue;
        if (pr.x < -6 || pr.x > width + 6 || pr.y < -6 || pr.y > height + 6) continue;

        const sz = p.baseSize * pr.invZ * 1.8;
        if (sz < 0.15) continue;
        const depthFade = clamp(
          (WORLD_FAR_Z - pr.cz) / (WORLD_FAR_Z - WORLD_NEAR_Z), 0, 1,
        );
        const baseDust = mode === 'idle' ? 0.10
                       : mode === 'thinking' ? 0.13 : 0.18;

        drawn.push({
          x: pr.x, y: pr.y,
          r: Math.max(0.3, sz),
          color: `rgb(${crest[0]|0},${crest[1]|0},${crest[2]|0})`,
          alpha: Math.min(1, baseDust * depthFade),
        });
      }

      setFrame(drawn);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [FOCAL, width, height, cfg]);

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={width} height={height}>
        <Rect x={0} y={0} width={width} height={height} fill="#0E0B07" />
        {frame.map((d, i) => (
          <Circle
            key={i}
            cx={d.x} cy={d.y} r={d.r}
            fill={d.color}
            fillOpacity={d.alpha}
          />
        ))}
      </Svg>
    </View>
  );
}
