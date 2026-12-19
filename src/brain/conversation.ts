import { createStore } from '../lib/store';
import type { ListenMode, ListenResult } from '../voice/listener';
import type { SpeakOutcome } from '../voice/speaker';
import type { InputMeta, Turn } from './types';
import { NO_TASK, type TaskView } from './view';

export type Phase = 'idle' | 'speaking' | 'listening' | 'thinking';

export interface ConversationState {
  phase: Phase;
  heard: string; // what the user last said (shown on screen)
  said: string;  // what Tyto last said
  // 'listening' starts before the recognizer does. This turns true only when
  // it reports that it is actually hearing.
  micReady: boolean;
  // What the user is working on, from the brain's own state.
  task: TaskView;
  // Stopped with the place kept. Nothing is speaking and the mic is off.
  paused: boolean;
}

// Commands the screen may run on the user's behalf. Neither can send.
export type ScreenCommand = 'check sent' | 'read it back';
const SCREEN_COMMANDS: ReadonlySet<string> = new Set<ScreenCommand>(['check sent', 'read it back']);

export interface ConversationDeps {
  speaker: { speak(text: string): Promise<SpeakOutcome>; stop(): void; cancel?(): void; wordsSpoken?(): number };
  listener: {
    listen(mode: ListenMode, hints: string[], onReady?: () => void): Promise<ListenResult>;
    finish(): void;
    cancel(): void;
    partial?(): string;
  };
  cues: { listening(): Promise<void>; thinking(): void; ended(): Promise<void>; tap(): void; beforeListen?(): Promise<void> };
  brain: {
    // `resumed`: the user is coming back from a pause.
    opener(resumed?: boolean): Turn;
    // The next email, while the user has asked for non-stop reading.
    // `wanted` turns false if they tap while it is loading; then nothing has
    // changed and the answer is null.
    advance?(wanted: () => boolean): Promise<Turn | null>;
    // Dictation cut short by a pause or a call. To keep, never to act on.
    onPartial?(text: string): void;
    handle(text: string, meta?: InputMeta): Promise<Turn>;
    onSilence(count: number): Turn;
    hints(): string[];
    onSessionEnd?(): void;
    view?(): TaskView;
    // A new deliberate command arrived (spoken or chosen on screen).
    onCommand?(): void;
  };
  keepAwake: { on(): void; off(): void };
  // Give the audio session back once Tyto has gone quiet.
  releaseAudio?(): void;
}

// Gmail or the AI can take several seconds; silence that long sounds broken.
const STILL_WORKING_MS = 5000;
// Between emails in non-stop reading: room to tap before the next one.
const BETWEEN_EMAILS_MS = 1500;

function errorTurn(reason: Extract<ListenResult, { kind: 'error' }>['reason']): Turn {
  switch (reason) {
    case 'permission':
      return { say: "I can't use the microphone. Open Settings, find Tyto, and turn on Microphone and Speech Recognition.", then: 'end' };
    case 'network':
      return { say: "I couldn't hear you because the internet dropped. Tap to try again.", then: 'end' };
    case 'unavailable':
      return { say: "Speech recognition isn't available right now. Check Siri and Dictation in Settings.", then: 'end' };
    case 'audio_route':
      return { say: 'Audio changed while I was listening. Tap to try again.', then: 'end' };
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
// pause() works in every phase but idle, and the next tap resumes.
export class Conversation {
  readonly state = createStore<ConversationState>({ phase: 'idle', heard: '', said: '', micReady: false, task: NO_TASK, paused: false });
  private epoch = 0;
  private listenSeq = 0;
  private running = false;
  private finishedByTap = false;
  private screenCommand: ScreenCommand | null = null;
  private cutOff = false;
  private speakingTurn: Turn | null = null;
  private dictating = false;

  constructor(private deps: ConversationDeps) {
    this.state.set((s) => ({ ...s, task: this.readTask() }));
  }

  get active(): boolean {
    return this.running;
  }

  tap(): void {
    const { phase } = this.state.get();
    if (phase === 'thinking') return;
    this.deps.cues.tap();
    if (phase === 'idle') this.start();
    else if (phase === 'speaking') {
      this.cutOff = true;
      this.deps.speaker.stop();
    }
    else if (phase === 'listening' && !this.finishedByTap) {
      this.finishedByTap = true;
      this.deps.listener.finish();
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const epoch = ++this.epoch;
    const resumed = this.state.get().paused;
    this.state.set((s) => ({ ...s, paused: false }));
    this.deps.keepAwake.on();
    this.loop(epoch, resumed).catch((e) => console.warn('[conversation]', e));
  }

  // Run a recovery command chosen on screen, through the same route as the
  // spoken one. Only from rest: the options view pauses listening first, so
  // there is never a live microphone to race. Returns false if refused.
  perform(command: ScreenCommand): boolean {
    if (!SCREEN_COMMANDS.has(command)) return false;
    if (this.running) return false;
    this.screenCommand = command;
    this.start();
    return true;
  }

  // Re-read the task (after an outside change such as a new account).
  refresh(): void {
    this.state.set((s) => ({ ...s, task: this.readTask() }));
  }

  private readTask(): TaskView {
    try {
      return this.deps.brain.view?.() ?? NO_TASK;
    } catch {
      return NO_TASK;
    }
  }

  // Stop talking and listening now, and keep the place. Quiet when iOS forced it
  // (a call, the app left the screen). Returns false if nothing was running.
  pause(opts: { quiet?: boolean } = {}): boolean {
    if (!this.running) return false;
    this.halt(true);
    if (!opts.quiet) this.deps.cues.ended().catch(() => {});
    return true;
  }

  // For the one gesture that does both.
  togglePause(): void {
    if (!this.pause()) this.start();
  }

  // Stop immediately and silently, with nothing to come back to (signed out).
  end(): void {
    if (!this.running) {
      this.state.set((s) => (s.paused ? { ...s, paused: false } : s));
      return;
    }
    this.halt(false);
  }

  private halt(paused: boolean): void {
    const partial = this.dictating ? this.deps.listener.partial?.() : '';
    this.epoch++;
    this.running = false;
    this.dictating = false;
    // Before the voice is cut, while its position is still known.
    this.reportSpoken('cancelled');
    if (partial) this.deps.brain.onPartial?.(partial);
    if (this.deps.speaker.cancel) this.deps.speaker.cancel();
    else this.deps.speaker.stop();
    this.deps.listener.cancel();
    this.deps.brain.onSessionEnd?.();
    this.deps.keepAwake.off();
    this.setPhase('idle', { paused });
    this.deps.releaseAudio?.();
  }

  // Once per spoken turn, whoever gets there first.
  private reportSpoken(outcome: SpeakOutcome): void {
    const turn = this.speakingTurn;
    this.speakingTurn = null;
    turn?.onSpoken?.(outcome, this.deps.speaker.wordsSpoken?.());
  }

  // Wait for the brain, saying so once if it takes long.
  private async think<T>(work: Promise<T>, epoch: number): Promise<T> {
    let spoke = false;
    const timer = setTimeout(() => {
      if (!this.alive(epoch)) return;
      spoke = true;
      const sending = this.readTask().draft?.stage === 'sending';
      this.deps.speaker.speak(sending ? 'Still sending.' : 'Still working on it.').catch(() => {});
    }, STILL_WORKING_MS);
    try {
      return await work;
    } finally {
      clearTimeout(timer);
      if (spoke && this.alive(epoch)) this.deps.speaker.stop();
    }
  }

  private alive(epoch: number) {
    return this.running && epoch === this.epoch;
  }

  private setPhase(phase: Phase, patch: Partial<ConversationState> = {}) {
    const task = this.readTask();
    this.state.set((s) => ({ ...s, micReady: false, ...patch, phase, task }));
  }

  private async loop(epoch: number, resumed: boolean): Promise<void> {
    const chosen = this.screenCommand;
    this.screenCommand = null;
    let turn: Turn;
    if (chosen) {
      this.setPhase('thinking', { heard: '' });
      this.deps.brain.onCommand?.();
      // No listenId: those come from the recognizer's own counter, and a made-up
      // one could make later spoken commands look stale.
      const at = Date.now();
      turn = await this.think(this.deps.brain.handle(chosen, { startedAt: at, heardAt: at }), epoch);
      if (!this.alive(epoch)) return;
    } else {
      turn = this.deps.brain.opener(resumed);
    }
    let silences = 0;
    let endedNaturally = false;
    let paused = false;
    let finished = true; // false when iOS cut in: no chime over a phone call
    let micRetried = false;
    try {
      while (this.alive(epoch)) {
        if (turn.say) {
          this.cutOff = false;
          this.speakingTurn = turn;
          this.setPhase('speaking', { said: turn.say });
          let outcome: SpeakOutcome = 'failed';
          try {
            outcome = await this.deps.speaker.speak(turn.say);
          } catch (e) {
            console.warn('[conversation] speak', e);
            outcome = 'failed';
          }
          if (!this.alive(epoch)) return; // halt() has already reported it
          this.reportSpoken(outcome);
          // A call or Siri has the audio. Opening the mic now would listen in.
          if (outcome === 'interrupted') {
            paused = true;
            finished = false;
            break;
          }
          // A finished readback can change what "send" would do.
          this.state.set((s) => ({ ...s, task: this.readTask() }));
        }
        if (turn.after) {
          try { await turn.after(); } catch (e) { console.warn('[conversation] after', e); }
          if (!this.alive(epoch)) return;
        }
        if (turn.then === 'end' || turn.then === 'pause') {
          endedNaturally = true;
          paused = turn.then === 'pause';
          break;
        }
        if (turn.then === 'advance' && !this.cutOff && this.deps.brain.advance) {
          await new Promise((r) => setTimeout(r, BETWEEN_EMAILS_MS));
          if (!this.alive(epoch)) return;
          // Checked before the next email is opened: "reply" after a tap must
          // mean the one that was just read.
          if (!this.cutOff) {
            // Still 'speaking', so a tap while the next email loads counts too.
            const following = await this.think(this.deps.brain.advance(() => this.alive(epoch) && !this.cutOff), epoch);
            if (!this.alive(epoch)) return;
            if (following) {
              turn = following;
              continue;
            }
          }
        }

        if (this.deps.cues.beforeListen) {
          await this.deps.cues.beforeListen();
          if (!this.alive(epoch)) return;
        }
        this.setPhase('listening', { heard: '' });
        await this.deps.cues.listening();
        if (!this.alive(epoch)) return;
        this.finishedByTap = false;
        const listenId = ++this.listenSeq;
        const listenStartedAt = Date.now();
        this.dictating = turn.listen === 'dictation';
        const result = await this.deps.listener.listen(turn.listen ?? 'command', this.deps.brain.hints(), () => {
          if (this.alive(epoch) && listenId === this.listenSeq && this.state.get().phase === 'listening') {
            this.state.set((s) => ({ ...s, micReady: true }));
          }
        });
        if (!this.alive(epoch) || listenId !== this.listenSeq) return;
        this.dictating = false;

        if (result.kind === 'heard') {
          silences = 0;
          micRetried = false;
          this.setPhase('thinking', { heard: result.text });
          this.deps.brain.onCommand?.();
          this.deps.cues.thinking();
          const meta: InputMeta = {
            listenId: result.sessionId ?? listenId,
            startedAt: result.startedAt ?? listenStartedAt,
            heardAt: result.heardAt ?? Date.now(),
            ...(result.stale ? { stale: true } : {}),
          };
          turn = await this.think(this.deps.brain.handle(result.text, meta), epoch);
          if (!this.alive(epoch)) return;
          continue;
        }
        if (result.kind === 'silence') {
          // Tapping without saying anything means "not now".
          if (this.finishedByTap) {
            endedNaturally = true;
            paused = true;
            break;
          }
          silences += 1;
          turn = this.deps.brain.onSilence(silences);
          continue;
        }
        if (result.kind === 'cancelled') {
          endedNaturally = true;
          paused = true;
          finished = !result.interrupted;
          if (turn.listen === 'dictation' && result.text) this.deps.brain.onPartial?.(result.text);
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
        this.deps.brain.onSessionEnd?.();
        this.deps.keepAwake.off();
        this.dictating = false;
        this.setPhase('idle', { paused });
        if (endedNaturally && finished) this.deps.cues.ended().catch(() => {});
        else this.deps.releaseAudio?.();
      }
    }
  }
}
