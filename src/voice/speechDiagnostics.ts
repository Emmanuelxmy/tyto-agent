// Optional, opt-in local speech diagnostic mode for comparing:
//   what the user actually said (optional test label)
//   vs raw top transcription & N-best alternatives (with confidence)
//   vs final selected transcription
//   vs interpreted intent
//
// PRIVACY INVARIANTS:
// - Disabled by default: records ZERO transcripts unless explicitly enabled.
// - Strictly in-memory ring buffer (never persisted to disk, SecureStore, or sent over network).
// - Never stores microphone audio recordings or mailbox contents.

import type { EndpointProfile } from './endpointing';
import type { HypothesisSelectionReason, SpeechAlternative } from './hypotheses';
import type { EndpointReason, ListenMode } from './listener';
import type { ListenContext } from './vocabulary';

export interface SpeechDiagnosticRecord {
  id: number;
  at: number;
  mode: ListenMode;
  context: ListenContext;
  locale: string;
  rawTop: string;
  alternatives: { transcript: string; confidence: number }[];
  finalText: string;
  selectedIndex: number;
  selectionReason: HypothesisSelectionReason;
  confidence: number;
  endpointReason: EndpointReason;
  endpointProfile?: EndpointProfile;
  durationMs: number;
  restartCount: number;
  echoFiltered: boolean;
  interpretedIntent?: string;
  // Optional ground-truth text supplied locally by Emmanuel during manual testing.
  expectedText?: string;
}

const MAX_RECORDS = 50;

class SpeechDiagnosticSession {
  private enabled = false;
  private nextId = 0;
  private records: SpeechDiagnosticRecord[] = [];

  enable(): void {
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
    this.records = [];
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  recordTurn(input: Omit<SpeechDiagnosticRecord, 'id' | 'at' | 'alternatives'> & { alternatives: SpeechAlternative[] }): SpeechDiagnosticRecord | null {
    if (!this.enabled) return null;
    const entry: SpeechDiagnosticRecord = {
      id: ++this.nextId,
      at: Date.now(),
      ...input,
      alternatives: input.alternatives.map((a) => ({ transcript: a.transcript, confidence: a.confidence })),
    };
    this.records.push(entry);
    if (this.records.length > MAX_RECORDS) {
      this.records.splice(0, this.records.length - MAX_RECORDS);
    }
    return entry;
  }

  annotateIntent(id: number, interpretedIntent: string): void {
    if (!this.enabled) return;
    const rec = this.records.find((r) => r.id === id);
    if (rec) rec.interpretedIntent = interpretedIntent;
  }

  setExpected(id: number, expectedText: string): void {
    if (!this.enabled) return;
    const rec = this.records.find((r) => r.id === id);
    if (rec) rec.expectedText = expectedText;
  }

  recent(limit = 20): SpeechDiagnosticRecord[] {
    return this.records.slice(-limit);
  }

  formatReport(): string {
    if (!this.records.length) return 'No local speech diagnostic entries recorded.';
    return this.records
      .map((r) => {
        const alts = r.alternatives.map((a, i) => `#${i + 1} "${a.transcript}" (${a.confidence.toFixed(2)})`).join(' | ');
        return [
          `[#${r.id} ${r.mode}/${r.context} ${r.locale} ${r.durationMs}ms ${r.endpointReason}]`,
          r.expectedText ? `  Actual:      "${r.expectedText}"` : null,
          `  Raw top:     "${r.rawTop}" (${r.confidence.toFixed(2)})`,
          r.alternatives.length > 1 ? `  N-best:      ${alts}` : null,
          `  Final used:  "${r.finalText}" [${r.selectionReason}]`,
          r.interpretedIntent ? `  Intent:      ${r.interpretedIntent}` : null,
        ].filter(Boolean).join('\n');
      })
      .join('\n\n');
  }

  clear(): void {
    this.records = [];
  }
}

export const speechDiagnostics = new SpeechDiagnosticSession();
