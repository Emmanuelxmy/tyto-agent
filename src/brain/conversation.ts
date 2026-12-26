import { createStore } from '../lib/store';
import { diagnostics } from '../voice/diagnostics';
import type { BargeInOptions, EndpointReason, ListenMode, ListenOptions, ListenResult } from '../voice/listener';
import type { SpeakOptions, SpeakOutcome } from '../voice/speaker';
import { speechDiagnostics } from '../voice/speechDiagnostics';
import { errorTag } from '../lib/errorTag';
import type { ListenContext } from '../voice/vocabulary';
import { matchCommand } from './commands';
import type { HomeResult } from './assistant';
import type { InputMeta, Turn } from './types';
import { NO_TASK, type TaskView } from './view';

export type Phase = 'idle' | 'speaking' | 'listening' | 'thinking';
export type ConversationStatus = 'ready' | 'speaking' | 'listening' | 'processing' | 'paused';

export interface ConversationState {
  phase: Phase;
  status: ConversationStatus;
  heard: string; // what the user last said (shown on screen)
  said: string;  // what Tyto last said
  // 'listening' starts before the recognizer does. This turns true only when
  // it reports that it is actually hearing.
  micReady: boolean;
  listenMode?: ListenMode;
  // What the user is working on, from the brain's own state.
  task: TaskView;
  // Stopped with the place kept. Nothing is speaking and the mic is off.
  paused: boolean;
  // Whether hands-free voice barge-in is available on the current audio setup
  // (false when VoiceOver is active or hardware barge-in is unsupported).
  voiceBargeInAvailable: boolean;
}

// Commands the screen may run on the user's behalf. None can send.
export type ScreenCommand = 'check sent' | 'read it back' | 'help';
const SCREEN_COMMANDS: ReadonlySet<string> = new Set<ScreenCommand>(['check sent', 'read it back', 'help']);

export interface ConversationDeps {
  speaker: {
    speak(text: string, opts?: SpeakOptions): Promise<SpeakOutcome>;
    stop(detectedAt?: number): void;
    cancel?(): void;
    wordsSpoken?(): number;
  };
  listener: {
    listen(mode: ListenMode, hints: string[], onReady?: () => void, opts?: ListenOptions): Promise<ListenResult>;
    finish(reason?: EndpointReason): void;
    cancel(): void;
    partial?(): string;
    startBargeIn?(opts: BargeInOptions): boolean;
    promoteBargeInToListen?(mode: ListenMode, hints: string[], onReady?: () => void, opts?: ListenOptions): Promise<ListenResult> | null;
    stopBargeIn?(): void;
  };
  cues: {
    listening(): Promise<void>;
    // "Speak now", given the moment the microphone is really open. When the
    // cues offer it, the mic starts first and this plays on its start, so no
    // first word is spoken into a microphone that isn't on yet.
    ready?(): void;
    interruptListen?(): void;
    thinking(): void;
    working?(): void;
    ended(): Promise<void>;
    tap(): void;
    home?(): void;
    beforeSpeak?(): Promise<void>;
    beforeListen?(): Promise<void>;
  };
  brain: {
    // `resumed`: the user is coming back from a pause.
    opener(resumed?: boolean): Turn;
    // The next email, while the user has asked for non-stop reading.
    // `wanted` turns false if they tap while it is loading; then nothing has
    // changed and the answer is null.
    advance?(wanted: () => boolean): Promise<Turn | null>;
    // Dictation cut short by a pause, silence expiry, or a call. To keep, never to act on.
    onPartial?(text: string): void;
    handle(text: string, meta?: InputMeta): Promise<Turn>;
    onSilence(count: number): Turn;
    // How each line ended: spoken through, or cut off.
    onSpoken?(outcome: SpeakOutcome): void;
    // A line the loop said by itself, so "what did you say?" can repeat it.
    onOwnLine?(say: string): void;
    hints(): string[];
    onSessionEnd?(): void;
    goHome?(partial?: string): Promise<HomeResult> | HomeResult;
    view?(): TaskView;
    // A new deliberate command arrived (spoken or chosen on screen).
    onCommand?(): void;
  };
  keepAwake: { on(): void; off(): void };
  // Give the audio session back once Tyto has gone quiet.
  releaseAudio?(): void;
  // Restore normal audio after a system interruption on intentional resume.
  restoreAudio?(): Promise<void>;
  // Returns whether echo-guarded hands-free voice barge-in is safe to run right
  // now (false when VoiceOver is on or unsupported).
  bargeInEnabled?(): boolean | Promise<boolean>;
  // Reports whether VoiceOver is active, for InputMeta and audio coordination.
  isVoiceOverRunning?(): boolean | Promise<boolean>;
  // A second tap within this long of the last is the same double tap. The app
  // passes DOUBLE_TAP_MS; left out, every tap counts.
  doubleTapMs?: number;
}

// Gmail or the AI can take several seconds; silence that long sounds broken.
const STILL_WORKING_MS = 5000;
// A send or a slow connection can take twenty. Said once more, then left alone.
const STILL_WAITING_MS = 15000;
// Optional processing sound cadence while waiting (when enabled by user).
const WORKING_CUE_MS = 2200;
// Two taps this close are one double tap. The first has already been acted on;
// a second would undo it: cut off the greeting, pause before the tone, or throw
// away the answer they just asked for.
export const DOUBLE_TAP_MS = 600;
// Between emails in non-stop reading: room to tap before the next one.
const BETWEEN_EMAILS_MS = 1500;

function statusFor(phase: Phase, paused: boolean): ConversationStatus {
  if (phase === 'idle') return paused ? 'paused' : 'ready';
  if (phase === 'thinking') return 'processing';
  return phase;
}

// Words that change or send mail, unless they already begin by refusing.
const CHANGES_MAIL = /\b(?:send|archive|file|delete|trash|bin|chuck|discard|erase|remove|get rid|clear|mark|move|star|sign out)\b/i;
const REFUSES = /^(?:please )?(?:no|nope|don['’]?t|do not|never|cancel|stop|wait)\b/i;
const couldDoHarm = (text: string) => CHANGES_MAIL.test(text) && !REFUSES.test(text);
// A yes to "archive it?" changes mail too.
const AGREES = /^(?:please )?(?:yes|yeah|yep|yup|ok|okay|sure|confirm|go ahead|go on|do it)\b/i;
// Turns in a row in which only VoiceOver was heard, before it counts as quiet.
const MAX_SCREEN_ONLY = 2;

// Under VoiceOver a single tap only reads the label.
const gesture = (voiceOver: boolean) => (voiceOver ? 'Double-tap' : 'Tap');

// 'pause' keeps the place, so trying again carries on where they were.
function errorTurn(reason: Extract<ListenResult, { kind: 'error' }>['reason'], voiceOver: boolean): Turn {
  const again = `${gesture(voiceOver)} to try again.`;
  switch (reason) {
    case 'permission':
      return { say: "I can't use the microphone. Open Settings, find Tyto, and turn on Microphone and Speech Recognition.", then: 'end' };
    case 'network':
      return { say: `I couldn't hear you because the internet dropped. ${again}`, then: 'pause' };
    case 'unavailable':
      return { say: "Speech recognition isn't available right now. Check Siri and Dictation in Settings.", then: 'pause' };
    case 'audio_route':
      return { say: `The audio changed again. ${again}`, then: 'pause' };
    default:
      return { say: `Something went wrong with the microphone. ${again}`, then: 'pause' };
  }
}

// One conversation = a loop of speak → listen → processing.
// Interruptions immediately cancel TTS (<300ms target) or superseded async
// processing (except an in-flight Gmail send RPC, which keeps pending-send tracking).
export class Conversation {
  readonly state = createStore<ConversationState>({
    phase: 'idle',
    status: 'ready',
    heard: '',
    said: '',
    micReady: false,
    task: NO_TASK,
    paused: false,
    voiceBargeInAvailable: false,
  });
  private epoch = 0;
  private turnSeq = 0;
  private listenSeq = 0;
  private running = false;
  private finishedByTap = false;
  private lastTapAt = -Infinity;
  private screenCommand: ScreenCommand | null = null;
  private cutOff = false;
  private bargeInTriggered = false;
  // Tapped after an answer was ready but before a word of it was spoken.
  private skipSpeech = false;
  // The one line Tyto says with no conversation running ("Home. Draft saved.").
  private announcing = false;
  private speakingTurn: Turn | null = null;
  private dictating = false;
  private activeTurnAbort: AbortController | null = null;
  private cancelThinking: (() => void) | null = null;
  private activeHome: Promise<HomeResult> | null = null;
  // Turns the loop made up itself, which the brain has never seen.
  private ownTurns = new WeakSet<Turn>();

  constructor(private deps: ConversationDeps) {
    this.state.set((s) => ({ ...s, task: this.readTask() }));
  }

  get active(): boolean {
    return this.running;
  }

  private isSending(): boolean {
    return this.readTask().draft?.stage === 'sending';
  }

  tap(): void {
    const now = Date.now();
    if (now - this.lastTapAt < (this.deps.doubleTapMs ?? 0)) return;
    this.lastTapAt = now;
    const { phase } = this.state.get();
    if (phase === 'thinking') {
      // Never abort or disrupt an in-flight Gmail send RPC. The tap is still
      // felt, so it isn't taken for a dead screen.
      if (this.isSending()) {
        this.deps.cues.tap();
        return;
      }
      this.deps.cues.tap();
      this.interruptProcessing();
      return;
    }
    this.deps.cues.tap();
    if (phase === 'idle') {
      // Started but not yet saying anything (VoiceOver is still talking): a tap
      // means "let me talk".
      if (this.running) this.skipSpeech = true;
      else this.start();
    }
    else if (phase === 'speaking') {
      const detectedAt = Date.now();
      this.cutOff = true;
      this.deps.listener.stopBargeIn?.();
      this.deps.speaker.stop(detectedAt);
    } else if (phase === 'listening' && !this.finishedByTap) {
      this.finishedByTap = true;
      this.deps.listener.finish('button');
    }
  }

  // Accessible Done control: finalize active listening/dictation immediately
  // without ever authorizing send.
  done(): boolean {
    const { phase } = this.state.get();
    if (phase !== 'listening' || this.finishedByTap) return false;
    this.deps.cues.tap();
    this.finishedByTap = true;
    this.deps.listener.finish('button');
    return true;
  }

  // Accessible Help control: always available on request (never unsolicited).
  help(): boolean {
    if (this.isSending()) return false;
    this.deps.cues.tap();
    if (this.running) this.halt(true);
    return this.perform('help');
  }

  start(): void {
    if (this.running) return;
    this.hushAnnouncement();
    this.running = true;
    this.skipSpeech = false;
    const epoch = ++this.epoch;
    const resumed = this.state.get().paused;
    this.state.set((s) => ({ ...s, paused: false, status: statusFor(s.phase, false) }));
    this.deps.keepAwake.on();
    this.loop(epoch, resumed).catch((e) => console.warn('[conversation]', errorTag(e)));
  }

  // Run an explicit non-sending command chosen on screen, through the same route
  // as a spoken one. Returns false if refused.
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

  // Stop talking and listening now, and keep the place. Unified behavior across
  // spoken "stop"/"wait"/"pause", Pause/Stop button, Magic Tap, and calls.
  // Returns false if nothing was running.
  pause(opts: { quiet?: boolean; detectedAt?: number } = {}): boolean {
    if (!this.running) {
      this.hushAnnouncement();
      return false;
    }
    this.halt(true, opts.detectedAt);
    if (!opts.quiet) this.deps.cues.ended().catch(() => {});
    return true;
  }

  // For the one gesture or button that toggles Pause and Resume.
  togglePause(): void {
    if (!this.pause()) this.start();
  }

  // The Home line belongs to no turn, so whatever happens next silences it.
  // Left playing, it would go straight into the microphone of the new turn.
  private hushAnnouncement(): void {
    if (!this.announcing) return;
    this.announcing = false;
    this.deps.speaker.stop();
  }

  // Stop immediately and silently, with nothing to come back to (signed out).
  end(): void {
    if (!this.running) {
      this.hushAnnouncement();
      this.state.set((s) => (s.paused ? { ...s, paused: false, status: 'ready' } : s));
      return;
    }
    this.halt(false);
  }

  // Persistent Home action: immediately interrupts speech, stops recognition,
  // cancels pending non-sending operations, preserves any unfinished draft
  // locally (including partially dictated words), invalidates send authorization,
  // returns to a neutral Home state, announces the result once, and stays silent
  // until the user initiates interaction.
  async goHome(): Promise<HomeResult> {
    if (this.activeHome) return this.activeHome;
    const work = this.runGoHome();
    this.activeHome = work;
    try {
      return await work;
    } finally {
      if (this.activeHome === work) this.activeHome = null;
    }
  }

  private async runGoHome(): Promise<HomeResult> {
    const detectedAt = Date.now();
    // Only words from an open dictation. Between turns the recognizer can still
    // hold the last ones, which the draft already has.
    const partial = this.dictating || this.bargeInTriggered ? this.deps.listener.partial?.() ?? '' : '';
    const prevStatus = this.state.get().status;
    this.deps.cues.home?.();
    this.lastTapAt = -Infinity;

    const homeEpoch = ++this.epoch;
    this.running = false;
    this.dictating = false;
    this.cutOff = false;
    this.bargeInTriggered = false;

    // Never abort an in-flight Gmail send RPC, but always cancel non-sending work.
    if (!this.isSending()) this.abortActiveTurn();
    const cancelThink = this.cancelThinking;
    this.cancelThinking = null;
    cancelThink?.();
    this.reportSpoken('cancelled');

    this.deps.listener.stopBargeIn?.();
    this.deps.speaker.stop(detectedAt);
    this.deps.listener.cancel();
    this.deps.brain.onSessionEnd?.();
    this.deps.keepAwake.off();
    // Before anything slow: a tap while the draft is being saved must count as
    // a new start, not go to a turn that has already ended.
    this.setPhase('idle', { paused: false, heard: '', listenMode: undefined });

    const result: HomeResult = this.deps.brain.goHome
      ? await this.deps.brain.goHome(partial)
      : { draftSaved: false, sendingInFlight: false, say: 'Home.' };

    // If the user started a new interaction while draft persistence was running,
    // do not clobber the new session or speak stale Home confirmation.
    if (this.epoch !== homeEpoch) return result;

    this.setPhase('idle', { paused: false, heard: '', said: result.say, listenMode: undefined });
    diagnostics.record({
      kind: 'state_transition',
      epoch: homeEpoch,
      from: prevStatus,
      to: 'ready',
    });

    if (result.say) {
      if (this.deps.cues.beforeSpeak) {
        await this.deps.cues.beforeSpeak().catch(() => {});
        if (this.epoch !== homeEpoch) return result;
      }
      this.announcing = true;
      try {
        await this.deps.speaker.speak(result.say);
      } catch (e) {
        console.warn('[conversation] home speak', errorTag(e));
      } finally {
        if (this.epoch === homeEpoch) this.announcing = false;
      }
    }

    if (this.epoch === homeEpoch) {
      this.deps.releaseAudio?.();
    }
    return result;
  }

  // Abort superseded non-sending processing and open listening cleanly for the
  // user's new request so delayed callbacks can never speak or mutate state.
  private interruptProcessing(): void {
    this.abortActiveTurn();
    this.deps.speaker.stop(Date.now());
    const cancel = this.cancelThinking;
    this.cancelThinking = null;
    if (cancel) cancel();
    else this.skipSpeech = true;
  }

  private abortActiveTurn(): void {
    this.turnSeq += 1;
    const ctrl = this.activeTurnAbort;
    this.activeTurnAbort = null;
    if (ctrl && !ctrl.signal.aborted) {
      ctrl.abort();
      diagnostics.record({ kind: 'stale_result_discarded', epoch: this.epoch, turnId: this.turnSeq });
    }
  }

  private halt(paused: boolean, detectedAt?: number): void {
    this.lastTapAt = -Infinity;
    const partial = this.dictating ? this.deps.listener.partial?.() : '';
    const prevStatus = this.state.get().status;
    this.epoch++;
    this.running = false;
    this.dictating = false;
    this.cutOff = false;
    this.bargeInTriggered = false;
    // Never abort an in-flight Gmail send RPC, but always cancel non-sending work.
    if (!this.isSending()) this.abortActiveTurn();
    const cancelThink = this.cancelThinking;
    this.cancelThinking = null;
    cancelThink?.();
    // Before the voice is cut, while its position is still known.
    this.reportSpoken('cancelled');
    if (partial) this.deps.brain.onPartial?.(partial);
    this.deps.listener.stopBargeIn?.();
    if (detectedAt !== undefined) this.deps.speaker.stop(detectedAt);
    else if (this.deps.speaker.cancel) this.deps.speaker.cancel();
    else this.deps.speaker.stop();
    this.deps.listener.cancel();
    this.deps.brain.onSessionEnd?.();
    this.deps.keepAwake.off();
    this.setPhase('idle', { paused, listenMode: undefined });
    diagnostics.record({
      kind: 'state_transition',
      epoch: this.epoch,
      from: prevStatus,
      to: paused ? 'paused' : 'ready',
    });
    this.deps.releaseAudio?.();
  }

  // Once per spoken turn, whoever gets there first.
  private reportSpoken(outcome: SpeakOutcome): void {
    const turn = this.speakingTurn;
    this.speakingTurn = null;
    if (!turn) return;
    turn.onSpoken?.(outcome, this.deps.speaker.wordsSpoken?.());
    this.deps.brain.onSpoken?.(outcome);
  }

  private own(turn: Turn): Turn {
    this.ownTurns.add(turn);
    return turn;
  }

  // Whatever goes wrong inside the brain, the person hears about it.
  private async ask(text: string, meta: InputMeta): Promise<Turn> {
    try {
      return await this.deps.brain.handle(text, meta);
    } catch (e) {
      console.warn('[conversation] brain', errorTag(e));
      return this.own({ say: `Sorry, something went wrong on my end. ${gesture(!!meta.voiceOverRunning)} to try again.`, then: 'pause' });
    }
  }

  // Wait for the brain, saying so once if it takes long, and allowing immediate
  // interruption when not sending.
  private async think<T>(work: Promise<T>, epoch: number): Promise<{ cancelled: true } | { cancelled: false; value: T }> {
    let spoke = false;
    let done = false;
    const say = (line: string) => {
      spoke = true;
      this.deps.brain.onOwnLine?.(line);
      this.deps.speaker.speak(line).catch(() => {});
    };
    const timer = setTimeout(() => {
      if (this.alive(epoch)) say(this.isSending() ? 'Still sending.' : 'Still working on it.');
    }, STILL_WORKING_MS);
    const later = setTimeout(async () => {
      const voiceOver = await this.isVoiceOverOn();
      if (done || !this.alive(epoch)) return;
      say(this.isSending()
        ? "Still sending. I'll tell you what Gmail says."
        : `Still working. ${gesture(voiceOver)} to stop waiting.`);
    }, STILL_WAITING_MS);
    const pulse = this.deps.cues.working
      ? setInterval(() => {
          if (!this.alive(epoch) || spoke) return;
          this.deps.cues.working?.();
        }, WORKING_CUE_MS)
      : null;

    let resolveCancel!: () => void;
    const cancelledPromise = new Promise<{ cancelled: true }>((resolve) => {
      resolveCancel = () => resolve({ cancelled: true });
    });
    this.cancelThinking = resolveCancel;

    try {
      const result = await Promise.race([
        work.then((value): { cancelled: false; value: T } => ({ cancelled: false, value })),
        cancelledPromise,
      ]);
      return result;
    } finally {
      done = true;
      clearTimeout(timer);
      clearTimeout(later);
      if (pulse) clearInterval(pulse);
      if (this.cancelThinking === resolveCancel) this.cancelThinking = null;
      if (spoke && this.alive(epoch)) this.deps.speaker.stop();
    }
  }

  private alive(epoch: number) {
    return this.running && epoch === this.epoch;
  }

  private setPhase(phase: Phase, patch: Partial<ConversationState> = {}) {
    const task = this.readTask();
    this.state.set((s) => {
      const paused = patch.paused ?? s.paused;
      const status = statusFor(phase, paused);
      if (s.status !== status) {
        diagnostics.record({ kind: 'state_transition', epoch: this.epoch, from: s.status, to: status });
      }
      return { ...s, micReady: false, ...patch, phase, status, paused, task };
    });
  }

  private async canUseBargeIn(turn: Turn): Promise<boolean> {
    if (turn.allowVoiceBargeIn === false) return false;
    if (!this.deps.listener.startBargeIn || !this.deps.listener.promoteBargeInToListen) return false;
    if (!this.deps.bargeInEnabled) return false;
    try {
      return Boolean(await this.deps.bargeInEnabled());
    } catch {
      return false;
    }
  }

  private listenContextFor(mode: ListenMode): ListenContext {
    if (mode === 'dictation') return 'dictation';
    const task = this.readTask();
    if (task.kind === 'draft' && task.draft) {
      if (task.draft.stage === 'recipient') return 'recipient';
      if (task.draft.stage === 'dictating') return 'dictation';
      return 'review';
    }
    if (task.kind === 'message') return 'reading';
    return 'general';
  }

  private async isVoiceOverOn(): Promise<boolean> {
    if (!this.deps.isVoiceOverRunning) return false;
    try {
      return Boolean(await this.deps.isVoiceOverRunning());
    } catch {
      return false;
    }
  }

  private async loop(epoch: number, resumed: boolean): Promise<void> {
    if (resumed && this.deps.restoreAudio) {
      await this.deps.restoreAudio().catch(() => {});
      if (!this.alive(epoch)) return;
    }

    const chosen = this.screenCommand;
    this.screenCommand = null;
    let turn: Turn;
    if (chosen) {
      this.setPhase('thinking', { heard: '' });
      this.deps.brain.onCommand?.();
      const at = Date.now();
      const turnId = ++this.turnSeq;
      const controller = new AbortController();
      this.activeTurnAbort = controller;
      const voiceOverRunning = await this.isVoiceOverOn();
      const thought = await this.think(
        this.ask(chosen, {
          startedAt: at,
          heardAt: at,
          turnId,
          epoch,
          signal: controller.signal,
          source: 'control',
          mode: 'command',
          endpointReason: 'button',
          voiceOverRunning,
        }),
        epoch,
      );
      if (this.activeTurnAbort === controller) this.activeTurnAbort = null;
      if (!this.alive(epoch)) return;
      if (thought.cancelled) {
        turn = { say: '', listen: 'command' };
      } else {
        turn = thought.value;
      }
    } else {
      // Thrown from here, nothing would ever mark the conversation as over.
      try {
        turn = this.deps.brain.opener(resumed);
      } catch (e) {
        console.warn('[conversation] opener', errorTag(e));
        const again = gesture(await this.isVoiceOverOn());
        if (!this.alive(epoch)) return;
        turn = this.own({ say: `Sorry, something went wrong on my end. ${again} to try again.`, then: 'pause' });
      }
    }

    // The listen this turn answers, so a delay can be traced to its stage.
    let answering: number | undefined;
    let silences = 0;
    let screenOnly = 0;
    let missedOnce = false;
    let askedAgain = false;
    let endedNaturally = false;
    let paused = false;
    let finished = true; // false when iOS cut in: no chime over a phone call
    let micRetried = false;
    let routeRetried = false;
    try {
      while (this.alive(epoch)) {
        let bargeInAllowed = false;
        if (turn.say && !turn.quiet) {
          if (this.deps.cues.beforeSpeak) {
            await this.deps.cues.beforeSpeak();
            if (!this.alive(epoch)) return;
          }
          this.cutOff = false;
          this.bargeInTriggered = false;
          this.speakingTurn = turn;
          bargeInAllowed = await this.canUseBargeIn(turn);
          if (!this.alive(epoch)) return;
        }
        const skipped = this.skipSpeech;
        this.skipSpeech = false;
        if (turn.say && !turn.quiet && skipped) {
          // Nothing was heard, so a readback here must not count as one.
          this.cutOff = true;
          this.reportSpoken('failed');
        } else if (turn.say && !turn.quiet) {
          if (this.ownTurns.has(turn)) this.deps.brain.onOwnLine?.(turn.say);
          this.setPhase('speaking', {
            said: turn.say,
            listenMode: undefined,
            voiceBargeInAvailable: bargeInAllowed,
          });

          let bargeInStarted = false;
          if (bargeInAllowed && this.deps.listener.startBargeIn) {
            bargeInStarted = this.deps.listener.startBargeIn({
              hints: this.deps.brain.hints(),
              onUserSpeech: ({ detectedAt }) => {
                if (!this.alive(epoch) || this.bargeInTriggered) return;
                this.cutOff = true;
                this.bargeInTriggered = true;
                this.deps.speaker.stop(detectedAt);
              },
            });
          }

          let outcome: SpeakOutcome = 'failed';
          if (answering !== undefined) diagnostics.stage('speech_requested', answering, this.turnSeq);
          answering = undefined;
          try {
            outcome = await this.deps.speaker.speak(
              turn.say,
              bargeInStarted ? { useBargeInSession: true } : undefined,
            );
          } catch (e) {
            console.warn('[conversation] speak', errorTag(e));
            outcome = 'failed';
          }
          if (!this.alive(epoch)) {
            this.deps.listener.stopBargeIn?.();
            return;
          }
          if (!this.bargeInTriggered) {
            this.deps.listener.stopBargeIn?.();
          }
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
          try { await turn.after(); } catch (e) { console.warn('[conversation] after', errorTag(e)); }
          if (!this.alive(epoch)) return;
        }
        // Talking over a goodbye, or tapping over "I'll pause here", means they
        // are still here. Not when something has just been done for good.
        const stillHere = !!turn.say && !turn.quiet && !turn.after
          && (this.bargeInTriggered || (turn.then === 'pause' && this.cutOff));
        if (!stillHere && (turn.then === 'end' || turn.then === 'pause')) {
          endedNaturally = true;
          paused = turn.then === 'pause';
          break;
        }
        if (turn.followUp === 'none' && !this.cutOff) {
          endedNaturally = true;
          paused = true;
          break;
        }
        if (turn.then === 'advance' && !this.cutOff && this.deps.brain.advance) {
          await new Promise((r) => setTimeout(r, BETWEEN_EMAILS_MS));
          if (!this.alive(epoch)) return;
          // Checked before the next email is opened: "reply" after a tap must
          // mean the one that was just read.
          if (!this.cutOff) {
            const thought = await this.think(
              this.deps.brain.advance(() => this.alive(epoch) && !this.cutOff),
              epoch,
            );
            if (!this.alive(epoch)) return;
            if (!thought.cancelled && thought.value) {
              turn = thought.value;
              continue;
            }
          }
        }

        const nextMode: ListenMode = turn.listen ?? 'command';
        const fromBargeIn = this.bargeInTriggered;
        const fromTapCutOff = this.cutOff && !fromBargeIn;
        this.bargeInTriggered = false;

        if (!fromBargeIn) {
          if (this.deps.cues.beforeListen) {
            await this.deps.cues.beforeListen();
            if (!this.alive(epoch)) return;
          }
        }

        this.finishedByTap = false;
        this.setPhase('listening', { heard: '', listenMode: nextMode });
        // Old order: chime, then start the mic. Starting the mic (audio mode
        // switch, engine, recognizer) takes a few hundred ms to over a second
        // on Bluetooth, and words said in that gap were lost. New order: start
        // the mic, and give the cue when the recognizer says it is live.
        const cueOnReady = !fromBargeIn && !!this.deps.cues.ready;
        if (fromBargeIn) {
          // Mic is already live and carrying the user's first words: skip chime!
        } else if (cueOnReady) {
          // Given in onReady below.
        } else if (fromTapCutOff && this.deps.cues.interruptListen) {
          // User tapped to cut Tyto off: haptic-only with zero chime delay.
          this.deps.cues.interruptListen();
        } else {
          await this.deps.cues.listening();
          if (!this.alive(epoch)) return;
        }

        const listenId = ++this.listenSeq;
        const listenStartedAt = Date.now();
        this.dictating = nextMode === 'dictation';

        let cued = !cueOnReady;
        // After a tap too: the tone costs no time now that the mic is already
        // open, and the haptic alone is muted by iOS while it is.
        const cueNow = () => {
          if (cued || !this.alive(epoch) || listenId !== this.listenSeq) return;
          cued = true;
          this.deps.cues.ready?.();
        };
        // No cue without a live mic, however long iOS takes: "speak now" into a
        // dead one loses their first words. The listener reports a mic that
        // never opens as an error, which is retried once and then spoken.
        const onReady = () => {
          cueNow();
          if (this.alive(epoch) && listenId === this.listenSeq && this.state.get().phase === 'listening') {
            this.state.set((s) => ({ ...s, micReady: true }));
          }
        };

        // The mic dropped out after the tone (Bluetooth, a route change) with
        // nothing heard. It is back, and only the tone can tell them so.
        const onReopened = () => {
          cued = !this.deps.cues.ready;
          cueNow();
        };

        const listenContext = this.listenContextFor(nextMode);
        const voiceOverNow = await this.isVoiceOverOn();
        if (!this.alive(epoch)) return;
        const listenOpts: ListenOptions = { context: listenContext, voiceOverRunning: voiceOverNow, onReopened };

        const promoted = fromBargeIn && this.deps.listener.promoteBargeInToListen
          ? this.deps.listener.promoteBargeInToListen(nextMode, this.deps.brain.hints(), onReady, listenOpts)
          : null;
        // The microphone that heard them over Tyto has gone: open another, and
        // give the tone so they know to say it again.
        if (fromBargeIn && !promoted) cued = !this.deps.cues.ready;
        // A tap while the mic was still being set up had nothing to finish yet.
        // It means the same as a tap with nothing said.
        const result: ListenResult = this.finishedByTap && !promoted
          ? { kind: 'silence' }
          : await (promoted ?? this.deps.listener.listen(nextMode, this.deps.brain.hints(), onReady, listenOpts));
        if (!this.alive(epoch) || listenId !== this.listenSeq) return;
        this.dictating = false;
        this.cutOff = false;

        if (result.kind === 'heard') {
          silences = 0;
          screenOnly = 0;
          missedOnce = false;
          micRetried = false;
          routeRetried = false;
          // "Don't archive that" with its start missing is "archive that".
          // The same when the end is missing. Asked once: in a noisy place the
          // second time is taken as said.
          // Words left after VoiceOver's are taken off get the same care.
          const partly = result.lostStart || result.cutShort || result.screenTrimmed;
          const risky = couldDoHarm(result.text) || (result.screenTrimmed && AGREES.test(result.text));
          if (partly && !askedAgain && nextMode !== 'dictation' && risky) {
            askedAgain = true;
            turn = this.own({ say: 'I missed part of that. Say it again?', listen: nextMode });
            continue;
          }
          askedAgain = false;
          this.setPhase('thinking', { heard: result.text, listenMode: undefined });
          this.deps.brain.onCommand?.();
          this.deps.cues.thinking();
          if (result.diagnosticId !== undefined && speechDiagnostics.isEnabled()) {
            const matched = matchCommand(result.text);
            speechDiagnostics.annotateIntent(result.diagnosticId, matched ? matched.kind : `${listenContext}:freeform`);
          }
          const turnId = ++this.turnSeq;
          const controller = new AbortController();
          this.activeTurnAbort = controller;
          const voiceOverRunning = voiceOverNow;
          const meta: InputMeta = {
            listenId: result.sessionId ?? listenId,
            startedAt: result.startedAt ?? listenStartedAt,
            heardAt: result.heardAt ?? Date.now(),
            turnId,
            epoch,
            signal: controller.signal,
            source: 'voice',
            mode: nextMode,
            endpointReason: result.endpointReason ?? 'silence',
            voiceOverRunning,
            ...(result.stale ? { stale: true } : {}),
            ...(result.echoFiltered ? { echoFiltered: true } : {}),
            ...(result.doubt ? { doubt: result.doubt } : {}),
            ...(result.interruptedSpeech || fromBargeIn || fromTapCutOff
              ? { interruptedSpeech: true, bargeInMs: result.bargeInMs }
              : {}),
          };
          answering = meta.listenId;
          diagnostics.stage('brain_start', answering, turnId);
          const thought = await this.think(this.ask(result.text, meta), epoch);
          diagnostics.stage('brain_end', answering, turnId);
          if (this.activeTurnAbort === controller) this.activeTurnAbort = null;
          if (!this.alive(epoch)) return;
          if (thought.cancelled) {
            // User interrupted processing to speak a new request: open listening cleanly.
            this.cutOff = true;
            turn = { say: '', listen: nextMode };
            continue;
          }
          turn = thought.value;
          continue;
        }
        if (result.kind === 'silence') {
          // Only the screen being read out: they haven't had their say yet.
          if (result.screenOnly && !this.finishedByTap && screenOnly < MAX_SCREEN_ONLY) {
            screenOnly += 1;
            turn = { say: '', listen: nextMode };
            continue;
          }
          // They spoke and tapped to say they'd finished, and nothing was
          // recognised. Once only: in a noisy room a second tap still pauses.
          if (this.finishedByTap && result.sound && !missedOnce) {
            missedOnce = true;
            turn = this.own({ say: 'I missed that. Say it again?', listen: nextMode });
            continue;
          }
          // Tapping without saying anything means "not now".
          if (this.finishedByTap) {
            endedNaturally = true;
            paused = true;
            break;
          }
          // During dictation, preserve any partial words right away, or pause
          // after the user has already been given extra thinking time.
          if (nextMode === 'dictation') {
            const partial = this.deps.listener.partial?.() ?? '';
            if (partial || silences >= 1) {
              if (partial) this.deps.brain.onPartial?.(partial);
              endedNaturally = true;
              paused = true;
              break;
            }
          }
          silences += 1;
          turn = this.deps.brain.onSilence(silences);
          if (nextMode === 'dictation' && !turn.listen && turn.then !== 'pause' && turn.then !== 'end') {
            turn = { ...turn, listen: 'dictation' };
          }
          continue;
        }
        if (result.kind === 'cancelled') {
          endedNaturally = true;
          paused = true;
          finished = !result.interrupted;
          if (nextMode === 'dictation' && result.text) this.deps.brain.onPartial?.(result.text);
          break;
        }
        // The mic sometimes fails to open right after playback; one quiet
        // second try usually works. The chime still says when it's open.
        if (result.reason === 'other' && !micRetried) {
          micRetried = true;
          turn = { say: '', listen: turn.listen };
          continue;
        }
        // AirPods in or out. Listening again is safe: nothing was heard, and a
        // draft read through the old route has to be heard again before "send".
        if (result.reason === 'audio_route' && !routeRetried) {
          routeRetried = true;
          if (this.readTask().draft?.stage === 'ready') this.deps.brain.onSessionEnd?.();
          turn = this.own({ say: 'The audio changed, so I may have missed you. Go ahead.', listen: nextMode });
          continue;
        }
        turn = this.own(errorTurn(result.reason, voiceOverNow));
      }
    } catch (e) {
      // Silence would leave them not knowing Tyto has stopped.
      endedNaturally = true;
      paused = true;
      throw e;
    } finally {
      if (this.epoch === epoch) {
        this.running = false;
        this.activeTurnAbort = null;
        this.cancelThinking = null;
        this.deps.listener.stopBargeIn?.();
        this.deps.brain.onSessionEnd?.();
        this.deps.keepAwake.off();
        this.dictating = false;
        this.setPhase('idle', { paused, listenMode: undefined });
        if (endedNaturally && finished) this.deps.cues.ended().catch(() => {});
        else this.deps.releaseAudio?.();
      }
    }
  }
}
