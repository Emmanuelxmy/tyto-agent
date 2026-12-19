import * as Haptics from 'expo-haptics';
import { createAudioPlayer, AudioPlayer } from 'expo-audio';
import { settleWithin } from '../lib/timeout';
import { enterPlaybackSession } from './audioSession';

// Non-verbal signals. The chime replaces the spoken "Listening." every turn:
// a tester without VoiceOver couldn't tell when the mic opened from the
// haptic alone, but hearing the word each time got old fast.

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

// The mic opens once this returns, so it always does, chime or no chime. A
// sound that got stuck is dropped: playing it late would go into the open mic.
async function chime(name: keyof typeof SOURCES): Promise<void> {
  const p = player(name);
  if (!p) return;
  let tooLate = false;
  const play = async () => {
    await enterPlaybackSession();
    await p.seekTo(0);
    if (tooLate) return;
    p.volume = 0.9;
    p.play();
    // Let it finish before the recognizer grabs the audio session, so the
    // chime is neither cut off nor transcribed.
    await delay(230);
  };
  await settleWithin(play(), 1500);
  tooLate = true;
}

export const cues = {
  async listening(): Promise<void> {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    await chime('listen');
  },
  thinking(): void {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
  },
  async ended(): Promise<void> {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    await chime('end');
  },
  tap(): void {
    Haptics.selectionAsync().catch(() => {});
  },
  // Stop any queued buildup beats (fast acceptance, failure, backgrounding).
  sendCancel(): void {
    clearSendBuildup();
  },
  // Gmail accepted a send. Called only by sendSignal, once per attempt.
  // A crisp Heavy release followed by iOS's unmistakable Success notification.
  success(): void {
    clearSendBuildup();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }, 95);
  },
  // A send was handed to Gmail: a rising 4-step tactile crescendo
  // (Soft -> Light -> Medium -> Rigid) that builds tension until Gmail answers.
  sendBegin(): void {
    clearSendBuildup();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
    scheduleBuildup(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }, 105);
    scheduleBuildup(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }, 210);
    scheduleBuildup(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    }, 315);
  },
  // Still waiting on Gmail after the buildup reaches its peak. Never repeated.
  sendPulse(): void {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  },
  // Not sent, or can't tell. Distinct halt signature; the words say which.
  attention(): void {
    clearSendBuildup();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    setTimeout(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }, 150);
  },
};
