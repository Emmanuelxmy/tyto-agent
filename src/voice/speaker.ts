import * as Speech from 'expo-speech';
import { createStore } from '../lib/store';
import { splitSentences } from '../gmail/text';
import { enterPlaybackSession, markAudioInterrupted } from './audioSession';
import { diagnostics } from './diagnostics';
import { echoTracker } from './echoFilter';
import { voiceIsInstalled, voiceStore } from './settings';

// Distinct playback outcomes so sensitive actions (send authorization, marking
// mail read) ONLY accept verified 'done' completion — never silence-inferred
// 'uncertain', 'stopped', 'cancelled', 'timeout', or 'failed'.
// 'interrupted': iOS froze the voice mid-sentence (a call, Siri, an alarm).
export type SpeakOutcome = 'done' | 'stopped' | 'cancelled' | 'timeout' | 'uncertain' | 'failed' | 'interrupted';

export interface SpeakOptions {
  // When hands-free voice barge-in owns a playAndRecord session, keep it
  // instead of switching back to playback-only (which would kill the mic).
  useBargeInSession?: boolean;
}

// The sentence currently being spoken, for the on-screen caption.
export const spokenLineStore = createStore('');

// Counts words as iOS starts saying them, so the dust can move with the voice.
export const wordBeatStore = createStore(0);

const CHUNK_CHARS = 450;

// Rough upper bound on how long a chunk takes to say, for the backstop timer.
function estimateMs(text: string, rate: number): number {
  const words = text.split(/\s+/).length;
  return (words / (2.6 * Math.max(0.5, rate))) * 1000;
}

// Once words are arriving they keep arriving; a gap this long while iOS still
// claims to be speaking means the system has paused it. Longer than it takes to
// say one very long number or web address.
const STALL_MS = 8000;

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Text-to-speech that always settles, while strictly distinguishing verified
// completion ('done') from interruption ('stopped'), cancellation ('cancelled'),
// timeout ('timeout'), silence-after-start ('uncertain'), and failure ('failed').
// Silence after speech begins never upgrades to 'done': iOS can drop or
// interrupt audio mid-utterance (phone call, Bluetooth switch, VoiceOver).
export class Speaker {
  private generation = 0;
  private settleCurrent: ((o: SpeakOutcome) => void) | null = null;
  private doneWords = 0;  // in the chunks already finished
  private chunkWords = 0; // in the chunk being spoken
  private activeText = '';
  private lastStopLatencyMs: number | null = null;

  // Words of the latest text iOS has finished saying, so a paused email can
  // pick up at the same sentence.
  wordsSpoken(): number {
    return this.doneWords + this.chunkWords;
  }

  get stopLatencyMs(): number | null {
    return this.lastStopLatencyMs;
  }

  async speak(text: string, opts: SpeakOptions = {}): Promise<SpeakOutcome> {
    this.interrupt('cancelled');
    const gen = ++this.generation;
    const isAlive = () => gen === this.generation;
    this.doneWords = 0;
    this.chunkWords = 0;
    const trimmed = text.trim();
    const chunks = splitSentences(trimmed, CHUNK_CHARS);
    if (!chunks.length) return 'done';
    this.activeText = trimmed;
    echoTracker.markSpeechStart(trimmed);
    if (!opts.useBargeInSession) {
      // If superseded, interrupt() has already closed this line's echo window.
      // Closing it again would unguard the line now playing.
      await enterPlaybackSession(isAlive);
      if (!isAlive()) return 'stopped';
      await delay(60);
      if (!isAlive()) return 'stopped';
    }
    try {
      for (const chunk of chunks) {
        if (!isAlive()) return 'stopped';
        spokenLineStore.set(chunk);
        const outcome = await this.say(chunk, gen, true, opts);
        if (outcome === 'interrupted') markAudioInterrupted();
        if (outcome !== 'done') return outcome;
        this.doneWords += countWords(chunk);
        this.chunkWords = 0;
      }
      return isAlive() ? 'done' : 'stopped';
    } finally {
      if (isAlive()) {
        echoTracker.markSpeechEnd(trimmed);
        this.activeText = '';
      }
    }
  }

  stop(detectedAt?: number): void {
    const start = detectedAt ?? Date.now();
    this.generation++;
    this.interrupt('stopped');
    const latencyMs = Math.max(0, Date.now() - start);
    this.lastStopLatencyMs = latencyMs;
    diagnostics.record({ kind: 'interruption_stop', latencyMs });
  }

  cancel(): void {
    this.generation++;
    this.interrupt('cancelled');
  }

  private interrupt(reason: 'stopped' | 'cancelled') {
    if (this.activeText) {
      echoTracker.markSpeechEnd(this.activeText);
      this.activeText = '';
    }
    this.settleCurrent?.(reason);
    Speech.stop().catch(() => {});
  }

  private say(text: string, gen: number, retry = true, opts: SpeakOptions = {}): Promise<SpeakOutcome> {
    return new Promise((resolve) => {
      const { speed } = voiceStore.get();
      const voice = retry && voiceIsInstalled(voiceStore.get().voiceId) ? voiceStore.get().voiceId : undefined;
      let started = false;
      let settled = false;
      let quietPolls = 0;
      let lastWordAt = 0;
      const startedAt = Date.now();

      const settle = (outcome: SpeakOutcome) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(backstop);
        if (this.settleCurrent === settle) this.settleCurrent = null;
        if (gen !== this.generation) {
          resolve(outcome === 'cancelled' ? 'cancelled' : 'stopped');
          return;
        }
        // Never heard a sound: most likely a broken voice. Try once more
        // with the system default instead of skipping the text.
        if (outcome !== 'stopped' && outcome !== 'cancelled' && !started && retry && voice) {
          const ready = opts.useBargeInSession
            ? Promise.resolve()
            : enterPlaybackSession(() => gen === this.generation);
          ready
            // Interrupted meanwhile: speaking now would go into the open mic.
            .then((): SpeakOutcome | Promise<SpeakOutcome> => (gen === this.generation ? this.say(text, gen, false, opts) : 'stopped'))
            .then(resolve);
          return;
        }
        resolve(outcome === 'done' && !started ? 'failed' : outcome);
      };
      this.settleCurrent = settle;

      const poll = setInterval(async () => {
        if (Date.now() - startedAt < 1500) return;
        const speaking = await Speech.isSpeakingAsync().catch(() => false);
        if (speaking) started = true;
        quietPolls = speaking ? 0 : quietPolls + 1;
        if (speaking && lastWordAt && Date.now() - lastWordAt > STALL_MS) {
          if (!settled && gen === this.generation) Speech.stop().catch(() => {});
          settle('interrupted');
          return;
        }
        // Silence without an explicit onDone callback cannot prove the entire
        // chunk finished — report 'uncertain' if speech began, or 'failed' if not.
        if (quietPolls >= 3) settle(started ? 'uncertain' : 'failed');
      }, 400);
      const backstop = setTimeout(() => {
        if (!settled && gen === this.generation) {
          Speech.stop().catch(() => {});
        }
        settle('timeout');
      }, estimateMs(text, speed) * 2 + 8000);

      try {
        Speech.speak(text, {
          rate: speed,
          voice,
          volume: 1,
          useApplicationAudioSession: true,
          onStart: () => { if (!started) diagnostics.stage('speech_started'); started = true; },
          onBoundary: (e?: { charIndex?: number }) => {
            if (gen !== this.generation || settled) return;
            lastWordAt = Date.now();
            if (typeof e?.charIndex === 'number') this.chunkWords = countWords(text.slice(0, e.charIndex));
            wordBeatStore.set((n) => n + 1);
          },
          onDone: () => { started = true; settle('done'); },
          onStopped: () => settle('stopped'),
          onError: () => settle('failed'),
        });
      } catch {
        settle('failed');
      }
    });
  }
}

export const speaker = new Speaker();
