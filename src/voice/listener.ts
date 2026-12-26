import { createStore } from '../lib/store';
import { BARGE_IN_SESSION, markAudioInterrupted, noteAudioUse, RECOGNITION_SESSION } from './audioSession';
import { diagnostics } from './diagnostics';
import {
  detectDictationCompletion,
  EchoTracker,
  echoTracker as sharedEchoTracker,
  mergeTranscript,
  stripEchoPrefix,
  tokenizeSpeech,
} from './echoFilter';
import {
  adaptivePauseThreshold,
  COMPLETE_COMMAND_PAUSE_MS,
  DICTATION_HESITATION_PAUSE_MS,
  DICTATION_PAUSE_MS,
  type EndpointProfile,
  HESITATION_COMMAND_PAUSE_MS,
  STANDARD_COMMAND_PAUSE_MS,
} from './endpointing';
import {
  extractAlternatives,
  selectBestHypothesis,
  type SpeechAlternative,
} from './hypotheses';
import { readingUnderWay, stripScreenWords } from './screenWords';
import { recognitionLocale, refreshSupportedRecognitionLocales } from './settings';
import { speechDiagnostics } from './speechDiagnostics';
import { findDoubt, type Doubt } from '../brain/spelling';
import { buildContextualStrings, type ListenContext, taskHintFor } from './vocabulary';

// Native module; absent in Expo Go and in Jest. Required lazily so the
// bundle still loads there.
let native: any = null;
try {
  native = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {}

// 'decision' is a command given after hearing an email or a list: extra room
// before the first word, plus adaptive pause tolerance for natural thinking.
export type ListenMode = 'command' | 'decision' | 'dictation';

export type EndpointReason = 'silence' | 'explicitDone' | 'button' | 'restartFlush' | 'interrupt';

export interface ListenOptions {
  context?: ListenContext;
  voiceOverRunning?: boolean;
  // The microphone went away after the tone and is back, with nothing heard:
  // the person needs telling again that they can speak.
  onReopened?: () => void;
}

export type ListenResult =
  | {
      kind: 'heard';
      text: string;
      rawTop?: string;
      confidence?: number;
      alternativesCount?: number;
      diagnosticId?: number;
      sessionId?: number;
      // VoiceOver's reading of the screen was taken off these words.
      screenTrimmed?: boolean;
      startedAt?: number;
      heardAt?: number;
      stale?: boolean;
      endpointReason?: EndpointReason;
      endpointProfile?: EndpointProfile;
      echoFiltered?: boolean;
      interruptedSpeech?: boolean;
      bargeInMs?: number;
      restartCount?: number;
      // They were already talking when the microphone opened, so the first
      // words are missing and what is left may mean the opposite.
      lostStart?: boolean;
      // The recognizer stopped by itself while they were still talking, so the
      // last words are missing: "send it tomorrow" can arrive as "send it".
      cutShort?: boolean;
      // A name in dictation the recognizer wasn't sure how to spell.
      doubt?: Doubt;
    }
  // `sound`: something as loud as a voice was heard, but no words came of it.
  | { kind: 'silence'; screenOnly?: boolean; sound?: boolean }
  // `interrupted`: iOS took the microphone (a call, Siri). `text` is what was
  // heard up to then; it is never acted on, only kept.
  | { kind: 'cancelled'; interrupted?: boolean; text?: string }
  | { kind: 'error'; reason: 'permission' | 'network' | 'unavailable' | 'audio_route' | 'other' };

export interface BargeInOptions {
  hints?: string[];
  onUserSpeech: (info: { detectedAt: number; preview: string }) => void;
}

// Exported timing constants for tests and tuning inspection.
export const PAUSE_MS: Record<ListenMode, number> = {
  command: STANDARD_COMMAND_PAUSE_MS,
  decision: STANDARD_COMMAND_PAUSE_MS,
  dictation: DICTATION_PAUSE_MS,
};
export const CONTINUATION_PAUSE_MS: Record<ListenMode, number> = {
  command: HESITATION_COMMAND_PAUSE_MS,
  decision: HESITATION_COMMAND_PAUSE_MS,
  dictation: DICTATION_HESITATION_PAUSE_MS,
};
export const QUICK_COMMAND_PAUSE_MS = COMPLETE_COMMAND_PAUSE_MS;
export const NO_SPEECH_MS: Record<ListenMode, number> = { command: 7000, decision: 20000, dictation: 14000 };
export const MAX_MS: Record<ListenMode, number> = { command: 30000, decision: 50000, dictation: 180000 };
// iOS normally reports the mic open well inside this. Past it the mic is not
// coming, and saying so beats reporting that the person said nothing.
export const MIC_START_TIMEOUT_MS = 6000;
// Loud surroundings look like speech to the level meter. Sound alone may hold
// a turn open this much longer than the words would, and no more: little for a
// command that already sounds finished, most for unfinished speech and
// dictation, where cutting someone off costs far more than waiting.
export const ENERGY_MAX_HOLD_MS = 4000;
const ENERGY_HOLD_BY_PROFILE: Record<EndpointProfile, number> = {
  complete_command: 1000,
  standard_command: 1500,
  likely_finished: 2000,
  dictation_starter: 2500,
  hesitation: ENERGY_MAX_HOLD_MS,
  dictation: ENERGY_MAX_HOLD_MS,
  dictation_hesitation: ENERGY_MAX_HOLD_MS,
};

// Active voice energy (from iOS volumechange dB scale -2..10) delays silence
// endpointing so ASR latency or slow speech never chops the user off mid-word.
// The meter is the buffer's peak, so where a room sits on it depends on the
// room, the microphone and iOS's gain. Speech has to stand this far above the
// measured floor (1 unit is 5 dB) and never counts below the absolute value.
const SPEECH_ENERGY_DB = 2.2;
const SPEECH_ABOVE_FLOOR = 1.5;
// The floor starts no higher than a quiet room, falls quickly to any dip, and
// creeps up through constant sound until that sound stops counting as speech.
const FLOOR_START_MAX = 1;
const FLOOR_RISE_PER_S = 1;
const SPEECH_ENERGY_HOLD_MS = 1000;
const MAX_DICTATION_RESTARTS = 8;
// Cancelling one recognizer task can take the next one down: the library lets
// the old task's late callback reset whatever is running. A microphone opened
// this soon after a cancel has to stay on this long before the tone is given.
const AFTER_CANCEL_MS = 2000;
const PROVE_LIVE_MS = 200;
// iOS says recognition has "started" before the microphone has delivered any
// sound, and it can restart the audio engine just after. Words said then are
// lost, so the tone waits until sound is really arriving: two level readings in
// a row (a tenth of a second each), or four if they are pure silence. If iOS
// never reports levels, the tone is given anyway after the last of these.
const FLOW_NEEDED = 4;
const FLOW_GAP_MS = 350;
const FLOW_FALLBACK_MS = 1000;
const NO_SIGNAL = -1.95;
// A Bluetooth microphone can run for a second or more before its link carries
// any sound. Silence alone can't tell that from a silent room, so it only holds
// the tone back, this long at most, once this room is known to make some sound.
const SILENT_LINK_MS = 3000;
// The library rebuilds the audio engine on every route change (Bluetooth
// connecting, another app's sound) and says nothing; whatever was said meanwhile
// is gone. It shows only as missing level readings, normally ten a second. A
// wait this many times the usual is looked into, and it is a hole if at least
// this many readings never came. If they turn up late, all together, the phone
// was only busy and no sound was missed.
const LONG_WAIT = 2.4;
const HOLE_READINGS = 1.4;
const READING_MS = 100;
// This many 150ms ticks with no reading at all: the microphone is dead.
const DEAD_TICKS = 13;
// A phone that drops out just after opening does it every time. The tone then
// waits until that has passed, up to this long.
const MAX_SETTLE_MS = 2000;
// Words this soon after the microphone opened onto a voice belong to a sentence
// that had already begun, so its first words are missing.
const CUT_WORDS_MS = 2500;
// A voice was heard and has stopped, but the recognizer has given no words: it
// often holds a short answer back until it is asked to finish. Ask, rather than
// leave them waiting for the whole no-speech time (up to 20 seconds).
const UNWORDED_PAUSE_MS = 3500;
const MAX_UNWORDED_ASKS = 2;
// Sound this soon before the recognizer stopped by itself: they were mid-sentence.
const CUT_SHORT_MS = 400;
// A turn that iOS ends early with nothing said is reopened quietly.
const MAX_QUIET_REOPENS = 4;
const AFTER_TONE_MS = 400;
// VoiceOver pauses between a control's name and its hint; the rest is coming.
const SCREEN_READING_PAUSE_MS = 2500;
const VOICE_READINGS = 4; // a tenth of a second each
// Allow Apple's SFSpeechRecognitionTask time to emit the final syllable after stop().
export const STOP_FALLBACK_MS = 1800;
// Shorter waits when the words already look complete: after they have been
// still long enough to end the turn, or after a tap (which can land before the
// last partial). New words restart the wait, never past STOP_FALLBACK_MS.
// The final is the more accurate version, so it gets a fair chance to arrive.
export const STOP_GRACE_MS = 1200;
export const STOP_GRACE_TAP_MS = 1400;
// Words that act on mail get the recognizer's final answer if it can give one.
const ACTS_ON_MAIL = /\b(?:send|delete|trash|discard)\b/i;

export class NoiseFloor {
  floor: number | undefined;
  private at = 0;

  // Whether this reading is loud enough, for this room, to be a voice.
  isSpeech(level: number, now: number): boolean {
    const before = this.floor ?? Math.min(level, FLOOR_START_MAX);
    const seconds = this.floor === undefined ? 0 : Math.min(500, now - this.at) / 1000;
    this.at = now;
    this.floor = level < before ? (before + level) / 2 : Math.min(level, before + FLOOR_RISE_PER_S * seconds);
    return level >= Math.max(SPEECH_ENERGY_DB, before + SPEECH_ABOVE_FLOOR);
  }
}

// The words alone: a recognizer re-sending them with new capitals, punctuation
// or spacing has heard nothing new.
function wordsOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[.,!?;:…"“”()\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type SettledBy = 'end' | 'grace' | 'other';
type Trigger = 'quiet' | 'sound_cap' | 'unworded' | 'no_speech' | 'max_length' | 'asked';
const MAX_ALTERNATIVES = 5;
// A microphone that opened this long after Tyto's voice stopped cannot have
// recorded it: loudspeaker output and room echo are gone well within it. Such
// a turn skips the echo filter, which otherwise threw away a quick "send it"
// or "next" said right after the chime as if it were Tyto's own words.
export const ECHO_FREE_GAP_MS = 150;

interface Session {
  id: number;
  mode: ListenMode;
  context: ListenContext;
  voiceOverRunning: boolean;
  locale: string;
  hints: string[];
  resolve: (r: ListenResult) => void;
  committed: string;  // finalized segments banked across pauses/restarts
  current: string;    // latest interim transcript of the segment in progress
  currentAlternatives: SpeechAlternative[]; // N-best for the segment in progress
  lastAlternatives: SpeechAlternative[];    // N-best from the most recent non-empty result
  startedAt: number;
  lastChangeAt: number;
  lastFinalAt: number;
  lastSpeechEnergyAt: number;
  noise: NoiseFloor;
  // Timing only, never words.
  peakLevel?: number;
  loudReadings?: number;
  unchangedResults: number;
  trigger?: Trigger;
  stoppedAt?: number;
  intent: 'listening' | 'finishing' | 'cancelling';
  endpointReason: EndpointReason;
  endpointProfile?: EndpointProfile;
  // True once native 'start' has fired for the current recognizer task.
  nativeStarted: boolean;
  // When the microphone was first reported live, for the no-speech timer.
  readyAt?: number;
  // The mic opened after Tyto stopped talking, so nothing heard can be echo.
  echoFree: boolean;
  // True while native recognition is live (cleared on 'end' so we never emit a
  // redundant abort() that races with the next start()).
  nativeActive: boolean;
  restarting: boolean;
  restartCount: number;
  echoFiltered: boolean;
  // Tyto's own words at the front of the barge-in transcript. iOS repeats them
  // in every later partial of that segment.
  echoPrefix: string[];
  interruptedSpeech: boolean;
  bargeInMs?: number;
  onReady?: () => void;
  proving?: ReturnType<typeof setTimeout>;
  flow?: number;     // level readings since the microphone last started
  flowAt?: number;
  taskAt?: number;   // when iOS last said it started
  unwordedAsks?: number;
  reopens: number;
  askedAt: number; // when iOS was last asked to open the microphone
  onReopened?: () => void;
  // The level readings, since the microphone last started.
  readings: number;
  readingAt: number;
  readingMs: number;     // the usual time between two
  quietTicks: number;
  hole?: { from: number; to: number; readings: number }; // a long wait, until it is judged
  gaps: number;
  // Each time sound began to arrive: was someone already talking?
  openings: Opening[];
  lowest?: number;       // the quietest reading, to tell a voice from a noisy room
  silentReadings: number; // since the tone
  tonedReadings: number;
  waitingForLink: boolean;
  watchdog: ReturnType<typeof setInterval>;
  fallback?: ReturnType<typeof setTimeout>;
}

interface Opening {
  at: number;
  levels: number[]; // the first two readings
  wordAt?: number;  // when the first words after it came
}

const flowState = () => ({ readings: 0, readingAt: 0, readingMs: Infinity, quietTicks: 0, gaps: 0, openings: [] as Opening[], silentReadings: 0, tonedReadings: 0, waitingForLink: false });

interface BargeInSession {
  id: number;
  hints: string[];
  locale: string;
  committed: string;
  current: string;
  lastAlternatives: SpeechAlternative[];
  startedAt: number;
  lastChangeAt: number;
  lastFinalAt: number;
  lastSpeechEnergyAt: number;
  noise: NoiseFloor;
  nativeStarted: boolean;
  nativeActive: boolean;
  triggered: boolean;
  triggeredAt?: number;
  echoFiltered: boolean;
  echoPrefix: string[];
  onUserSpeech: (info: { detectedAt: number; preview: string }) => void;
}

// 0–1 microphone level while listening, for the dust animation.
export const micLevelStore = createStore(0);
// Live partial text during active dictation (never logged to diagnostics).
export const partialTextStore = createStore('');

function defaultContextFor(mode: ListenMode): ListenContext {
  return mode === 'dictation' ? 'dictation' : 'general';
}

export class Listener {
  private session: Session | null = null;
  private bargeIn: BargeInSession | null = null;
  private nextSessionId = 0;
  private localesWarmed = false;
  // We asked iOS to start and it hasn't yet said the mic is open.
  private awaitingStart = false;
  private cancelledAt = -Infinity;
  // The last turn's microphone never read pure silence, so silence from the
  // next one means it isn't connected yet.
  private roomMakesSound = false;
  // How long after opening the microphone last dropped out; 0 once it hasn't.
  private settleMs = 0;

  constructor(
    private readonly nativeMod: any = native,
    private readonly echo: EchoTracker = sharedEchoTracker,
  ) {
    if (!this.nativeMod?.addListener) return;
    this.nativeMod.addListener('start', () => this.onStart());
    this.nativeMod.addListener('speechstart', () => this.onSpeechStart());
    this.nativeMod.addListener('result', (e: any) => this.onResult(e));
    this.nativeMod.addListener('error', (e: any) => this.onError(e));
    this.nativeMod.addListener('end', () => this.onEnd());
    this.nativeMod.addListener('volumechange', (e: any) => this.onVolumeChange(e));
  }

  available(): boolean {
    try {
      return !!this.nativeMod?.isRecognitionAvailable?.();
    } catch {
      return false;
    }
  }

  async hasPermission(): Promise<boolean> {
    try {
      return !!(await this.nativeMod?.getPermissionsAsync?.())?.granted;
    } catch {
      return false;
    }
  }

  async requestPermission(): Promise<boolean> {
    try {
      return !!(await this.nativeMod?.requestPermissionsAsync?.())?.granted;
    } catch {
      return false;
    }
  }

  private warmLocalesOnce(): void {
    if (this.localesWarmed || !this.nativeMod?.getSupportedLocales) return;
    this.localesWarmed = true;
    refreshSupportedRecognitionLocales(this.nativeMod).catch(() => {});
  }

  // Start echo-guarded voice monitoring while Tyto is speaking. Pure TTS echo
  // is rejected; real user speech invokes `onUserSpeech` immediately so the
  // conversation loop can stop TTS (<300ms) and promote this exact live
  // session into listening without losing the first words.
  startBargeIn(opts: BargeInOptions): boolean {
    this.stopBargeIn();
    if (this.session || !this.nativeMod?.start) return false;
    this.warmLocalesOnce();
    const now = Date.now();
    const locale = recognitionLocale();
    const b: BargeInSession = {
      id: ++this.nextSessionId,
      hints: opts.hints ?? [],
      locale,
      committed: '',
      current: '',
      lastAlternatives: [],
      startedAt: now,
      lastChangeAt: now,
      lastFinalAt: 0,
      lastSpeechEnergyAt: 0,
      noise: new NoiseFloor(),
      nativeStarted: false,
      nativeActive: true,
      triggered: false,
      echoFiltered: false,
      echoPrefix: [],
      onUserSpeech: opts.onUserSpeech,
    };
    this.bargeIn = b;
    noteAudioUse();
    this.awaitingStart = true;
    try {
      this.nativeMod.start({
        lang: locale,
        interimResults: true,
        continuous: true,
        maxAlternatives: MAX_ALTERNATIVES,
        addsPunctuation: false,
        iosTaskHint: 'unspecified',
        contextualStrings: buildContextualStrings('command', 'general', ['wait', 'stop', 'pause', ...(opts.hints ?? [])]),
        iosCategory: BARGE_IN_SESSION,
        iosVoiceProcessingEnabled: true,
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      });
      return true;
    } catch {
      this.bargeIn = null;
      return false;
    }
  }

  // Promote an active barge-in monitor straight into a listening turn without
  // restarting the microphone or dropping any buffered first words.
  promoteBargeInToListen(
    mode: ListenMode,
    hints: string[] = [],
    onReady?: () => void,
    opts: ListenOptions = {},
  ): Promise<ListenResult> | null {
    const b = this.bargeIn;
    if (!b || !b.nativeActive) return null;
    this.bargeIn = null;
    return new Promise((resolve) => {
      const now = Date.now();
      const context = opts.context ?? defaultContextFor(mode);
      const session: Session = {
        id: b.id,
        mode,
        context,
        voiceOverRunning: !!opts.voiceOverRunning,
        locale: b.locale,
        hints,
        resolve,
        committed: b.committed,
        current: b.current,
        currentAlternatives: b.lastAlternatives,
        lastAlternatives: b.lastAlternatives,
        startedAt: b.triggeredAt ?? b.startedAt,
        lastChangeAt: b.lastChangeAt || now,
        lastFinalAt: b.lastFinalAt,
        lastSpeechEnergyAt: b.lastSpeechEnergyAt,
        noise: b.noise,
        unchangedResults: 0,
        intent: 'listening',
        endpointReason: 'silence',
        nativeStarted: b.nativeStarted,
        readyAt: b.nativeStarted ? b.startedAt : undefined,
        echoFree: false,
        nativeActive: b.nativeActive,
        restarting: false,
        restartCount: 0,
        reopens: 0,
        askedAt: now,
        onReopened: opts.onReopened,
        ...flowState(),
        echoFiltered: b.echoFiltered,
        echoPrefix: b.echoPrefix,
        interruptedSpeech: true,
        bargeInMs: b.triggeredAt ? Math.max(0, now - b.triggeredAt) : 0,
        onReady: b.nativeStarted ? undefined : onReady,
        watchdog: setInterval(() => this.tick(), 150),
      };
      this.session = session;
      partialTextStore.set(this.text(session));
      diagnostics.record({ kind: 'listen_start', mode, reason: 'barge_in_promoted' });
      if (b.nativeStarted) {
        try { onReady?.(); } catch {}
      }
    });
  }

  stopBargeIn(): void {
    const b = this.bargeIn;
    if (!b) return;
    this.bargeIn = null;
    if (b.nativeActive) {
      b.nativeActive = false;
      this.cancelledAt = Date.now();
      try { this.nativeMod?.abort?.(); } catch {}
    }
    micLevelStore.set(0);
  }

  listen(
    mode: ListenMode,
    hints: string[] = [],
    onReady?: () => void,
    opts: ListenOptions = {},
  ): Promise<ListenResult> {
    this.stopBargeIn();
    this.cancel();
    if (!this.nativeMod) return Promise.resolve({ kind: 'error', reason: 'unavailable' });
    this.warmLocalesOnce();
    return new Promise((resolve) => {
      const now = Date.now();
      const context = opts.context ?? defaultContextFor(mode);
      const locale = recognitionLocale();
      const session: Session = {
        id: ++this.nextSessionId,
        mode,
        context,
        voiceOverRunning: !!opts.voiceOverRunning,
        locale,
        hints,
        resolve,
        committed: '',
        current: '',
        currentAlternatives: [],
        lastAlternatives: [],
        startedAt: now,
        lastChangeAt: now,
        lastFinalAt: 0,
        lastSpeechEnergyAt: 0,
        noise: new NoiseFloor(),
        unchangedResults: 0,
        intent: 'listening',
        endpointReason: 'silence',
        nativeStarted: false,
        echoFree: false,
        nativeActive: false,
        restarting: false,
        restartCount: 0,
        reopens: 0,
        askedAt: now,
        onReopened: opts.onReopened,
        ...flowState(),
        echoFiltered: false,
        echoPrefix: [],
        interruptedSpeech: false,
        onReady,
        watchdog: setInterval(() => this.tick(), 150),
      };
      this.session = session;
      noteAudioUse();
      micLevelStore.set(0);
      partialTextStore.set('');
      diagnostics.record({ kind: 'listen_start', mode });
      this.startNativeTask(session);
    });
  }

  private startNativeTask(s: Session): void {
    try {
      s.nativeActive = true;
      s.nativeStarted = false;
      s.askedAt = Date.now();
      this.awaitingStart = true;
      this.nativeMod.start({
        lang: s.locale,
        interimResults: true,
        // Continuous mode keeps recognition alive across pauses; our adaptive
        // voice-activity + continuation endpointing decides when done.
        continuous: true,
        maxAlternatives: MAX_ALTERNATIVES,
        addsPunctuation: s.mode === 'dictation',
        iosTaskHint: taskHintFor(s.mode),
        contextualStrings: buildContextualStrings(s.mode, s.context, s.hints),
        iosCategory: RECOGNITION_SESSION,
        // Hardware noise suppression + AGC + AEC when VoiceOver is off; kept
        // off under VoiceOver to avoid ducking or distorting screen-reader audio.
        iosVoiceProcessingEnabled: !s.voiceOverRunning,
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      });
    } catch {
      s.nativeActive = false;
      if (s.committed.trim()) {
        s.endpointReason = 'restartFlush';
        this.settleWithText(s);
      } else {
        this.settle({ kind: 'error', reason: 'other' });
      }
    }
  }

  // The user tapped or pressed Done: finalize immediately with what was heard.
  finish(reason: EndpointReason = 'button'): void {
    const s = this.session;
    if (!s || s.intent !== 'listening') return;
    s.endpointReason = reason;
    s.trigger = 'asked';
    this.stopNative(s, 'finishing');
  }

  // Words heard so far in the open turn, so a pause or call keeps half-dictated text.
  partial(): string {
    if (this.session) return this.theirs(this.session, this.text(this.session).trim()).text;
    if (this.bargeIn) return mergeTranscript(this.bargeIn.committed, this.bargeIn.current).trim();
    return '';
  }

  // Throw the turn away (pause, app backgrounded, conversation ended).
  cancel(): void {
    this.stopBargeIn();
    const s = this.session;
    if (!s) return;
    s.intent = 'cancelling';
    if (s.nativeActive) {
      s.nativeActive = false;
      try { this.nativeMod?.abort?.(); } catch {}
    }
    this.settle({ kind: 'cancelled' });
  }

  private text(s: Session): string {
    return mergeTranscript(s.committed, s.current);
  }

  // Without what VoiceOver read off the screen into the microphone.
  private theirs(s: Session, text: string): { text: string; removed: boolean } {
    return s.voiceOverRunning ? stripScreenWords(text) : { text, removed: false };
  }

  private onStart() {
    const ours = this.awaitingStart;
    this.awaitingStart = false;
    // iOS can finish start() after the turn was already stopped or thrown
    // away. Nobody is listening to that mic, so switch it off.
    if (ours && !this.bargeIn && this.session?.intent !== 'listening') {
      try { this.nativeMod?.abort?.(); } catch {}
      return;
    }
    if (this.bargeIn) {
      this.bargeIn.nativeStarted = true;
      this.bargeIn.nativeActive = true;
      return;
    }
    const s = this.session;
    if (!s) return;
    s.nativeStarted = true;
    s.nativeActive = true;
    const now = Date.now();
    if (s.readyAt === undefined) {
      s.readyAt = now;
      s.echoFree = !s.interruptedSpeech && this.echo.msSinceSpeechEnd(now) >= ECHO_FREE_GAP_MS;
    }
    s.restarting = false;
    if (s.proving) clearTimeout(s.proving);
    s.flow = 0;
    s.taskAt = now;
    s.readings = 0;
    s.readingMs = Infinity;
    s.quietTicks = 0;
    s.hole = undefined;
    s.waitingForLink = false;
    if (s.onReady) s.proving = setTimeout(() => this.readyAnyway(s), FLOW_FALLBACK_MS);
  }

  // Every level reading, for spotting holes and sentences already under way.
  private noteReading(s: Session, level: number, now: number) {
    const waited = now - s.readingAt;
    s.readings += 1;
    s.readingAt = now;
    s.quietTicks = 0;
    if (s.hole) s.hole.readings += 1;
    else if (s.readings > 1 && waited > LONG_WAIT * s.readingMs) s.hole = { from: now - waited, to: now, readings: 1 };
    else if (s.readings > 1) s.readingMs = Math.max(READING_MS, Math.min(s.readingMs, waited));
    if (s.readings === 1 || s.hole?.readings === 1) s.openings.push({ at: now, levels: [] });
    const opening = s.openings[s.openings.length - 1];
    // Silence before a Bluetooth link connects isn't the opening; what follows is.
    if (this.roomMakesSound && level <= NO_SIGNAL && !opening.levels.length) opening.at = now;
    else if (opening.levels.length < 2) opening.levels.push(level);
    else s.lowest = Math.min(s.lowest ?? level, level);
    if (!s.onReady) {
      s.tonedReadings += 1;
      if (level <= NO_SIGNAL) s.silentReadings += 1;
    }
  }

  private watchFlow(s: Session) {
    const { hole } = s;
    if (hole && hole.readings > 1 && Date.now() - hole.to >= READING_MS) {
      s.hole = undefined;
      if ((s.readingAt - hole.from) / s.readingMs - hole.readings < HOLE_READINGS) s.openings.pop();
      else this.onGap(s, hole.to);
    }
    if (s.nativeStarted && s.readings) s.quietTicks += 1;
    if (s.quietTicks >= DEAD_TICKS) this.onDeadMicrophone(s);
  }

  private onGap(s: Session, backAt: number) {
    s.gaps += 1;
    const after = backAt - (s.taskAt ?? backAt);
    if (after < MAX_SETTLE_MS) this.settleMs = Math.max(this.settleMs, after);
    if (s.onReady || !s.onReopened || this.text(s).trim()) return;
    s.onReady = s.onReopened;
    s.flow = 0;
    s.proving = setTimeout(() => this.readyAnyway(s), FLOW_FALLBACK_MS);
  }

  private onDeadMicrophone(s: Session) {
    s.quietTicks = 0;
    s.gaps += 1;
    const said = !!this.text(s).trim();
    // With a command already heard, its own pause ends the turn.
    if (said && !(s.mode === 'dictation' && this.shouldRestartDictation(s))) return;
    this.cancelledAt = Date.now();
    try { this.nativeMod?.abort?.(); } catch {}
    if (said) this.restartDictation(s);
    else this.reopen(s);
  }

  // Someone was mid-sentence when the microphone opened (or came back), and
  // these words are the rest of it: "don't send it" can arrive as "send it".
  private lostStart(s: Session): boolean {
    const quiet = s.lowest;
    if (quiet === undefined || !s.echoFree) return false;
    return s.openings.some((o) => o.wordAt !== undefined && o.wordAt - o.at <= CUT_WORDS_MS && o.levels.length === 2
      && o.levels.every((level) => level >= Math.max(SPEECH_ENERGY_DB, quiet + SPEECH_ABOVE_FLOOR)));
  }

  private readyAnyway(s: Session) {
    const left = (s.taskAt ?? 0) + (s.waitingForLink ? SILENT_LINK_MS : this.settleMs) - Date.now();
    const overdue = s.readings > 0 && Date.now() - s.readingAt > LONG_WAIT * (s.readings > 1 ? s.readingMs : READING_MS);
    if (left > 0 || s.hole || overdue) {
      s.proving = setTimeout(() => this.readyAnyway(s), Math.max(left, READING_MS));
      return;
    }
    this.reportReady(s);
  }

  // Sound is arriving. Enough of it in a row and the person can be told to speak.
  private noteFlow(s: Session, level: number, now: number) {
    if (!s.onReady) return;
    if (s.flowAt !== undefined && now - s.flowAt > FLOW_GAP_MS) s.flow = 0;
    s.flowAt = now;
    s.waitingForLink = this.roomMakesSound && level <= NO_SIGNAL;
    if (s.waitingForLink) {
      s.flow = 0;
      return;
    }
    s.flow = (s.flow ?? 0) + (level > NO_SIGNAL ? 2 : 1);
    if (s.flow < FLOW_NEEDED || s.hole || now - (s.taskAt ?? now) < this.settleMs) return;
    if (now - this.cancelledAt < AFTER_CANCEL_MS && now - (s.taskAt ?? now) < PROVE_LIVE_MS) return;
    this.reportReady(s);
  }

  private reportReady(s: Session) {
    if (this.session !== s || !s.nativeStarted) return;
    if (s.proving) clearTimeout(s.proving);
    // Their time to speak starts with the tone, not with iOS's word for it.
    if (s.onReady) s.readyAt = Date.now();
    const ready = s.onReady;
    s.onReady = undefined;
    try { ready?.(); } catch {}
  }

  // iOS closed the microphone before anything was said and before the person
  // had their time. That is not their silence, so open it again. The tone said
  // it was open, so it is given again, except when Tyto closed it (`quietly`).
  private reopen(s: Session, quietly = false): boolean {
    if (s.intent !== 'listening' || this.text(s).trim()) return false;
    const now = Date.now();
    if (now - (s.readyAt ?? s.startedAt) >= NO_SPEECH_MS[s.mode]) return false;
    s.nativeActive = false;
    if (s.proving) clearTimeout(s.proving);
    if (s.reopens >= MAX_QUIET_REOPENS) {
      diagnostics.record({ kind: 'error', category: 'audio_session', code: 'keeps-closing', mode: s.mode });
      this.settle({ kind: 'error', reason: 'other' });
      return true;
    }
    s.reopens += 1;
    s.restarting = true;
    s.nativeStarted = false;
    if (!quietly) s.onReady ??= s.onReopened;
    if (s.onReady) s.readyAt = undefined;
    diagnostics.record({ kind: 'listen_restart', mode: s.mode, reason: 'closed_early', restartCount: s.reopens });
    this.startNativeTask(s);
    return true;
  }

  private onSpeechStart() {
    const now = Date.now();
    if (this.bargeIn?.nativeStarted) {
      this.bargeIn.lastSpeechEnergyAt = now;
      return;
    }
    if (this.session?.nativeStarted) {
      this.session.lastSpeechEnergyAt = now;
    }
  }

  private onVolumeChange(e: any) {
    // The native value runs from -2 (silence) to 10; room noise sits
    // around 0–1 and speech around 4–8, so map 1→0 and 7→1.
    const db = typeof e?.value === 'number' ? e.value : 0;
    const now = Date.now();
    if (this.bargeIn?.nativeStarted) {
      if (this.bargeIn.noise.isSpeech(db, now)) this.bargeIn.lastSpeechEnergyAt = now;
      return;
    }
    const s = this.session;
    if (s?.nativeStarted) {
      this.noteReading(s, db, now);
      this.noteFlow(s, db, now);
      micLevelStore.set(Math.max(0, Math.min(1, (db - 1) / 6)));
      s.peakLevel = Math.max(s.peakLevel ?? db, db);
      if (s.noise.isSpeech(db, now)) {
        s.lastSpeechEnergyAt = now;
        // The tone itself comes back through the microphone; don't count it.
        if (s.readyAt !== undefined && now - s.readyAt > AFTER_TONE_MS) s.loudReadings = (s.loudReadings ?? 0) + 1;
      }
    }
  }

  private filterEchoAlternatives(alts: SpeechAlternative[], now: number, prefix: string[]): { cleaned: SpeechAlternative[]; isPureEcho: boolean; stripped: boolean } {
    const cleaned: SpeechAlternative[] = [];
    let stripped = false;
    for (const alt of alts) {
      const rest = stripEchoPrefix(alt.transcript, prefix);
      if (rest !== null) {
        stripped = true;
        if (rest) cleaned.push({ ...alt, transcript: rest });
        continue;
      }
      const check = this.echo.evaluate(alt.transcript, now);
      if (check.isEcho || !check.cleaned) continue;
      if (check.strippedWords > 0) stripped = true;
      cleaned.push({ ...alt, transcript: check.cleaned });
    }
    return { cleaned, isPureEcho: alts.length > 0 && cleaned.length === 0, stripped };
  }

  private onResult(e: any) {
    if (this.bargeIn) {
      this.onBargeInResult(this.bargeIn, e);
      return;
    }
    const s = this.session;
    // Ignore late recognition results from a previous session before the new
    // native session has actually started, or once cancelled.
    if (!s || !s.nativeStarted || s.intent === 'cancelling') return;
    // The body is already cut at "that's all"; a late final would put it back.
    if (s.intent === 'finishing' && s.endpointReason === 'explicitDone') return;
    const rawAlts = extractAlternatives(e);
    if (!rawAlts.length) return;

    const now = Date.now();
    // Tyto talking again (a "still working" line) makes echo possible again.
    const echoPossible = !s.echoFree || this.echo.isSpeaking;
    const { cleaned: alts, isPureEcho, stripped } = echoPossible
      ? this.filterEchoAlternatives(rawAlts, now, s.echoPrefix)
      : { cleaned: rawAlts, isPureEcho: false, stripped: false };
    if (isPureEcho || !alts.length) {
      s.echoFiltered = true;
      diagnostics.record({ kind: 'barge_in_echo_rejected', mode: s.mode });
      return;
    }
    if (stripped) s.echoFiltered = true;

    const topText = alts[0].transcript;
    const pauseBeforeSegmentMs = s.current === '' && s.lastFinalAt > 0
      ? Math.max(0, now - s.lastFinalAt)
      : Math.max(0, now - s.lastChangeAt);

    // Hands-free dictation completion: check BEFORE banking an isFinal segment
    // so a standalone post-pause "done" / "that's all" is recognized and stripped
    // cleanly without ever being mistaken for quoted draft text.
    if (s.mode === 'dictation' && s.intent === 'listening') {
      const check = detectDictationCompletion(s.committed, topText, pauseBeforeSegmentMs);
      if (check.completed) {
        s.committed = check.body;
        s.current = '';
        s.currentAlternatives = [];
        s.lastChangeAt = now;
        s.endpointReason = 'explicitDone';
        s.trigger = 'asked';
        partialTextStore.set(check.body);
        this.stopNative(s, 'finishing');
        return;
      }
    }

    // Keep N-best alternatives for final context-aware selection without
    // prematurely locking onto an unstable partial transcript.
    s.lastAlternatives = alts;
    const before = wordsOf(this.text(s));

    if (e?.isFinal) {
      // Only apply N-best context disambiguation when banking a finalized
      // standalone command segment (never during dictation).
      const chosen = s.mode === 'dictation'
        ? topText
        : (!s.committed ? selectBestHypothesis(alts, s.mode, s.context).text : topText);
      s.committed = mergeTranscript(s.committed, chosen);
      s.current = '';
      s.currentAlternatives = [];
      s.echoPrefix = [];
      s.lastFinalAt = now;
    } else {
      s.current = topText;
      s.currentAlternatives = alts;
    }

    const full = this.text(s);
    partialTextStore.set(full);
    // Only new words restart the silence timer.
    if (wordsOf(full) === before) {
      s.unchangedResults += 1;
      return;
    }
    s.lastChangeAt = now;
    const opening = s.openings[s.openings.length - 1];
    if (opening) opening.wordAt ??= now;
    if (s.intent === 'finishing') this.waitForFinal(s);
  }

  private onBargeInResult(b: BargeInSession, e: any) {
    if (!b.nativeStarted) return;
    const rawAlts = extractAlternatives(e);
    if (!rawAlts.length) return;
    const raw = rawAlts[0].transcript;
    const now = Date.now();
    // Deciding whether to cut Tyto off is strict. Once they have, everything
    // that isn't plainly echo is theirs, even where they repeat Tyto's words.
    const theirs = b.triggered ? this.filterEchoAlternatives(rawAlts, now, b.echoPrefix).cleaned[0]?.transcript : undefined;
    const check = b.triggered ? { triggered: !!theirs, cleaned: theirs ?? '' } : this.echo.isRealBargeInSpeech(raw, now);
    if (!check.triggered) {
      diagnostics.record({ kind: 'barge_in_echo_rejected', mode: 'barge_in' });
      return;
    }
    const cleaned = check.cleaned;
    if (cleaned.length < raw.length) {
      b.echoFiltered = true;
      const all = tokenizeSpeech(raw);
      b.echoPrefix = all.slice(0, all.length - tokenizeSpeech(cleaned).length);
    }
    b.lastAlternatives = [{ ...rawAlts[0], transcript: cleaned }, ...rawAlts.slice(1)];
    const before = wordsOf(mergeTranscript(b.committed, b.current));
    if (e?.isFinal) {
      b.committed = mergeTranscript(b.committed, cleaned);
      b.current = '';
      b.lastFinalAt = now;
    } else {
      b.current = cleaned;
    }
    if (wordsOf(mergeTranscript(b.committed, b.current)) !== before) b.lastChangeAt = now;
    if (e?.isFinal) b.echoPrefix = [];
    if (!b.triggered) {
      b.triggered = true;
      b.triggeredAt = now;
      diagnostics.record({ kind: 'barge_in_detected' });
      try {
        b.onUserSpeech({ detectedAt: now, preview: mergeTranscript(b.committed, b.current) });
      } catch {}
    }
  }

  private onError(e: any) {
    if (this.bargeIn) {
      const code: string = e?.error ?? '';
      // The previous task's parting events can arrive after this one is asked for.
      if (!this.bargeIn.nativeStarted && code === 'aborted') return;
      if (code === 'interrupted') markAudioInterrupted();
      this.bargeIn.nativeActive = false;
      this.bargeIn = null;
      return;
    }
    const s = this.session;
    if (!s) return;
    const code: string = e?.error ?? '';
    if (!s.nativeStarted && (code === 'aborted' || code === 'no-speech' || code === 'speech-timeout')) return;
    if (code === 'aborted' && s.intent === 'cancelling') {
      s.nativeActive = false;
      return this.settle({ kind: 'cancelled' });
    }
    if (code === 'interrupted') {
      s.nativeActive = false;
      markAudioInterrupted();
      return this.settle({ kind: 'cancelled', interrupted: true, text: this.theirs(s, this.text(s).trim()).text });
    }

    // During long dictation, iOS can emit no-speech/speech-timeout on a quiet
    // thinking pause. Bank what we have and restart cleanly instead of cutting off.
    if (
      s.mode === 'dictation'
      && s.intent === 'listening'
      && (code === 'no-speech' || code === 'speech-timeout')
      && this.shouldRestartDictation(s)
    ) {
      s.nativeActive = false;
      this.restartDictation(s);
      return;
    }

    // The recognizer or its connection dropping mid-sentence must not end a
    // dictation the person is still speaking.
    if (
      s.mode === 'dictation'
      && s.intent === 'listening'
      && (code === 'audio-capture' || code === 'network')
      && this.text(s)
      && this.shouldRestartDictation(s)
    ) {
      s.nativeActive = false;
      this.restartDictation(s);
      return;
    }

    s.nativeActive = false;
    if (this.text(s)) {
      diagnostics.record({ kind: 'error', category: 'recognition', code, mode: s.mode });
      return this.settleWithText(s);
    }
    if (code === 'audio-capture') {
      diagnostics.record({ kind: 'error', category: 'audio_session', code, mode: s.mode });
      // Never opened at all (mic still busy after playback): worth one retry.
      return this.settle({ kind: 'error', reason: s.nativeStarted ? 'audio_route' : 'other' });
    }
    if (code === 'no-speech' || code === 'speech-timeout' || code === 'aborted') {
      if (s.trigger === 'unworded') return this.settleWithText(s);
      if (this.reopen(s)) return;
      return this.settle({ kind: 'silence' });
    }
    if (code === 'not-allowed') {
      diagnostics.record({ kind: 'error', category: 'recognition', code, mode: s.mode });
      return this.settle({ kind: 'error', reason: 'permission' });
    }
    if (code === 'network') {
      diagnostics.record({ kind: 'error', category: 'recognition', code, mode: s.mode });
      return this.settle({ kind: 'error', reason: 'network' });
    }
    if (code === 'service-not-allowed' || code === 'language-not-supported') {
      diagnostics.record({ kind: 'error', category: 'recognition', code, mode: s.mode });
      return this.settle({ kind: 'error', reason: 'unavailable' });
    }
    diagnostics.record({ kind: 'error', category: 'recognition', code: code || 'other', mode: s.mode });
    this.settle({ kind: 'error', reason: 'other' });
  }

  private onEnd() {
    if (this.bargeIn) {
      if (!this.bargeIn.nativeStarted) return;
      this.bargeIn.nativeActive = false;
      this.bargeIn = null;
      return;
    }
    const s = this.session;
    if (!s) return;
    if (!s.nativeStarted && s.intent === 'listening') return;
    s.nativeActive = false;

    // On iOS 18+, SFSpeechRecognitionTask can end after a long segment or ~60s
    // while dictation is still active. Keep partial text and restart cleanly.
    if (s.mode === 'dictation' && s.intent === 'listening' && this.shouldRestartDictation(s)) {
      this.restartDictation(s);
      return;
    }
    if (this.reopen(s)) return;
    this.settleWithText(s, 'end');
  }

  private shouldRestartDictation(s: Session): boolean {
    if (s.restarting || s.restartCount >= MAX_DICTATION_RESTARTS) return false;
    const now = Date.now();
    if (now - s.startedAt >= MAX_MS.dictation) return false;
    const said = this.text(s).trim();
    if (!said) return now - s.startedAt < NO_SPEECH_MS.dictation;
    const { pauseMs } = adaptivePauseThreshold(s.mode, said);
    return now - Math.max(s.lastChangeAt, s.lastSpeechEnergyAt) < pauseMs;
  }

  private restartDictation(s: Session): void {
    s.committed = this.text(s).trim();
    if (!s.committed) s.onReady ??= s.onReopened;
    s.current = '';
    s.currentAlternatives = [];
    s.echoPrefix = [];
    s.restarting = true;
    s.restartCount += 1;
    s.lastFinalAt = Date.now();
    diagnostics.record({ kind: 'listen_restart', mode: s.mode, restartCount: s.restartCount });
    this.startNativeTask(s);
  }

  private tick() {
    const s = this.session;
    if (!s || s.intent !== 'listening') return;
    this.watchFlow(s);
    if (this.session !== s) return;
    const now = Date.now();
    const said = this.text(s);

    if (!s.nativeStarted && !s.restarting && now - s.startedAt > MIC_START_TIMEOUT_MS) {
      diagnostics.record({ kind: 'error', category: 'audio_session', code: 'start-timeout', mode: s.mode });
      return this.settle({ kind: 'error', reason: 'other' });
    }

    // The same for a microphone being reopened, or a dictation restarted.
    if (!s.nativeStarted && (s.reopens > 0 || s.restartCount > 0) && !said && now - s.askedAt > MIC_START_TIMEOUT_MS) {
      return this.settle({ kind: 'error', reason: 'other' });
    }

    // Do not finalize while live microphone speech energy is still active.
    const recentlySpoke = s.lastSpeechEnergyAt > 0 && now - s.lastSpeechEnergyAt < SPEECH_ENERGY_HOLD_MS;
    const lastActivityAt = Math.max(s.lastChangeAt, s.lastSpeechEnergyAt);

    if (said) {
      const adapted = adaptivePauseThreshold(s.mode, said);
      const { profile } = adapted;
      const pauseMs = s.voiceOverRunning && readingUnderWay(said) ? Math.max(adapted.pauseMs, SCREEN_READING_PAUSE_MS) : adapted.pauseMs;
      const quiet = !recentlySpoke && now - lastActivityAt > pauseMs;
      // No new words for this long: whatever the meter hears isn't them.
      if (quiet || now - s.lastChangeAt > pauseMs + ENERGY_HOLD_BY_PROFILE[profile]) {
        s.trigger = quiet ? 'quiet' : 'sound_cap';
        s.endpointReason = 'silence';
        s.endpointProfile = profile;
        return this.stopNative(s, 'finishing');
      }
    }
    // Counted from when the mic opened: setting it up is not their silence.
    const waited = now - (s.readyAt ?? s.startedAt);
    if (!said && s.nativeStarted && (s.loudReadings ?? 0) >= VOICE_READINGS && (s.unwordedAsks ?? 0) < MAX_UNWORDED_ASKS
      && now - s.lastSpeechEnergyAt > UNWORDED_PAUSE_MS && waited <= NO_SPEECH_MS[s.mode]) {
      s.unwordedAsks = (s.unwordedAsks ?? 0) + 1;
      s.loudReadings = 0;
      s.endpointReason = 'silence';
      s.trigger = 'unworded';
      return this.stopNative(s, 'finishing');
    }
    if (!said && waited > NO_SPEECH_MS[s.mode] + (recentlySpoke ? ENERGY_MAX_HOLD_MS : 0)) {
      s.endpointReason = 'silence';
      s.trigger = 'no_speech';
      return this.stopNative(s, 'finishing');
    }
    if (now - s.startedAt > MAX_MS[s.mode]) {
      s.endpointReason = 'silence';
      s.trigger = 'max_length';
      this.stopNative(s, 'finishing');
    }
  }

  // Ask the recognizer to finalize; its last result and 'end' event follow.
  // If they don't arrive in time, settle with what we already have.
  private stopNative(s: Session, intent: Session['intent']) {
    s.intent = intent;
    s.stoppedAt = Date.now();
    try { this.nativeMod?.stop?.(); } catch {}
    this.waitForFinal(s);
  }

  private waitForFinal(s: Session) {
    if (this.session !== s || s.stoppedAt === undefined) return;
    if (s.fallback) clearTimeout(s.fallback);
    const left = s.stoppedAt + STOP_FALLBACK_MS - Date.now();
    s.fallback = setTimeout(() => this.settleWithText(s, 'grace'), Math.max(0, Math.min(left, this.finalGraceMs(s))));
  }

  private finalGraceMs(s: Session): number {
    const said = this.text(s).trim();
    if (s.endpointReason !== 'explicitDone') {
      // Nothing heard yet, or dictation: the final may carry words no partial had.
      if (!said || s.mode === 'dictation' || ACTS_ON_MAIL.test(said)) return STOP_FALLBACK_MS;
      const { profile } = adaptivePauseThreshold(s.mode, said);
      if (profile !== 'complete_command' && profile !== 'standard_command') return STOP_FALLBACK_MS;
    } else if (!said) {
      return STOP_FALLBACK_MS;
    }
    return s.endpointReason === 'button' ? STOP_GRACE_TAP_MS : STOP_GRACE_MS;
  }

  private resolveFinalHypothesis(s: Session): {
    text: string;
    rawTop: string;
    confidence: number;
    selectedIndex: number;
    selectionReason: ReturnType<typeof selectBestHypothesis>['reason'];
    alternatives: SpeechAlternative[];
  } {
    const combined = this.text(s).trim();
    if (!combined) {
      return { text: '', rawTop: '', confidence: 0, selectedIndex: 0, selectionReason: 'top_default', alternatives: [] };
    }
    // Only run N-best on a single-segment utterance (or merge current segment
    // alternatives onto accumulated `s.committed`). Never overwrite multi-segment
    // `s.committed` with just the final segment's `s.lastAlternatives`!
    const singleSegmentFinal =
      s.current === ''
      && s.lastAlternatives.length > 0
      && s.lastAlternatives[0].transcript.trim() === combined;

    const candidateAlts = s.currentAlternatives.length
      ? s.currentAlternatives.map((alt) => ({ ...alt, transcript: mergeTranscript(s.committed, alt.transcript) }))
      : singleSegmentFinal
        ? s.lastAlternatives
        : [{ transcript: combined, confidence: s.lastAlternatives[0]?.confidence ?? 0 }];

    const picked = selectBestHypothesis(candidateAlts, s.mode, s.context);
    return {
      text: picked.text || combined,
      rawTop: picked.rawTop || combined,
      confidence: picked.confidence,
      selectedIndex: picked.selectedIndex,
      selectionReason: picked.reason,
      alternatives: picked.alternatives,
    };
  }

  // Ended by iOS, an error or the time limit, not by the person going quiet.
  private cutShort(s: Session): boolean {
    const stoppedOnThem = s.intent === 'listening' || s.trigger === 'max_length';
    return stoppedOnThem && s.lastSpeechEnergyAt > 0 && (s.stoppedAt ?? Date.now()) - s.lastSpeechEnergyAt < CUT_SHORT_MS;
  }

  private settleWithText(s: Session, settledBy: SettledBy = 'other') {
    if (this.session !== s) return;
    // It was only a noise after all. Their turn isn't over: listen again, unspoken.
    if (s.trigger === 'unworded' && s.intent === 'finishing' && s.endpointReason === 'silence' && !this.text(s).trim()) {
      if (s.fallback) clearTimeout(s.fallback);
      s.fallback = undefined;
      s.stoppedAt = undefined;
      s.trigger = undefined;
      s.intent = 'listening';
      if (this.reopen(s, true)) return;
    }
    const picked = this.resolveFinalHypothesis(s);
    const own = this.theirs(s, picked.text.trim());
    const resolved = own.removed
      ? {
          ...picked,
          text: own.text,
          rawTop: this.theirs(s, picked.rawTop).text,
          alternatives: picked.alternatives.flatMap((a) => {
            const transcript = this.theirs(s, a.transcript).text;
            return transcript ? [{ ...a, transcript }] : [];
          }),
        }
      : picked;
    const said = resolved.text.trim();
    const now = Date.now();
    const durationMs = now - s.startedAt;
    diagnostics.record({
      kind: 'listen_end',
      mode: s.mode,
      durationMs,
      reason: said ? s.endpointReason : 'silence',
      restartCount: s.restartCount,
    });
    const diagEntry = said
      ? speechDiagnostics.recordTurn({
          mode: s.mode,
          context: s.context,
          locale: s.locale,
          rawTop: resolved.rawTop,
          alternatives: resolved.alternatives,
          finalText: said,
          selectedIndex: resolved.selectedIndex,
          selectionReason: resolved.selectionReason,
          confidence: resolved.confidence,
          endpointReason: s.endpointReason,
          endpointProfile: s.endpointProfile,
          durationMs,
          restartCount: s.restartCount,
          echoFiltered: s.echoFiltered,
        })
      : null;

    const doubt = said && s.mode === 'dictation' ? findDoubt(resolved.alternatives.length ? resolved.alternatives : [{ transcript: said, confidence: resolved.confidence }]) : null;
    this.settle(
      said
        ? {
            kind: 'heard',
            text: said,
            rawTop: resolved.rawTop,
            confidence: resolved.confidence,
            alternativesCount: resolved.alternatives.length,
            ...(diagEntry ? { diagnosticId: diagEntry.id } : {}),
            sessionId: s.id,
            startedAt: s.startedAt,
            heardAt: now,
            endpointReason: s.endpointReason,
            ...(s.endpointProfile ? { endpointProfile: s.endpointProfile } : {}),
            ...(s.echoFiltered ? { echoFiltered: true } : {}),
            ...(this.lostStart(s) ? { lostStart: true } : {}),
            ...(this.cutShort(s) ? { cutShort: true } : {}),
            ...(own.removed ? { screenTrimmed: true } : {}),
            ...(s.interruptedSpeech ? { interruptedSpeech: true, bargeInMs: s.bargeInMs } : {}),
            ...(s.restartCount ? { restartCount: s.restartCount } : {}),
            ...(doubt ? { doubt } : {}),
          }
        : own.removed
          ? { kind: 'silence', screenOnly: true }
          : { kind: 'silence', ...((s.loudReadings ?? 0) >= VOICE_READINGS ? { sound: true } : {}) },
      settledBy,
    );
  }

  // Where a turn's time went: offsets and levels only, never words.
  private recordTiming(s: Session, result: ListenResult, settledBy: SettledBy) {
    const now = Date.now();
    const at = (time: number | undefined) => (time === undefined ? undefined : time - s.startedAt);
    const heardWords = result.kind === 'heard';
    diagnostics.record({
      kind: 'listen_timing',
      mode: s.mode,
      sessionId: s.id,
      code: result.kind,
      reason: s.stoppedAt === undefined ? undefined : s.endpointReason,
      trigger: s.trigger,
      profile: s.endpointProfile,
      settledBy,
      readyMs: at(s.readyAt),
      lastWordMs: heardWords ? at(s.lastChangeAt) : undefined,
      lastSoundMs: s.lastSpeechEnergyAt ? at(s.lastSpeechEnergyAt) : undefined,
      decisionMs: at(s.stoppedAt),
      wordToDecisionMs: heardWords && s.stoppedAt !== undefined ? s.stoppedAt - s.lastChangeAt : undefined,
      stopToResultMs: s.stoppedAt === undefined ? undefined : now - s.stoppedAt,
      durationMs: now - s.startedAt,
      noiseFloor: s.noise.floor === undefined ? undefined : Math.round(s.noise.floor * 10) / 10,
      peakLevel: s.peakLevel === undefined ? undefined : Math.round(s.peakLevel * 10) / 10,
      unchangedResults: s.unchangedResults,
      restartCount: s.restartCount,
      gaps: s.gaps,
      lostStart: result.kind === 'heard' ? result.lostStart : undefined,
    });
  }

  private settle(result: ListenResult, settledBy: SettledBy = 'other') {
    const s = this.session;
    if (!s) return;
    this.recordTiming(s, result, settledBy);
    if (s.tonedReadings >= 10) {
      this.roomMakesSound = s.silentReadings === 0;
      if (!s.gaps) this.settleMs = 0;
    }
    this.session = null;
    clearInterval(s.watchdog);
    if (s.proving) clearTimeout(s.proving);
    if (s.fallback) clearTimeout(s.fallback);
    micLevelStore.set(0);
    partialTextStore.set('');
    // Only abort if native recognition is still live (never fire a redundant
    // abort after onEnd() already completed, which races with the next start()).
    if (result.kind !== 'cancelled' && s.nativeActive) {
      s.nativeActive = false;
      try { this.nativeMod?.abort?.(); } catch {}
    }
    s.resolve(result);
  }
}

export const listener = new Listener();
