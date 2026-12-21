import * as Haptics from 'expo-haptics';
import { createAudioPlayer, AudioPlayer } from 'expo-audio';
import { createStore } from '../lib/store';
import { settleWithin } from '../lib/timeout';
import { enterPlaybackSession } from './audioSession';

// Non-verbal signals. Optional sound and haptics let users distinguish
// listening, processing, speaking, and paused without verbal chatter.
export interface CueSettings {
  sound: boolean;
  haptics: boolean;
}

export const cueSettingsStore = createStore<CueSettings>({ sound: true, haptics: true });

export function setCueSettings(patch: Partial<CueSettings>): void {
  cueSettingsStore.set((s) => ({ ...s, ...patch }));
}

const SOURCES = {
  listen: require('../../assets/sounds/listen.wav'),
  end: require('../../assets/sounds/end.wav'),
};

// expo-audio switches the audio session off ~100ms after a sound ends. The
// listening chime is followed at once by the recognizer starting the mic, and
// a switch-off landing mid-start makes iOS throw "Input HW format is invalid",
// which crashes the app. So that chime leaves the session on.
const KEEP_SESSION: Record<keyof typeof SOURCES, boolean> = { listen: true, end: false };

const players: Partial<Record<keyof typeof SOURCES, AudioPlayer>> = {};

function player(name: keyof typeof SOURCES): AudioPlayer | null {
  try {
    players[name] ??= createAudioPlayer(SOURCES[name], { keepAudioSessionActive: KEEP_SESSION[name] });
    return players[name]!;
  } catch {
    return null;
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Active timers for the rising tactile send buildup, cleared the instant Gmail
// responds, the send is cancelled, or the app is backgrounded.
const sendTimers = new Set<ReturnType<typeof setTimeout>>();

function clearSendBuildup(): void {
  for (const timer of sendTimers) clearTimeout(timer);
  sendTimers.clear();
}

function scheduleBuildup(fn: () => void, ms: number): void {
  const timer = setTimeout(() => {
    sendTimers.delete(timer);
    fn();
  }, ms);
  sendTimers.add(timer);
}

// listen.wav is 180ms; end.wav is 200ms. Waiting 240ms ensures the chime
// finishes cleanly before AVAudioEngine starts recording (no chime feedback).
const CHIME_SETTLE_MS = 240;

// The mic opens once this returns, so it always does, chime or no chime. A
// sound that got stuck is dropped: playing it late would go into the open mic.
async function chime(name: keyof typeof SOURCES): Promise<void> {
  if (!cueSettingsStore.get().sound) return;
  const p = player(name);
  if (!p) return;
  let tooLate = false;
  const play = async () => {
    await enterPlaybackSession();
    await p.seekTo(0);
    if (tooLate) return;
    p.volume = 0.9;
    p.play();
    await delay(CHIME_SETTLE_MS);
  };
  await settleWithin(play(), 1500);
  tooLate = true;
}

// The "speak now" chime, played once the recognizer reports the microphone
// live. It must not touch the audio mode: switching to playback here would
// turn the open microphone off. expo-audio's play() only activates the session
// the recognizer already set up (playAndRecord, loudspeaker), so this is safe.
// Never awaited: nothing waits on the sound, and the mic is already hearing.
function chimeInPlace(name: keyof typeof SOURCES): void {
  if (!cueSettingsStore.get().sound) return;
  const p = player(name);
  if (!p) return;
  settleWithin((async () => {
    await p.seekTo(0);
    p.volume = 0.9;
    p.play();
  })(), 1000).catch(() => {});
}

function hapticImpact(style: Haptics.ImpactFeedbackStyle): void {
  if (!cueSettingsStore.get().haptics) return;
  Haptics.impactAsync(style).catch(() => {});
}

function hapticNotification(type: Haptics.NotificationFeedbackType): void {
  if (!cueSettingsStore.get().haptics) return;
  Haptics.notificationAsync(type).catch(() => {});
}

export const cues = {
  async listening(): Promise<void> {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    await chime('listen');
  },
  // The microphone is live: say so now. Speech from this moment on is kept.
  ready(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    chimeInPlace('listen');
  },
  // Used when the user just interrupted playback by tapping: haptic-only with
  // zero chime delay so the microphone opens immediately and first words are kept.
  interruptListen(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
  },
  thinking(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Soft);
  },
  async ended(): Promise<void> {
    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    await chime('end');
  },
  tap(): void {
    if (!cueSettingsStore.get().haptics) return;
    Haptics.selectionAsync().catch(() => {});
  },
  // Distinct, subtle tactile anchor when returning Home.
  home(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    setTimeout(() => {
      hapticImpact(Haptics.ImpactFeedbackStyle.Soft);
    }, 65);
  },
  // Stop any queued buildup beats (fast acceptance, failure, backgrounding).
  sendCancel(): void {
    clearSendBuildup();
  },
  // Gmail accepted a send. Called only by sendSignal, once per attempt.
  // A crisp Heavy release followed by iOS's unmistakable Success notification.
  success(): void {
    clearSendBuildup();
    hapticImpact(Haptics.ImpactFeedbackStyle.Heavy);
    setTimeout(() => {
      hapticNotification(Haptics.NotificationFeedbackType.Success);
    }, 95);
  },
  // A send was handed to Gmail: a rising 4-step tactile crescendo
  // (Soft -> Light -> Medium -> Rigid) that builds tension until Gmail answers.
  sendBegin(): void {
    clearSendBuildup();
    hapticImpact(Haptics.ImpactFeedbackStyle.Soft);
    scheduleBuildup(() => {
      hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    }, 105);
    scheduleBuildup(() => {
      hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    }, 210);
    scheduleBuildup(() => {
      hapticImpact(Haptics.ImpactFeedbackStyle.Rigid);
    }, 315);
  },
  // Still waiting on Gmail after the buildup reaches its peak. Never repeated.
  sendPulse(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Heavy);
  },
  // Not sent, or can't tell. Distinct halt signature; the words say which.
  attention(): void {
    clearSendBuildup();
    hapticNotification(Haptics.NotificationFeedbackType.Warning);
    setTimeout(() => {
      hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    }, 150);
  },
};
