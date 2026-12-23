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
  // Off by default: some users want an audible cue while Tyto is working,
  // while others find repeating processing sounds irritating.
  processingSound: boolean;
}

export const cueSettingsStore = createStore<CueSettings>({ sound: true, haptics: true, processingSound: false });

export function setCueSettings(patch: Partial<CueSettings>): void {
  cueSettingsStore.set((s) => ({ ...s, ...patch }));
}

const SOURCES = {
  listen: require('../../assets/sounds/listen.wav'),
  // Plays non-blocking when listening stops and processing starts, while
  // keeping the audio session active so it never collides with TTS startup.
  stop: require('../../assets/sounds/end.wav'),
  end: require('../../assets/sounds/end.wav'),
};

// expo-audio switches the audio session off ~100ms after a sound ends. The
// listening chime is followed at once by the recognizer starting the mic, and
// the listen-stop chime is followed by TTS playback; a switch-off landing
// mid-start makes iOS throw "Input HW format is invalid" or clip speech.
const KEEP_SESSION: Record<keyof typeof SOURCES, boolean> = { listen: true, stop: true, end: false };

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
function chimeInPlace(name: keyof typeof SOURCES, volume = 0.9): void {
  if (!cueSettingsStore.get().sound) return;
  const p = player(name);
  if (!p) return;
  settleWithin((async () => {
    await p.seekTo(0);
    p.volume = volume;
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
  // Haptic only. iOS mutes haptics while an app is using the microphone, so this
  // can't tell anyone that it is open: ready() is for that.
  interruptListen(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
  },
  // Listening just stopped and Tyto is processing: play an immediate,
  // non-blocking audible cue alongside the soft haptic so blind users hear
  // clearly that the mic has closed (without adding latency or dropping the session).
  thinking(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Soft);
    chimeInPlace('stop', 0.7);
  },
  // Optional gentle pulse while waiting on Gmail or AI (off by default).
  working(): void {
    if (!cueSettingsStore.get().processingSound) return;
    chimeInPlace('stop', 0.25);
  },
  async ended(): Promise<void> {
    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    await chime('end');
  },
  tap(): void {
    if (!cueSettingsStore.get().haptics) return;
    Haptics.selectionAsync().catch(() => {});
  },
  // One crisp knock: Home. Tyto says the rest.
  home(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Rigid);
  },
  // Nothing is queued any more: every send signal is a single call, so there
  // is nothing to stop. Kept for the send signal's cancel.
  sendCancel(): void {},
  // The three ways a send ends are the three iOS notification patterns, on
  // their own, so nothing blurs one into another.
  // Gmail accepted a send. Called only by sendSignal, once per attempt.
  success(): void {
    hapticNotification(Haptics.NotificationFeedbackType.Success);
  },
  // A send was handed to Gmail.
  sendBegin(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
  },
  // Still waiting on Gmail. Never repeated.
  sendPulse(): void {
    hapticImpact(Haptics.ImpactFeedbackStyle.Soft);
  },
  // 'rejected' is Error: it did not go. Otherwise Warning: can't tell whether
  // it went. The words say the same.
  attention(status?: 'rejected' | 'unknown'): void {
    hapticNotification(status === 'rejected' ? Haptics.NotificationFeedbackType.Error : Haptics.NotificationFeedbackType.Warning);
  },
};
