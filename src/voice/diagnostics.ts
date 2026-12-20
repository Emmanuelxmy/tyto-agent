// Privacy-safe diagnostics for timing, state transitions, and error categories.
// STRICT INVARIANT: Never record mailbox text, sender names, email subjects,
// user speech transcripts, or audio data. Only timestamps, state transitions,
// numeric latencies, error categories, and synthetic test case IDs.

export type ErrorCategory =
  | 'recognition'
  | 'speech_timing'
  | 'intent'
  | 'context'
  | 'execution'
  | 'audio_session';

export type DiagnosticEventKind =
  | 'state_transition'
  | 'interruption_stop'
  | 'barge_in_detected'
  | 'barge_in_echo_rejected'
  | 'listen_start'
  | 'listen_end'
  | 'listen_restart'
  | 'stale_result_discarded'
  | 'audio_interrupted'
  | 'audio_restored'
  | 'voiceover_wait'
  | 'error';

export interface DiagnosticEvent {
  at: number;
  kind: DiagnosticEventKind;
  caseId?: string;
  epoch?: number;
  turnId?: number;
  from?: string;
  to?: string;
  latencyMs?: number;
  durationMs?: number;
  category?: ErrorCategory;
  code?: string;
  mode?: string;
  reason?: string;
  restartCount?: number;
}

const MAX_EVENTS = 250;

class DiagnosticsLog {
  private events: DiagnosticEvent[] = [];
  private caseId: string | undefined;

  setCaseId(id?: string): void {
    this.caseId = id;
  }

  record(event: Omit<DiagnosticEvent, 'at' | 'caseId'> & { at?: number }): DiagnosticEvent {
    const entry: DiagnosticEvent = {
      at: event.at ?? Date.now(),
      ...(this.caseId ? { caseId: this.caseId } : {}),
      ...event,
    };
    this.events.push(entry);
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    return entry;
  }

  recent(limit = 50): DiagnosticEvent[] {
    return this.events.slice(-limit);
  }

  stopLatencies(): number[] {
    return this.events
      .filter((e) => e.kind === 'interruption_stop' && typeof e.latencyMs === 'number')
      .map((e) => e.latencyMs!);
  }

  clear(): void {
    this.events = [];
  }
}

export const diagnostics = new DiagnosticsLog();
