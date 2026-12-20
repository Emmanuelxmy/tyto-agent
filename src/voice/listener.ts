import { createStore } from '../lib/store';
import { BARGE_IN_SESSION, markAudioInterrupted, noteAudioUse, RECOGNITION_SESSION } from './audioSession';
import { diagnostics } from './diagnostics';
import {
  detectDictationCompletion,
  EchoTracker,
  echoTracker as sharedEchoTracker,
  mergeTranscript,
  needsContinuationGrace,
} from './echoFilter';
import { deviceLocale } from './settings';

// Native module; absent in Expo Go and in Jest. Required lazily so the
// bundle still loads there.
let native: any = null;
try {
  native = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {}

// 'decision' is a command given after hearing an email or a list: extra room
// before the first word, plus pause tolerance for natural mid-sentence thinking.
export type ListenMode = 'command' | 'decision' | 'dictation';

export type EndpointReason = 'silence' | 'explicitDone' | 'button' | 'restartFlush' | 'interrupt';

export type ListenResult =
  | {
      kind: 'heard';
      text: string;
      sessionId?: number;
      startedAt?: number;
      heardAt?: number;
      stale?: boolean;
      endpointReason?: EndpointReason;
      echoFiltered?: boolean;
      interruptedSpeech?: boolean;
      bargeInMs?: number;
      restartCount?: number;
    }
  | { kind: 'silence' }
  // `interrupted`: iOS took the microphone (a call, Siri). `text` is what was
  // heard up to then; it is never acted on, only kept.
  | { kind: 'cancelled'; interrupted?: boolean; text?: string }
  | { kind: 'error'; reason: 'permission' | 'network' | 'unavailable' | 'audio_route' | 'other' };

export interface BargeInOptions {
  hints?: string[];
  onUserSpeech: (info: { detectedAt: number; preview: string }) => void;
}

// Tuned silence/end-of-speech thresholds:
// - Short commands tolerate natural breaths (1.6s) and extend to 3.8s when the
//   utterance starts dictation ("reply, ...") or trails off on a hesitation or
//   conjunction ("actually", "and", "but", "um"), so a 3s thinking pause +
//   mid-sentence correction stays in one turn.
// - Dictation tolerates a 4.5s thinking pause (5.5s on trailing continuations)
//   and supports explicit hands-free completion ("done", "that's all") or the
//   accessible Done control.
export const PAUSE_MS: Record<ListenMode, number> = { command: 1600, decision: 1600, dictation: 4500 };
export const CONTINUATION_PAUSE_MS: Record<ListenMode, number> = { command: 3800, decision: 3800, dictation: 5500 };
export const NO_SPEECH_MS: Record<ListenMode, number> = { command: 7000, decision: 20000, dictation: 12000 };
export const MAX_MS: Record<ListenMode, number> = { command: 25000, decision: 45000, dictation: 180000 };

// Active voice energy (from iOS volumechange dB scale -2..10) delays silence
// endpointing so ASR latency never chops the user off mid-word.
const SPEECH_ENERGY_DB = 2.2;
const SPEECH_ENERGY_HOLD_MS = 900;
const MAX_DICTATION_RESTARTS = 6;
const STOP_FALLBACK_MS = 1500;

interface Session {
  id: number;
  mode: ListenMode;
  hints: string[];
  resolve: (r: ListenResult) => void;
  committed: string;  // finalized segments banked across pauses/restarts
  current: string;    // latest interim transcript of the segment in progress
  startedAt: number;
  lastChangeAt: number;
  lastFinalAt: number;
  lastSpeechEnergyAt: number;
  intent: 'listening' | 'finishing' | 'cancelling';
  endpointReason: EndpointReason;
  // True once native 'start' has fired for the current recognizer task.
  nativeStarted: boolean;
  // True while native recognition is live (cleared on 'end' so we never emit a
  // redundant abort() that races with the next start()).
  nativeActive: boolean;
  restarting: boolean;
  restartCount: number;
  echoFiltered: boolean;
  interruptedSpeech: boolean;
  bargeInMs?: number;
  onReady?: () => void;
  watchdog: ReturnType<typeof setInterval>;
  fallback?: ReturnType<typeof setTimeout>;
}

interface BargeInSession {
  id: number;
  hints: string[];
  committed: string;
  current: string;
  startedAt: number;
  lastChangeAt: number;
  lastFinalAt: number;
  lastSpeechEnergyAt: number;
  nativeStarted: boolean;
  nativeActive: boolean;
  triggered: boolean;
  triggeredAt?: number;
  echoFiltered: boolean;
  onUserSpeech: (info: { detectedAt: number; preview: string }) => void;
}

// 0–1 microphone level while listening, for the dust animation.
export const micLevelStore = createStore(0);
// Live partial text during active dictation (never logged to diagnostics).
export const partialTextStore = createStore('');

export class Listener {
  private session: Session | null = null;
  private bargeIn: BargeInSession | null = null;
  private nextSessionId = 0;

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

  // Start echo-guarded voice monitoring while Tyto is speaking. Pure TTS echo
  // is rejected; real user speech invokes `onUserSpeech` immediately so the
  // conversation loop can stop TTS (<300ms) and promote this exact live
  // session into listening without losing the first words.
  startBargeIn(opts: BargeInOptions): boolean {
    this.stopBargeIn();
    if (this.session || !this.nativeMod?.start) return false;
    const now = Date.now();
    const b: BargeInSession = {
      id: ++this.nextSessionId,
      hints: opts.hints ?? [],
      committed: '',
      current: '',
      startedAt: now,
      lastChangeAt: now,
      lastFinalAt: 0,
      lastSpeechEnergyAt: 0,
      nativeStarted: false,
      nativeActive: true,
      triggered: false,
      echoFiltered: false,
      onUserSpeech: opts.onUserSpeech,
    };
    this.bargeIn = b;
    noteAudioUse();
    try {
      this.nativeMod.start({
        lang: deviceLocale(),
        interimResults: true,
        continuous: true,
        addsPunctuation: false,
        iosTaskHint: 'unspecified',
        contextualStrings: ['Tyto', 'wait', 'stop', 'pause', 'reply', ...(opts.hints ?? [])].slice(0, 100),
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
  promoteBargeInToListen(mode: ListenMode, hints: string[] = [], onReady?: () => void): Promise<ListenResult> | null {
    const b = this.bargeIn;
    if (!b || !b.nativeActive) return null;
    this.bargeIn = null;
    return new Promise((resolve) => {
      const now = Date.now();
      const session: Session = {
        id: b.id,
        mode,
        hints,
        resolve,
        committed: b.committed,
        current: b.current,
        startedAt: b.triggeredAt ?? b.startedAt,
        lastChangeAt: b.lastChangeAt || now,
        lastFinalAt: b.lastFinalAt,
        lastSpeechEnergyAt: b.lastSpeechEnergyAt,
        intent: 'listening',
        endpointReason: 'silence',
        nativeStarted: b.nativeStarted,
        nativeActive: b.nativeActive,
        restarting: false,
        restartCount: 0,
        echoFiltered: b.echoFiltered,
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
      try { this.nativeMod?.abort?.(); } catch {}
    }
    micLevelStore.set(0);
  }

  listen(mode: ListenMode, hints: string[] = [], onReady?: () => void): Promise<ListenResult> {
    this.stopBargeIn();
    this.cancel();
    if (!this.nativeMod) return Promise.resolve({ kind: 'error', reason: 'unavailable' });
    return new Promise((resolve) => {
      const now = Date.now();
      const session: Session = {
        id: ++this.nextSessionId,
        mode,
        hints,
        resolve,
        committed: '',
        current: '',
        startedAt: now,
        lastChangeAt: now,
        lastFinalAt: 0,
        lastSpeechEnergyAt: 0,
        intent: 'listening',
        endpointReason: 'silence',
        nativeStarted: false,
        nativeActive: false,
        restarting: false,
        restartCount: 0,
        echoFiltered: false,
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
      this.nativeMod.start({
        lang: deviceLocale(),
        interimResults: true,
        // Continuous mode keeps recognition alive across short pauses; our
        // voice-activity + continuation-aware endpointing decides when done.
        continuous: true,
        addsPunctuation: s.mode === 'dictation',
        iosTaskHint: s.mode === 'dictation' ? 'dictation' : 'unspecified',
        contextualStrings: ['Tyto', 'inbox', 'unread', 'archive', 'reply', ...s.hints].slice(0, 100),
        iosCategory: RECOGNITION_SESSION,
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
    this.stopNative(s, 'finishing');
  }

  // Words heard so far in the open turn, so a pause or call keeps half-dictated text.
  partial(): string {
    if (this.session) return this.text(this.session).trim();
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

  private onStart() {
    if (this.bargeIn) {
      this.bargeIn.nativeStarted = true;
      this.bargeIn.nativeActive = true;
      return;
    }
    const s = this.session;
    if (!s) return;
    s.nativeStarted = true;
    s.nativeActive = true;
    s.restarting = false;
    const ready = s.onReady;
    s.onReady = undefined;
    try { ready?.(); } catch {}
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
      if (db >= SPEECH_ENERGY_DB) this.bargeIn.lastSpeechEnergyAt = now;
      return;
    }
    if (this.session?.nativeStarted) {
      micLevelStore.set(Math.max(0, Math.min(1, (db - 1) / 6)));
      if (db >= SPEECH_ENERGY_DB) {
        this.session.lastSpeechEnergyAt = now;
      }
    }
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
    const raw = String(e?.results?.[0]?.transcript ?? '').trim();
    if (!raw) return;

    const now = Date.now();
    // Filter TTS self-echo / post-playback acoustic tail so Tyto never treats
    // its own synthesized speech as a user instruction.
    const echoCheck = this.echo.evaluate(raw, now);
    if (echoCheck.isEcho) {
      s.echoFiltered = true;
      diagnostics.record({ kind: 'barge_in_echo_rejected', mode: s.mode });
      return;
    }
    const text = echoCheck.cleaned;
    if (echoCheck.strippedWords > 0) s.echoFiltered = true;
    if (!text) return;

    const pauseBeforeSegmentMs = s.current === '' && s.lastFinalAt > 0
      ? Math.max(0, now - s.lastFinalAt)
      : Math.max(0, now - s.lastChangeAt);

    // Hands-free dictation completion: check BEFORE banking an isFinal segment
    // so a standalone post-pause "done" / "that's all" is recognized and stripped
    // cleanly without ever being mistaken for quoted draft text.
    if (s.mode === 'dictation' && s.intent === 'listening') {
      const check = detectDictationCompletion(s.committed, text, pauseBeforeSegmentMs);
      if (check.completed) {
        s.committed = check.body;
        s.current = '';
        s.lastChangeAt = now;
        s.endpointReason = 'explicitDone';
        partialTextStore.set(check.body);
        this.stopNative(s, 'finishing');
        return;
      }
    }

    if (e?.isFinal) {
      s.committed = mergeTranscript(s.committed, text);
      s.current = '';
      s.lastFinalAt = now;
    } else {
      if (text === s.current) return;
      s.current = text;
    }
    s.lastChangeAt = now;

    const full = this.text(s);
    partialTextStore.set(full);
  }

  private onBargeInResult(b: BargeInSession, e: any) {
    if (!b.nativeStarted) return;
    const raw = String(e?.results?.[0]?.transcript ?? '').trim();
    if (!raw) return;
    const now = Date.now();
    const check = this.echo.isRealBargeInSpeech(raw, now);
    if (!check.triggered) {
      diagnostics.record({ kind: 'barge_in_echo_rejected', mode: 'barge_in' });
      return;
    }
    const cleaned = check.cleaned;
    if (cleaned.length < raw.length) b.echoFiltered = true;
    if (e?.isFinal) {
      b.committed = mergeTranscript(b.committed, cleaned);
      b.current = '';
      b.lastFinalAt = now;
    } else {
      b.current = cleaned;
    }
    b.lastChangeAt = now;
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
      return this.settle({ kind: 'cancelled', interrupted: true, text: this.text(s).trim() });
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

    s.nativeActive = false;
    if (this.text(s)) {
      diagnostics.record({ kind: 'error', category: 'recognition', code, mode: s.mode });
      return this.settleWithText(s);
    }
    if (code === 'audio-capture') {
      diagnostics.record({ kind: 'error', category: 'audio_session', code, mode: s.mode });
      return this.settle({ kind: 'error', reason: 'audio_route' });
    }
    if (code === 'no-speech' || code === 'speech-timeout' || code === 'aborted') return this.settle({ kind: 'silence' });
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
    this.settleWithText(s);
  }

  private shouldRestartDictation(s: Session): boolean {
    if (s.restarting || s.restartCount >= MAX_DICTATION_RESTARTS) return false;
    const now = Date.now();
    if (now - s.startedAt >= MAX_MS.dictation) return false;
    const said = this.text(s).trim();
    if (!said) return now - s.startedAt < NO_SPEECH_MS.dictation;
    return now - Math.max(s.lastChangeAt, s.lastSpeechEnergyAt) < this.effectivePauseMs(s, said);
  }

  private restartDictation(s: Session): void {
    s.committed = this.text(s).trim();
    s.current = '';
    s.restarting = true;
    s.restartCount += 1;
    s.lastFinalAt = Date.now();
    diagnostics.record({ kind: 'listen_restart', mode: s.mode, restartCount: s.restartCount });
    this.startNativeTask(s);
  }

  private effectivePauseMs(s: Session, said: string): number {
    if (needsContinuationGrace(said)) return CONTINUATION_PAUSE_MS[s.mode];
    return PAUSE_MS[s.mode];
  }

  private tick() {
    const s = this.session;
    if (!s || s.intent !== 'listening') return;
    const now = Date.now();
    const said = this.text(s);

    // Do not finalize while live microphone speech energy is still active.
    const recentlySpoke = s.lastSpeechEnergyAt > 0 && now - s.lastSpeechEnergyAt < SPEECH_ENERGY_HOLD_MS;
    const lastActivityAt = Math.max(s.lastChangeAt, s.lastSpeechEnergyAt);

    if (said && !recentlySpoke && now - lastActivityAt > this.effectivePauseMs(s, said)) {
      s.endpointReason = 'silence';
      return this.stopNative(s, 'finishing');
    }
    if (!said && !recentlySpoke && now - s.startedAt > NO_SPEECH_MS[s.mode]) {
      s.endpointReason = 'silence';
      return this.stopNative(s, 'finishing');
    }
    if (now - s.startedAt > MAX_MS[s.mode]) {
      s.endpointReason = 'silence';
      this.stopNative(s, 'finishing');
    }
  }

  // Ask the recognizer to finalize; its last result and 'end' event follow.
  // If they never arrive, settle with what we already have.
  private stopNative(s: Session, intent: Session['intent']) {
    s.intent = intent;
    try { this.nativeMod?.stop?.(); } catch {}
    s.fallback = setTimeout(() => this.settleWithText(s), STOP_FALLBACK_MS);
  }

  private settleWithText(s: Session) {
    if (this.session !== s) return;
    const said = this.text(s).trim();
    const now = Date.now();
    diagnostics.record({
      kind: 'listen_end',
      mode: s.mode,
      durationMs: now - s.startedAt,
      reason: said ? s.endpointReason : 'silence',
      restartCount: s.restartCount,
    });
    this.settle(
      said
        ? {
            kind: 'heard',
            text: said,
            sessionId: s.id,
            startedAt: s.startedAt,
            heardAt: now,
            endpointReason: s.endpointReason,
            ...(s.echoFiltered ? { echoFiltered: true } : {}),
            ...(s.interruptedSpeech ? { interruptedSpeech: true, bargeInMs: s.bargeInMs } : {}),
            ...(s.restartCount ? { restartCount: s.restartCount } : {}),
          }
        : { kind: 'silence' },
    );
  }

  private settle(result: ListenResult) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearInterval(s.watchdog);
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
