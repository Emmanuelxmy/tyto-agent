import { createStore } from '../lib/store';
import type { ListenMode, ListenResult } from '../voice/listener';
import type { Turn } from './types';

export type Phase = 'idle' | 'speaking' | 'listening' | 'thinking';

export interface ConversationState {
  phase: Phase;
  heard: string; // what the user last said (shown on screen)
  said: string;  // what Tyto last said
}

export interface ConversationDeps {
  speaker: { speak(text: string): Promise<'done' | 'stopped'>; stop(): void };
  listener: { listen(mode: ListenMode, hints: string[]): Promise<ListenResult>; finish(): void; cancel(): void };
  cues: { listening(): Promise<void>; thinking(): void; ended(): Promise<void>; tap(): void };
  brain: { opener(): Turn; handle(text: string): Promise<Turn>; onSilence(count: number): Turn; hints(): string[]; interrupted?(): void };
  keepAwake: { on(): void; off(): void };
}

function errorTurn(reason: Extract<ListenResult, { kind: 'error' }>['reason']): Turn {
  switch (reason) {
    case 'permission':
      return { say: "I can't use the microphone. Open the Settings app, find Tyto, and turn on Microphone and Speech Recognition.", then: 'end' };
    case 'network':
      return { say: "I couldn't hear you because the internet connection dropped. Tap to try again.", then: 'end' };
    case 'unavailable':
      return { say: "Speech recognition isn't available on this iPhone right now. Check that Siri and Dictation are allowed in Settings.", then: 'end' };
    default:
      return { say: 'Something went wrong with the microphone. Tap to try again.', then: 'end' };
  }
}

// One conversation = a loop of speak → listen → think. It runs until the
// user says goodbye, stays silent twice, or the app goes to the background.
// The screen is a single button:
//   idle      → tap starts a conversation
//   speaking  → tap cuts Tyto off and goes straight to listening
//   listening → tap means "I'm done talking"
//   thinking  → tap is ignored
export class Conversation {
  readonly state = createStore<ConversationState>({ phase: 'idle', heard: '', said: '' });
  private epoch = 0;
  private running = false;
  private finishedByTap = false;
  private cutOff = false; // tapped since the current line began

  constructor(private deps: ConversationDeps) {}

  get active(): boolean {
    return this.running;
  }

  tap(): void {
    const { phase } = this.state.get();
    if (phase === 'thinking') return;
    this.deps.cues.tap();
    if (phase === 'idle') this.start();
    else if (phase === 'speaking') this.cutSpeech();
    else if (phase === 'listening') {
      this.finishedByTap = true;
      this.deps.listener.finish();
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const epoch = ++this.epoch;
    this.deps.keepAwake.on();
    this.loop(epoch).catch((e) => console.warn('[conversation]', e));
  }

  // Stop immediately and silently (app backgrounded, signed out, phone call).
  end(): void {
    if (!this.running) return;
    this.epoch++;
    this.running = false;
    if (this.state.get().phase === 'speaking') this.cutSpeech();
    else this.deps.speaker.stop();
    this.deps.listener.cancel();
    this.deps.keepAwake.off();
    this.setPhase('idle');
  }

  // Tell the brain first: it needs the sentence being spoken at this moment,
  // so "keep going" can pick up from there.
  private cutSpeech(): void {
    if (!this.cutOff) {
      this.cutOff = true;
      this.deps.brain.interrupted?.();
    }
    this.deps.speaker.stop();
  }

  private alive(epoch: number) {
    return this.running && epoch === this.epoch;
  }

  private setPhase(phase: Phase, patch: Partial<ConversationState> = {}) {
    this.state.set((s) => ({ ...s, ...patch, phase }));
  }

  private async loop(epoch: number): Promise<void> {
    let turn = this.deps.brain.opener();
    let silences = 0;
    let endedNaturally = false;
    let micRetried = false;
    try {
      while (this.alive(epoch)) {
        if (turn.say) {
          this.cutOff = false;
          this.setPhase('speaking', { said: turn.say });
          await this.deps.speaker.speak(turn.say);
          if (!this.alive(epoch)) return;
        }
        if (turn.after) {
          try { await turn.after(); } catch (e) { console.warn('[conversation] after', e); }
          if (!this.alive(epoch)) return;
        }
        if (turn.then === 'end') {
          endedNaturally = true;
          break;
        }
        if (turn.next && !this.cutOff) {
          // Still 'speaking', so a tap while the next email loads also stops it.
          const following = await turn.next(() => this.alive(epoch) && !this.cutOff);
          if (!this.alive(epoch)) return;
          if (following) {
            turn = following;
            continue;
          }
        }

        this.setPhase('listening', { heard: '' });
        await this.deps.cues.listening();
        if (!this.alive(epoch)) return;
        this.finishedByTap = false;
        const result = await this.deps.listener.listen(turn.listen ?? 'command', this.deps.brain.hints());
        if (!this.alive(epoch)) return;

        if (result.kind === 'heard') {
          silences = 0;
          micRetried = false;
          this.setPhase('thinking', { heard: result.text });
          this.deps.cues.thinking();
          turn = await this.deps.brain.handle(result.text);
          continue;
        }
        if (result.kind === 'silence') {
          // Tapping without saying anything means "never mind".
          if (this.finishedByTap) {
            endedNaturally = true;
            break;
          }
          silences += 1;
          turn = this.deps.brain.onSilence(silences);
          continue;
        }
        if (result.kind === 'cancelled') {
          endedNaturally = true;
          break;
        }
        // The mic sometimes fails to open right after playback; one quiet
        // second try usually works. The chime still says when it's open.
        if (result.reason === 'other' && !micRetried) {
          micRetried = true;
          turn = { say: '', listen: turn.listen };
          continue;
        }
        turn = errorTurn(result.reason);
      }
    } finally {
      if (this.epoch === epoch) {
        this.running = false;
        this.deps.keepAwake.off();
        this.setPhase('idle');
        if (endedNaturally) this.deps.cues.ended().catch(() => {});
      }
    }
  }
}
