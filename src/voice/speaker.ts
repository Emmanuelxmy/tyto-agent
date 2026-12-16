import * as Speech from 'expo-speech';
import { createStore } from '../lib/store';
import { splitSentences } from '../gmail/text';
import { enterPlaybackSession } from './audioSession';
import { voiceIsInstalled, voiceStore } from './settings';

export type SpeakOutcome = 'done' | 'stopped';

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

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Text-to-speech that always finishes. iOS sometimes drops the "done"
// callback (and an uninstalled voice makes it fail silently), which used to
// leave Tyto frozen mid-conversation. Every utterance here resolves: on the
// callback, when polling sees the synthesizer has gone quiet, or on a
// generous timeout. Long text is spoken a few sentences at a time so stopping
// is instant and a single lost callback can't stall a whole email.
class Speaker {
  private generation = 0;
  private settleCurrent: ((o: SpeakOutcome) => void) | null = null;

  async speak(text: string): Promise<SpeakOutcome> {
    this.interrupt();
    const gen = ++this.generation;
    const chunks = splitSentences(text.trim(), CHUNK_CHARS);
    if (!chunks.length) return 'done';
    await enterPlaybackSession();
    await delay(60);
    for (const chunk of chunks) {
      if (gen !== this.generation) return 'stopped';
      spokenLineStore.set(chunk);
      if ((await this.say(chunk, gen)) === 'stopped') return 'stopped';
    }
    return gen === this.generation ? 'done' : 'stopped';
  }

  stop(): void {
    this.generation++;
    this.interrupt();
  }

  private interrupt() {
    this.settleCurrent?.('stopped');
    Speech.stop().catch(() => {});
  }

  private say(text: string, gen: number, retry = true): Promise<SpeakOutcome> {
    return new Promise((resolve) => {
      const { speed } = voiceStore.get();
      const voice = retry && voiceIsInstalled(voiceStore.get().voiceId) ? voiceStore.get().voiceId : undefined;
      let started = false;
      let settled = false;
      let quietPolls = 0;
      const startedAt = Date.now();

      const settle = (outcome: SpeakOutcome) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(backstop);
        if (this.settleCurrent === settle) this.settleCurrent = null;
        // Never heard a sound: most likely a broken voice. Try once more
        // with the system default instead of skipping the text.
        if (outcome === 'done' && !started && retry && voice && gen === this.generation) {
          resolve(this.say(text, gen, false));
          return;
        }
        resolve(gen === this.generation ? outcome : 'stopped');
      };
      this.settleCurrent = settle;

      const poll = setInterval(async () => {
        if (Date.now() - startedAt < 1500) return;
        const speaking = await Speech.isSpeakingAsync().catch(() => false);
        if (speaking) started = true;
        quietPolls = speaking ? 0 : quietPolls + 1;
        if (quietPolls >= 3) settle('done');
      }, 400);
      const backstop = setTimeout(() => settle('done'), estimateMs(text, speed) * 2 + 8000);

      Speech.speak(text, {
        rate: speed,
        voice,
        volume: 1,
        onStart: () => { started = true; },
        onBoundary: () => {
          if (gen === this.generation) wordBeatStore.set((n) => n + 1);
        },
        onDone: () => { started = true; settle('done'); },
        onStopped: () => settle('stopped'),
        onError: () => settle('done'),
      });
    });
  }
}

export const speaker = new Speaker();
