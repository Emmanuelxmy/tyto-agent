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
  // One per listening turn: where its time went.
  | 'listen_timing'
  // A later step of the same turn (see stage()).
  | 'turn_stage'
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
  // listen_timing: milliseconds from the turn's start, levels on the meter's
  // -2..10 scale, and why it ended.
  sessionId?: number;
  trigger?: string;
  profile?: string;
  settledBy?: string;
  readyMs?: number;
  lastWordMs?: number;
  lastSoundMs?: number;
  decisionMs?: number;
  wordToDecisionMs?: number;
  stopToResultMs?: number;
  noiseFloor?: number;
  peakLevel?: number;
  unchangedResults?: number;
  gaps?: number;       // times the microphone stopped delivering sound
  lostStart?: boolean; // the words began mid-sentence
}

export type TurnStage = 'brain_start' | 'brain_end' | 'network_start' | 'network_end' | 'speech_requested' | 'speech_started';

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

  // `sessionId` is the listen result's, so a stage lines up with its turn.
  stage(stage: TurnStage, sessionId?: number, turnId?: number): void {
    this.record({ kind: 'turn_stage', code: stage, sessionId, turnId });
  }

  // The listen timings and later stages, one short line each, for reading off
  // a phone.
  timingReport(limit = 60): string {
    return this.events
      .filter((e) => e.kind === 'listen_timing' || e.kind === 'turn_stage')
      .slice(-limit)
      .map(({ kind, caseId, ...fields }) => [kind, ...Object.entries(fields)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${v}`)].join(' '))
      .join('\n');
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
