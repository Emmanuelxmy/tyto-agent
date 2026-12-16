import * as Speech from 'expo-speech';
import { createStore, useStore } from '../lib/store';
import { KEYS, readKey, writeKey } from '../lib/secure';

export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface VoiceSettings {
  speed: number;
  voiceId?: string;
}

export const voiceStore = createStore<VoiceSettings>({ speed: 1 });
export const useVoiceSettings = () => useStore(voiceStore);

let voices: Speech.Voice[] = [];

export function deviceLocale(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    if (/^en[-_]/i.test(locale)) return locale.replace('_', '-');
  } catch {}
  return 'en-US';
}

// Best voices first: premium, then enhanced, then the rest; the device's own
// English variant before other accents. Apple's novelty voices (Bells,
// Bubbles, Zarvox…) are dropped — nobody wants their email read by Bahh.
export function rankVoices(all: Speech.Voice[], locale: string): Speech.Voice[] {
  const quality = (v: Speech.Voice) =>
    /premium/i.test(v.identifier) ? 0 : v.quality === 'Enhanced' || /enhanced/i.test(v.identifier) ? 1 : 2;
  const seen = new Set<string>();
  return all
    .filter((v) => /^en[-_]/i.test(v.language ?? '') && !/speech\.synthesis\.voice/i.test(v.identifier))
    .sort((a, b) => {
      const q = quality(a) - quality(b);
      if (q) return q;
      const la = a.language.replace('_', '-') === locale ? 0 : 1;
      const lb = b.language.replace('_', '-') === locale ? 0 : 1;
      return la - lb || a.name.localeCompare(b.name);
    })
    .filter((v) => {
      const key = `${v.name}|${v.language}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export async function loadVoiceSettings(): Promise<void> {
  const [savedSpeed, savedVoice] = await Promise.all([readKey(KEYS.voiceSpeed), readKey(KEYS.voiceId)]);
  try {
    voices = rankVoices(await Speech.getAvailableVoicesAsync(), deviceLocale());
  } catch {
    voices = [];
  }
  const speed = Number(savedSpeed);
  // A saved voice that's no longer installed makes iOS silently refuse to
  // speak, so only keep it if it still exists.
  const saved = savedVoice && voices.some((v) => v.identifier === savedVoice) ? savedVoice : undefined;
  const best = voices[0] && (/premium|enhanced/i.test(voices[0].identifier) || voices[0].quality === 'Enhanced') ? voices[0].identifier : undefined;
  voiceStore.set({
    speed: (SPEEDS as readonly number[]).includes(speed) ? speed : 1,
    voiceId: saved ?? best,
  });
}

export function voiceIsInstalled(id: string | undefined): boolean {
  return !id || voices.length === 0 || voices.some((v) => v.identifier === id);
}

async function setSpeed(next: number) {
  voiceStore.set((s) => ({ ...s, speed: next }));
  await writeKey(KEYS.voiceSpeed, String(next));
}

// Returns the new speed, or null when already at the limit.
export async function faster(): Promise<number | null> {
  const i = SPEEDS.indexOf(voiceStore.get().speed as (typeof SPEEDS)[number]);
  if (i >= SPEEDS.length - 1) return null;
  await setSpeed(SPEEDS[Math.max(0, i + 1)]);
  return voiceStore.get().speed;
}

export async function slower(): Promise<number | null> {
  const i = SPEEDS.indexOf(voiceStore.get().speed as (typeof SPEEDS)[number]);
  if (i === 0) return null;
  await setSpeed(SPEEDS[i < 0 ? 1 : i - 1]);
  return voiceStore.get().speed;
}

// Cycles through installed voices; returns the new voice's name.
export async function nextVoice(): Promise<string | null> {
  if (voices.length < 2) return null;
  const current = voices.findIndex((v) => v.identifier === voiceStore.get().voiceId);
  const next = voices[(current + 1) % voices.length];
  voiceStore.set((s) => ({ ...s, voiceId: next.identifier }));
  await writeKey(KEYS.voiceId, next.identifier);
  return next.name;
}
