import { AccessibilityInfo, AccessibilityRole, findNodeHandle } from 'react-native';
import { settleWithin } from '../lib/timeout';
import { diagnostics } from './diagnostics';

// iOS won't let an app turn VoiceOver off, so Tyto takes turns with it.

// For a button that starts Tyto talking or listening: iOS keeps VoiceOver from
// speaking over what follows. React Native supports it but leaves it out of
// its types. (Apple's "direct touch" isn't used because people may have to
// turn it on for each app, and VoiceOver keeps reminding them to.)
export const STARTS_AUDIO = 'startsMedia' as AccessibilityRole;

const DEFAULT_WAIT_MS = 1200;
const MIN_ADAPTIVE_MS = 1200;
const MAX_ADAPTIVE_MS = 4000;
const POST_ANNOUNCEMENT_GAP_MS = 150;
const DUPLICATE_ANNOUNCEMENT_MS = 900;

let activeAnnouncement: Promise<void> | null = null;
let lastAnnounced = { text: '', key: '', at: 0 };

export async function isVoiceOverEnabled(): Promise<boolean> {
  let on = false;
  try {
    await settleWithin(
      AccessibilityInfo.isScreenReaderEnabled().then((v) => { on = Boolean(v); }),
      300,
    );
  } catch {
    return false;
  }
  return on;
}

function estimateVoiceOverMs(spokenLabel?: string, maxMs = MAX_ADAPTIVE_MS): number {
  if (!spokenLabel || !spokenLabel.trim()) return DEFAULT_WAIT_MS;
  const words = spokenLabel.trim().split(/\s+/).length;
  // Accommodate slower VoiceOver speaking rates (~260ms/word + focus settle).
  return Math.max(MIN_ADAPTIVE_MS, Math.min(maxMs, 500 + words * 260));
}

// iOS says which announcement ended. Another one ending tells us nothing.
function isAbout(event: any, text?: string): boolean {
  return typeof event?.announcement !== 'string' || event.announcement === text;
}

export interface VoiceOverWaitOptions {
  // The focused accessibility label/hint VoiceOver is expected to speak.
  spokenLabel?: string;
  // Resolve early when iOS emits 'announcementFinished'.
  waitForAnnouncement?: boolean;
  // Upper bound so a missed iOS event can never stall the UI.
  maxMs?: number;
}

// Wait for VoiceOver to finish reading a newly focused element or active
// announcement before Tyto speaks or opens the microphone. Zero pause when
// VoiceOver is off.
export async function letVoiceOverFinish(opts: VoiceOverWaitOptions = {}): Promise<void> {
  const on = await isVoiceOverEnabled();
  if (!on) return;

  const startedAt = Date.now();
  if (activeAnnouncement) {
    await settleWithin(activeAnnouncement, opts.maxMs ?? MAX_ADAPTIVE_MS);
  }

  const waitMs = estimateVoiceOverMs(opts.spokenLabel, opts.maxMs);
  await new Promise<void>((resolve) => {
    let settled = false;
    let sub: { remove?: () => void } | null = null;
    let gapTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (gapTimer) clearTimeout(gapTimer);
      try { sub?.remove?.(); } catch {}
      resolve();
    };

    const timer = setTimeout(finish, waitMs);

    if (opts.waitForAnnouncement && typeof AccessibilityInfo.addEventListener === 'function') {
      try {
        sub = AccessibilityInfo.addEventListener('announcementFinished', (e: any) => {
          if (settled || !isAbout(e, opts.spokenLabel)) return;
          gapTimer = setTimeout(finish, POST_ANNOUNCEMENT_GAP_MS);
        });
      } catch {}
    }
  });
  diagnostics.record({ kind: 'voiceover_wait', durationMs: Date.now() - startedAt });
}

// Wait only if a Tyto-initiated VoiceOver announcement is currently in flight,
// preventing TTS or the microphone from overlapping with system speech.
export async function waitForVoiceOverSilence(maxMs = MAX_ADAPTIVE_MS): Promise<void> {
  if (!activeAnnouncement) return;
  const startedAt = Date.now();
  await settleWithin(activeAnnouncement, maxMs);
  diagnostics.record({ kind: 'voiceover_wait', durationMs: Date.now() - startedAt });
}

// Announce text through VoiceOver and track completion via iOS's
// 'announcementFinished' event (with a safe ceiling and duplicate suppression).
export async function announceForVoiceOver(text: string, dedupeKey?: string): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  // Claimed before anything is awaited, so that a wait asked for meanwhile
  // includes it, along with whatever was already being said.
  let done!: () => void;
  const mine = new Promise<void>((resolve) => { done = resolve; });
  const all: Promise<void> = Promise.all([activeAnnouncement, mine]).then(() => {
    if (activeAnnouncement === all) activeAnnouncement = null;
  });
  activeAnnouncement = all;
  try {
    await announce(clean, dedupeKey);
  } finally {
    done();
  }
}

async function announce(clean: string, dedupeKey?: string): Promise<void> {
  if (!(await isVoiceOverEnabled())) return;

  const now = Date.now();
  const key = dedupeKey ?? clean.toLowerCase();
  if (lastAnnounced.key === key && now - lastAnnounced.at < DUPLICATE_ANNOUNCEMENT_MS) {
    return;
  }
  lastAnnounced = { text: clean, key, at: now };

  const ceilingMs = Math.max(1500, Math.min(6000, 600 + clean.split(/\s+/).length * 280));
  await new Promise<void>((resolve) => {
    let settled = false;
    let sub: { remove?: () => void } | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sub?.remove?.(); } catch {}
      resolve();
    };
    const timer = setTimeout(finish, ceilingMs);
    if (typeof AccessibilityInfo.addEventListener === 'function') {
      try {
        sub = AccessibilityInfo.addEventListener('announcementFinished', (e: any) => {
          if (isAbout(e, clean)) finish();
        });
      } catch {}
    }
    try {
      AccessibilityInfo.announceForAccessibility?.(clean);
    } catch {
      finish();
    }
  });
}

export function _resetVoiceOverForTest(): void {
  activeAnnouncement = null;
  lastAnnounced = { text: '', key: '', at: 0 };
}

// Restore VoiceOver focus after returning from Google OAuth consent, Settings,
// cancellation, or app backgrounding.
export function focusForVoiceOver(ref: { current: any } | null): void {
  try {
    const tag = ref?.current ? findNodeHandle(ref.current) : null;
    if (tag != null) AccessibilityInfo.setAccessibilityFocus?.(tag);
  } catch {}
}
