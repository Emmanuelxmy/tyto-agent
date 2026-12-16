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
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    await chime('listen');
  },
  thinking(): void {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  async ended(): Promise<void> {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    await chime('end');
  },
  tap(): void {
    Haptics.selectionAsync().catch(() => {});
  },
  success(): void {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
};
