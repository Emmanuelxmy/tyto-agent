import { createStore } from '../lib/store';
import { RECOGNITION_SESSION } from './audioSession';
import { deviceLocale } from './settings';

// Native module; absent in Expo Go and in Jest. Required lazily so the
// bundle still loads there.
let native: any = null;
try {
  native = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {}

export type ListenMode = 'command' | 'dictation';

export type ListenResult =
  | { kind: 'heard'; text: string }
  | { kind: 'silence' }
  | { kind: 'cancelled' }
  | { kind: 'error'; reason: 'permission' | 'network' | 'unavailable' | 'other' };

// How long a pause ends the turn. Commands are short, so a brief pause means
// "done". Dictating an email involves thinking mid-sentence, so it waits longer.
const PAUSE_MS: Record<ListenMode, number> = { command: 1100, dictation: 2400 };
// How long to wait for the first word before giving up.
const NO_SPEECH_MS: Record<ListenMode, number> = { command: 7000, dictation: 10000 };
const MAX_MS: Record<ListenMode, number> = { command: 20000, dictation: 120000 };

interface Session {
  mode: ListenMode;
  resolve: (r: ListenResult) => void;
  committed: string;  // finalized segments (see onResult)
  current: string;    // latest transcript of the segment in progress
  startedAt: number;
  lastChangeAt: number;
  intent: 'listening' | 'finishing' | 'cancelling';
  // Set by the native 'start' event. A late 'aborted'/'end' from the previous
  // recognition can arrive after a new one begins; those are ignored.
  nativeStarted: boolean;
  watchdog: ReturnType<typeof setInterval>;
  fallback?: ReturnType<typeof setTimeout>;
}

// 0–1 microphone level while listening, for the dust animation.
export const micLevelStore = createStore(0);

function join(a: string, b: string): string {
  return [a, b].map((s) => s.trim()).filter(Boolean).join(' ');
}

class Listener {
  private session: Session | null = null;

  constructor() {
    if (!native?.addListener) return;
    native.addListener('start', () => {
      if (this.session) this.session.nativeStarted = true;
    });
    native.addListener('result', (e: any) => this.onResult(e));
    native.addListener('error', (e: any) => this.onError(e));
    native.addListener('end', () => this.onEnd());
    native.addListener('volumechange', (e: any) => {
      // The native value runs from -2 (silence) to 10; room noise sits
      // around 0–1 and speech around 4–8, so map 1→0 and 7→1.
      const db = typeof e?.value === 'number' ? e.value : 0;
      if (this.session) micLevelStore.set(Math.max(0, Math.min(1, (db - 1) / 6)));
    });
  }

  available(): boolean {
    try {
      return !!native?.isRecognitionAvailable?.();
    } catch {
      return false;
    }
  }

  async hasPermission(): Promise<boolean> {
    try {
      return !!(await native?.getPermissionsAsync?.())?.granted;
    } catch {
      return false;
    }
  }

  async requestPermission(): Promise<boolean> {
    try {
      return !!(await native?.requestPermissionsAsync?.())?.granted;
    } catch {
      return false;
    }
  }

  listen(mode: ListenMode, hints: string[] = []): Promise<ListenResult> {
    this.cancel();
    if (!native) return Promise.resolve({ kind: 'error', reason: 'unavailable' });
    return new Promise((resolve) => {
      const now = Date.now();
      const session: Session = {
        mode,
        resolve,
        committed: '',
        current: '',
        startedAt: now,
        lastChangeAt: now,
        intent: 'listening',
        nativeStarted: false,
        watchdog: setInterval(() => this.tick(), 150),
      };
      this.session = session;
      micLevelStore.set(0);
      try {
        native.start({
          lang: deviceLocale(),
          interimResults: true,
          // Continuous mode never stops on its own; our pause detection
          // decides. Non-continuous ends at the first pause on iOS 18+ (and
          // after 3 silent seconds otherwise), which cuts people off.
          continuous: true,
          addsPunctuation: mode === 'dictation',
          iosTaskHint: mode === 'dictation' ? 'dictation' : 'unspecified',
          contextualStrings: ['Tyto', 'inbox', 'unread', 'archive', 'reply', ...hints].slice(0, 100),
          iosCategory: RECOGNITION_SESSION,
          volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
        });
      } catch {
        this.settle({ kind: 'error', reason: 'other' });
      }
    });
  }

  // The user tapped: stop now and use whatever was heard.
  finish(): void {
    const s = this.session;
    if (!s || s.intent !== 'listening') return;
    this.stopNative(s, 'finishing');
  }

  // Throw the turn away (app backgrounded, conversation ended).
  cancel(): void {
    const s = this.session;
    if (!s) return;
    s.intent = 'cancelling';
    try { native?.abort?.(); } catch {}
    this.settle({ kind: 'cancelled' });
  }

  private text(s: Session): string {
    return join(s.committed, s.current);
  }

  private onResult(e: any) {
    const s = this.session;
    if (!s) return;
    const text = String(e?.results?.[0]?.transcript ?? '').trim();
    // On iOS 18+ a continuous session reports one "final" result per pause,
    // and the next segment starts fresh — so finals are banked and interim
    // results only describe the segment in progress. Earlier iOS versions
    // send one growing transcript and a single final at the end; the same
    // bookkeeping covers both.
    if (e?.isFinal) {
      s.committed = join(s.committed, text);
      s.current = '';
    } else {
      if (text === s.current) return;
      s.current = text;
    }
    s.lastChangeAt = Date.now();
  }

  private onError(e: any) {
    const s = this.session;
    if (!s) return;
    const code: string = e?.error ?? '';
    if (code === 'aborted' && !s.nativeStarted) return;
    if (code === 'aborted' && s.intent === 'cancelling') return this.settle({ kind: 'cancelled' });
    if (code === 'interrupted') return this.settle({ kind: 'cancelled' });
    if (this.text(s)) return this.settleWithText(s);
    if (code === 'no-speech' || code === 'speech-timeout' || code === 'aborted') return this.settle({ kind: 'silence' });
    if (code === 'not-allowed') return this.settle({ kind: 'error', reason: 'permission' });
    if (code === 'network') return this.settle({ kind: 'error', reason: 'network' });
    if (code === 'service-not-allowed' || code === 'language-not-supported') return this.settle({ kind: 'error', reason: 'unavailable' });
    this.settle({ kind: 'error', reason: 'other' });
  }

  private onEnd() {
    const s = this.session;
    if (!s) return;
    if (!s.nativeStarted && s.intent === 'listening') return;
    this.settleWithText(s);
  }

  private tick() {
    const s = this.session;
    if (!s || s.intent !== 'listening') return;
    const now = Date.now();
    const said = this.text(s);
    if (said && now - s.lastChangeAt > PAUSE_MS[s.mode]) return this.stopNative(s, 'finishing');
    if (!said && now - s.startedAt > NO_SPEECH_MS[s.mode]) return this.stopNative(s, 'finishing');
    if (now - s.startedAt > MAX_MS[s.mode]) this.stopNative(s, 'finishing');
  }

  // Ask the recognizer to finalize; its last result and 'end' event follow.
  // If they never arrive, settle with what we already have.
  private stopNative(s: Session, intent: Session['intent']) {
    s.intent = intent;
    try { native?.stop?.(); } catch {}
    s.fallback = setTimeout(() => this.settleWithText(s), 1500);
  }

  private settleWithText(s: Session) {
    if (this.session !== s) return;
    const said = this.text(s).trim();
    this.settle(said ? { kind: 'heard', text: said } : { kind: 'silence' });
  }

  private settle(result: ListenResult) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearInterval(s.watchdog);
    if (s.fallback) clearTimeout(s.fallback);
    micLevelStore.set(0);
    // Make sure the recognizer is really off before Tyto speaks again.
    if (result.kind !== 'cancelled') {
      try { native?.abort?.(); } catch {}
    }
    s.resolve(result);
  }
}

export const listener = new Listener();
