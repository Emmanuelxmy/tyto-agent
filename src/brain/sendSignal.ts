import { createStore } from '../lib/store';
import type { SendEvent, SendStatus } from './view';

// The one place a send turns into touch. The assistant reports facts; this
// decides which cue they earn, exactly once each:
//   pending   one light contact (unless "thinking" just gave one), and at
//             most one firmer pulse if Gmail is slow
//   accepted  one success haptic
//   rejected  one attention haptic
//   unknown   one attention haptic, never success
// The spoken receipt comes from the conversation, from the same event.

export interface SendCues {
  begin(): void;
  pulse(): void;
  success(): void;
  attention(status?: 'rejected' | 'unknown'): void;
  cancel?(): void;
}

export interface SendEntry {
  id: number;      // unique per attempt in this app run
  scope: number;   // which account/assistant raised it
  status: SendStatus;
  attempt: string;
  recipient: string;
  draftKept: boolean;
  pendingSince: number;
  resolvedAt?: number;
  // The user has moved on (said something new); the receipt can go.
  acknowledged: boolean;
}

interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const PULSE_AFTER_MS = 3000; // when the screen says "Still sending"

export class SendSignal {
  readonly store = createStore<SendEntry | null>(null);
  private scope = 0;
  private seq = 0;
  private pulse: unknown = null;
  // Ids whose animation has already run, so a remount shows the still receipt.
  private played = new Set<number>();

  constructor(
    private cues: SendCues,
    private now: () => number = () => Date.now(),
    private timers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as any) },
  ) {}

  // A new account or assistant. Everything the old one raised is dropped,
  // including a late answer to a request it made.
  newScope(): (event: SendEvent) => void {
    const scope = ++this.scope;
    this.cancelPulse();
    this.store.set(null);
    return (event) => this.receive(scope, event);
  }

  receive(scope: number, event: SendEvent): void {
    if (scope !== this.scope) return;
    const current = this.store.get();
    if (event.status === 'pending') {
      // Only one request is ever in flight; a second "pending" is a bug
      // upstream, and must not buzz twice.
      if (current?.status === 'pending') return;
      this.cancelPulse();
      const entry: SendEntry = {
        id: ++this.seq,
        scope,
        status: 'pending',
        attempt: event.attempt,
        recipient: event.recipient,
        draftKept: true,
        pendingSince: this.now(),
        acknowledged: false,
      };
      this.store.set(entry);
      this.cues.begin();
      this.pulse = this.timers.set(() => {
        this.pulse = null;
        const still = this.store.get();
        if (still?.id === entry.id && still.status === 'pending') this.cues.pulse();
      }, PULSE_AFTER_MS);
      return;
    }
    // A result only counts for the attempt that is actually waiting.
    if (!current || current.status !== 'pending' || current.attempt !== event.attempt) return;
    this.cancelPulse();
    this.store.set({
      ...current,
      status: event.status,
      recipient: event.recipient || current.recipient,
      draftKept: event.draftKept,
      resolvedAt: this.now(),
    });
    if (event.status === 'accepted') this.cues.success();
    else this.cues.attention(event.status);
  }

  // The user said or chose something new. A settled receipt can go; a send
  // still waiting on Gmail stays.
  acknowledge(): void {
    const current = this.store.get();
    if (!current || current.status === 'pending' || current.acknowledged) return;
    this.store.set({ ...current, acknowledged: true });
  }

  // Backgrounded or the screen went away: stop any cue still to come. The
  // record itself stays, so returning shows the true state.
  quiet(): void {
    this.cancelPulse();
    // Do not animate a late acceptance when the screen returns.
    const current = this.store.get();
    if (current) this.markPlayed(current.id);
  }

  hasPlayed(id: number): boolean {
    return this.played.has(id);
  }

  markPlayed(id: number): void {
    this.played.add(id);
  }

  private cancelPulse() {
    if (this.pulse != null) this.timers.clear(this.pulse);
    this.pulse = null;
    this.cues.cancel?.();
  }
}
