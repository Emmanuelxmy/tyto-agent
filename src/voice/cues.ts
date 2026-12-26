import * as Haptics from 'expo-haptics';
import { createAudioPlayer, AudioPlayer } from 'expo-audio';
import { createStore } from '../lib/store';
import { settleWithin } from '../lib/timeout';
import { enterPlaybackSession } from './audioSession';
import { type CoreHapticEvent, getNativeHaptics } from './nativeHaptics';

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
  if (patch.haptics === false) cancelHaptics();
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

// ─── Haptics ─────────────────────────────────────────────────────────────────

const tap = (time: number, intensity: number, sharpness: number): CoreHapticEvent => ({ kind: 'transient', time, intensity, sharpness });

// Core Haptics, when the build has it. Everyday cues are one tap each. The
// three ways a send ends differ by count: sent is three quick rising taps, not
// sure is two equal ones, not sent is four heavier, slower ones.
const PATTERNS = {
  ready: [tap(0, 0.72, 0.78)],
  stopped: [tap(0, 0.42, 0.35)],
  ended: [tap(0, 0.65, 0.65)],
  home: [tap(0, 0.7, 0.85)],
  tap: [tap(0, 0.4, 0.6)],
  sendBegin: [tap(0, 0.55, 0.5)],
  sendPulse: [tap(0, 0.35, 0.28)],
  success: [tap(0, 0.5, 0.4), tap(0.085, 0.9, 0.85), tap(0.17, 0.78, 0.92)],
  unknown: [tap(0, 0.85, 0.85), tap(0.13, 0.85, 0.85)],
  rejected: [tap(0, 0.95, 0.5), tap(0.15, 0.95, 0.5), tap(0.3, 0.95, 0.5), tap(0.45, 0.95, 0.5)],
};

// Counts cues and cancels, so a module that fails late can't tap over what
// came after it.
let latest = 0;

// One cue: the pattern, or else the ordinary iOS haptic. Nothing waits on it.
function feel(pattern: CoreHapticEvent[], fallback: () => Promise<unknown>): void {
  if (!cueSettingsStore.get().haptics) return;
  const mine = ++latest;
  const ordinary = () => { fallback().catch(() => {}); };
  const late = () => { if (mine === latest) ordinary(); };
  const native = getNativeHaptics();
  if (native) {
    try {
      if (native.isSupported()) {
        // It allows haptics while the mic records by itself, away from this thread.
        native.playPattern(pattern).then((played) => { if (!played) late(); }, late);
        return;
      }
      // An older iPhone: no patterns, but the ordinary taps need the same allowance.
      native.enableHapticsDuringRecording();
    } catch {}
  }
  ordinary();
}

const impact = (style: Haptics.ImpactFeedbackStyle) => () => Haptics.impactAsync(style);
const notify = (type: Haptics.NotificationFeedbackType) => () => Haptics.notificationAsync(type);

// Stops whatever is still playing or queued.
function cancelHaptics(): void {
  latest += 1;
  stopSample();
  try {
    getNativeHaptics()?.cancel();
  } catch {}
}

// The sample in Settings: ready, sent, not sent. Any real cue ends it.
const SAMPLE_LEAD_MS = 500;
const SAMPLE_GAP_MS = 1500;
let sampleRun = 0;
const sampleTimers: ReturnType<typeof setTimeout>[] = [];

function stopSample(): void {
  sampleRun += 1;
  sampleTimers.splice(0).forEach(clearTimeout);
}

// A real cue, as against a beat of the sample.
function cue(pattern: CoreHapticEvent[], fallback: () => Promise<unknown>): void {
  stopSample();
  feel(pattern, fallback);
}

const readyTap = () => cue(PATTERNS.ready, impact(Haptics.ImpactFeedbackStyle.Light));

export const cues = {
  async listening(): Promise<void> {
    readyTap();
    await chime('listen');
  },
  // The microphone is live: say so now. Speech from this moment on is kept.
  ready(): void {
    readyTap();
    chimeInPlace('listen');
  },
  // Haptic only: they tapped to cut Tyto off, so the tap is answered at once.
  // It doesn't mean the mic is open: ready() says that.
  interruptListen(): void {
    readyTap();
  },
  // Listening just stopped and Tyto is processing: play an immediate,
  // non-blocking audible cue alongside the soft haptic so blind users hear
  // clearly that the mic has closed (without adding latency or dropping the session).
  thinking(): void {
    cue(PATTERNS.stopped, impact(Haptics.ImpactFeedbackStyle.Soft));
    chimeInPlace('stop', 0.7);
  },
  // Optional gentle pulse while waiting on Gmail or AI (off by default).
  working(): void {
    if (!cueSettingsStore.get().processingSound) return;
    chimeInPlace('stop', 0.25);
  },
  async ended(): Promise<void> {
    cancelHaptics();
    cue(PATTERNS.ended, impact(Haptics.ImpactFeedbackStyle.Medium));
    await chime('end');
  },
  tap(): void {
    cue(PATTERNS.tap, () => Haptics.selectionAsync());
  },
  // One crisp knock: Home. Tyto says the rest.
  home(): void {
    cancelHaptics();
    cue(PATTERNS.home, impact(Haptics.ImpactFeedbackStyle.Rigid));
  },
  // The send moved on: drop anything still playing.
  sendCancel(): void {
    cancelHaptics();
  },
  // The three ways a send ends are three patterns, each on its own, so nothing
  // blurs one into another.
  // Gmail accepted a send. Called only by sendSignal, once per attempt.
  success(): void {
    cue(PATTERNS.success, notify(Haptics.NotificationFeedbackType.Success));
  },
  // A send was handed to Gmail.
  sendBegin(): void {
    cue(PATTERNS.sendBegin, impact(Haptics.ImpactFeedbackStyle.Medium));
  },
  // Still waiting on Gmail. Never repeated.
  sendPulse(): void {
    cue(PATTERNS.sendPulse, impact(Haptics.ImpactFeedbackStyle.Soft));
  },
  // 'rejected' is Error: it did not go. Otherwise Warning: can't tell whether
  // it went. The words say the same.
  attention(status?: 'rejected' | 'unknown'): void {
    if (status === 'rejected') cue(PATTERNS.rejected, notify(Haptics.NotificationFeedbackType.Error));
    else cue(PATTERNS.unknown, notify(Haptics.NotificationFeedbackType.Warning));
  },

  // False when this iPhone has no Core Haptics. Some of those still give the
  // ordinary taps and some give nothing, and iOS doesn't say which.
  canFeel(): boolean {
    try {
      return getNativeHaptics()?.isSupported() ?? true;
    } catch {
      return true;
    }
  },
  // Plays once `after` settles, so it doesn't talk over the words about it.
  // Starting again replaces a run that is under way. No chimes.
  sample(after: Promise<unknown> = Promise.resolve()): void {
    cancelHaptics();
    const run = sampleRun;
    const beats = [
      () => feel(PATTERNS.ready, impact(Haptics.ImpactFeedbackStyle.Light)),
      () => feel(PATTERNS.success, notify(Haptics.NotificationFeedbackType.Success)),
      () => feel(PATTERNS.rejected, notify(Haptics.NotificationFeedbackType.Error)),
    ];
    const play = () => {
      if (run !== sampleRun) return;
      beats.forEach((beat, i) => sampleTimers.push(setTimeout(beat, SAMPLE_LEAD_MS + i * SAMPLE_GAP_MS)));
    };
    after.then(play, play);
  },
  stopSample,
};
