import * as Speech from 'expo-speech';
import { createStore, useStore } from '../lib/store';
import { KEYS, readKey, writeKey } from '../lib/secure';
import { type VoiceOption, voiceOptions } from './voices';

export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface VoiceSettings {
  speed: number;
  voiceId?: string;
  // Optional user-selected speech recognition locale (e.g. 'en-CA', 'en-GB', 'en-US').
  recognitionLocale?: string;
}

export const voiceStore = createStore<VoiceSettings>({ speed: 1 });
export const useVoiceSettings = () => useStore(voiceStore);

let voices: Speech.Voice[] = [];
let options: VoiceOption[] = [];
// Every voice iOS listed, including copies the menus above leave out.
let installedIds = new Set<string>();
let supportedRecognitionLocales: string[] | null = null;

// Sanitize Intl locale (strips Unicode extensions like "-u-hc-h12" and converts
// underscores to hyphens) so SFSpeechRecognizer's exact-match locale resolver
// never rejects a valid English variant with "language-not-supported".
export function sanitizeLocaleTag(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/_/g, '-').split('-u-')[0];
  const m = cleaned.match(/^([a-z]{2})(?:-([A-Z]{2}|[a-z]{2}))?/i);
  if (!m) return null;
  const lang = m[1].toLowerCase();
  const region = m[2] ? m[2].toUpperCase() : '';
  return region ? `${lang}-${region}` : lang;
}

export function deviceLocale(): string {
  try {
    const raw = Intl.DateTimeFormat().resolvedOptions().locale;
    const clean = sanitizeLocaleTag(raw);
    if (clean && /^en(?:-|$)/i.test(clean)) return clean.includes('-') ? clean : 'en-US';
  } catch {}
  return 'en-US';
}

export function recognitionLocale(): string {
  const preferred = sanitizeLocaleTag(voiceStore.get().recognitionLocale);
  if (preferred) return preferred;
  const base = deviceLocale();
  if (supportedRecognitionLocales?.length) {
    const exact = supportedRecognitionLocales.find((l) => l.toLowerCase() === base.toLowerCase());
    if (exact) return exact;
    const prefix = base.split('-')[0].toLowerCase();
    const fallback = supportedRecognitionLocales.find((l) => l.toLowerCase() === `${prefix}-us`)
      ?? supportedRecognitionLocales.find((l) => l.toLowerCase().startsWith(`${prefix}-`));
    if (fallback) return fallback;
  }
  return base;
}

export function setRecognitionLocale(locale: string | undefined): void {
  const clean = sanitizeLocaleTag(locale);
  voiceStore.set((s) => ({ ...s, recognitionLocale: clean ?? undefined }));
}

export async function refreshSupportedRecognitionLocales(nativeMod?: { getSupportedLocales?: (opts: any) => Promise<{ locales?: string[]; installedLocales?: string[] }> }): Promise<string[]> {
  try {
    const res = await nativeMod?.getSupportedLocales?.({});
    const list = res?.installedLocales?.length ? res.installedLocales : res?.locales;
    if (Array.isArray(list) && list.length) {
      supportedRecognitionLocales = list.map((l) => l.replace(/_/g, '-'));
      return supportedRecognitionLocales;
    }
  } catch {}
  return supportedRecognitionLocales ?? [];
}

export function _resetRecognitionLocalesForTest(): void {
  supportedRecognitionLocales = null;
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
    const all = await Speech.getAvailableVoicesAsync();
    voices = rankVoices(all, deviceLocale());
    options = voiceOptions(all, deviceLocale());
    installedIds = new Set(all.map((v) => v.identifier));
  } catch {
    voices = [];
    options = [];
    installedIds = new Set();
  }
  const speed = Number(savedSpeed);
  // A saved voice that's no longer installed makes iOS silently refuse to
  // speak, so only keep it if it still exists. An empty list proves nothing
  // (speaker.ts retries in the default voice if it can't be used).
  const saved = savedVoice && voiceIsInstalled(savedVoice) ? savedVoice : undefined;
  const best = voices[0] && (/premium|enhanced/i.test(voices[0].identifier) || voices[0].quality === 'Enhanced') ? voices[0].identifier : undefined;
  voiceStore.set({
    speed: (SPEEDS as readonly number[]).includes(speed) ? speed : 1,
    voiceId: saved ?? best,
  });
  kept = saved ?? best;
  previous = undefined;
}

// The voice kept before this one, for "go back to the previous voice". It can
// have been chosen out loud or on screen; samples in between don't count.
let kept: string | undefined;
let previous: string | undefined;
function keep(id: string | undefined): void {
  if (id !== kept) previous = kept;
  kept = id;
}
export const previousVoiceId = () => (previous && installedIds.has(previous) ? previous : undefined);

export function voiceIsInstalled(id: string | undefined): boolean {
  return !id || installedIds.size === 0 || installedIds.has(id);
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

// The installed English voices, best first.
export function installedVoices(): VoiceOption[] {
  return [...options];
}

export function currentVoiceId(): string | undefined {
  return voiceStore.get().voiceId;
}

// Heard straight away, kept only if chosen. Undefined means iOS's default.
export function previewVoice(id: string | undefined): void {
  voiceStore.set((s) => ({ ...s, voiceId: id }));
}

// Their choice, kept between launches. A voice that has since been removed
// is ignored on the next launch (see loadVoiceSettings), and speech that
// fails in a chosen voice is retried in the default one (speaker.ts).
export async function chooseVoice(id: string | undefined): Promise<void> {
  keep(id);
  voiceStore.set((s) => ({ ...s, voiceId: id }));
  if (id) await writeKey(KEYS.voiceId, id);
}

// Cycles through installed voices; returns the new voice's name.
export async function nextVoice(): Promise<string | null> {
  if (voices.length < 2) return null;
  const current = voices.findIndex((v) => v.identifier === voiceStore.get().voiceId);
  const next = voices[(current + 1) % voices.length];
  keep(next.identifier);
  voiceStore.set((s) => ({ ...s, voiceId: next.identifier }));
  await writeKey(KEYS.voiceId, next.identifier);
  return next.name;
}
