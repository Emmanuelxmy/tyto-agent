// Reusable speech recognition evaluation harness.
// STRICT SEPARATION OF EVIDENCE:
// 1. `runSimulatedSpeechEval`: injects synthetic recognizer events/text into
//    Listener to verify endpointing, pause survival, restart continuity, echo
//    filtering, and N-best selection. Does NOT establish microphone accuracy.
// 2. `runActualAudioFileEval`: feeds real recorded audio files (WAV/AIFF) into
//    Apple's native recognizer via expo-speech-recognition's `audioSource: { uri }`
//    to measure real acoustic Word Error Rate (WER) on iPhone/iOS.

import { EchoTracker } from '../echoFilter';
import { adaptivePauseThreshold } from '../endpointing';
import { Listener } from '../listener';
import type { SpeechEvalCase } from './utterances';

export interface SimulatedEvalResult {
  id: string;
  category: string;
  passed: boolean;
  expectedText: string;
  actualText: string;
  prematureCutoff: boolean;
  snappyCheckPassed: boolean;
  endpointReason?: string;
  error?: string;
}

export interface SimulatedEvalSummary {
  harnessType: 'simulated_text_and_events';
  establishesMicrophoneAccuracy: false;
  total: number;
  passed: number;
  failed: number;
  prematureCutoffs: number;
  results: SimulatedEvalResult[];
}

export async function runSimulatedSpeechEval(
  cases: SpeechEvalCase[],
  advanceMs: (ms: number) => Promise<void>,
): Promise<SimulatedEvalSummary> {
  const results: SimulatedEvalResult[] = [];

  for (const c of cases) {
    const handlers: Record<string, ((e?: any) => void)[]> = {};
    let stopped = false;
    const native = {
      addListener: (event: string, fn: (e?: any) => void) => {
        (handlers[event] ??= []).push(fn);
      },
      start: () => { stopped = false; },
      stop: () => { stopped = true; },
      abort: () => { stopped = true; },
      isRecognitionAvailable: () => true,
    };
    const emit = (event: string, payload?: any) => {
      for (const fn of handlers[event] ?? []) fn(payload);
    };

    const echo = new EchoTracker();
    if (c.activeTts) echo.markSpeechStart(c.activeTts);
    const l = new Listener(native, echo);

    let prematureCutoff = false;
    const p = l.listen(c.mode, [], undefined, { context: c.context });
    emit('start');

    for (let i = 0; i < c.steps.length; i++) {
      const step = c.steps[i];
      if (step.simulateTaskRestart) {
        emit('end');
        // Native restarted by Listener; emit start for new task.
        emit('start');
      }
      if (step.delayMs && step.delayMs > 0) {
        await advanceMs(step.delayMs);
        if (stopped) prematureCutoff = true;
      }
      if (typeof step.volumeDb === 'number') {
        emit('volumechange', { value: step.volumeDb });
      }
      emit('result', {
        isFinal: step.isFinal ?? true,
        results: step.alternatives,
      });
    }

    // Advance past silence threshold so endpointing finishes naturally unless
    // already stopped by explicitDone.
    if (!stopped) {
      await advanceMs(7000);
    }
    emit('end');

    const res = await p;
    const actualText = res.kind === 'heard' ? res.text : '';
    const endpointReason = res.kind === 'heard' ? res.endpointReason : undefined;

    let snappyCheckPassed = true;
    if (c.maxExpectedPauseMs !== undefined) {
      const { pauseMs } = adaptivePauseThreshold(c.mode, c.expectedText);
      snappyCheckPassed = pauseMs <= c.maxExpectedPauseMs;
    }

    const doneMatch = c.expectExplicitDone ? endpointReason === 'explicitDone' : true;
    const textMatch = normalizeCompare(actualText) === normalizeCompare(c.expectedText);
    const passed = textMatch && !prematureCutoff && snappyCheckPassed && doneMatch;

    results.push({
      id: c.id,
      category: c.category,
      passed,
      expectedText: c.expectedText,
      actualText,
      prematureCutoff,
      snappyCheckPassed,
      endpointReason,
      ...(!passed
        ? {
            error: !textMatch
              ? `expected "${c.expectedText}", got "${actualText}"`
              : prematureCutoff
                ? `premature cutoff before ${c.minPauseSurvivedMs}ms pause`
                : !snappyCheckPassed
                  ? `pause threshold exceeded ${c.maxExpectedPauseMs}ms`
                  : `expected explicitDone, got ${endpointReason}`,
          }
        : {}),
    });
  }

  const passed = results.filter((r) => r.passed).length;
  return {
    harnessType: 'simulated_text_and_events',
    establishesMicrophoneAccuracy: false,
    total: results.length,
    passed,
    failed: results.length - passed,
    prematureCutoffs: results.filter((r) => r.prematureCutoff).length,
    results,
  };
}

function normalizeCompare(s: string): string {
  return s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
}

// ─── Actual Audio Recognition Evaluation (iOS audioSource WAV runner) ────────

export interface AudioFixtureCase {
  id: string;
  uri: string;
  expected: string;
  lang?: string;
}

export interface AudioEvalEntry {
  id: string;
  expected: string;
  recognized: string;
  wer: number;
  latencyMs: number;
}

export interface ActualAudioEvalSummary {
  harnessType: 'actual_audio_recognition';
  total: number;
  averageWer: number;
  exactMatches: number;
  entries: AudioEvalEntry[];
}

// Standard Levenshtein Word Error Rate (WER = (S + D + I) / N).
export function computeWordErrorRate(expected: string, actual: string): number {
  const ref = tokenizeWer(expected);
  const hyp = tokenizeWer(actual);
  if (!ref.length) return hyp.length ? 1 : 0;

  const dp: number[][] = Array.from({ length: ref.length + 1 }, () => Array(hyp.length + 1).fill(0));
  for (let i = 0; i <= ref.length; i++) dp[i][0] = i;
  for (let j = 0; j <= hyp.length; j++) dp[0][j] = j;

  for (let i = 1; i <= ref.length; i++) {
    for (let j = 1; j <= hyp.length; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[ref.length][hyp.length] / ref.length;
}

function tokenizeWer(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

// Runs actual WAV/AIFF files through Apple's native recognizer on iOS using
// expo-speech-recognition's `audioSource: { uri }` feature.
export async function runActualAudioFileEval(
  fixtures: AudioFixtureCase[],
  nativeMod: any,
): Promise<ActualAudioEvalSummary> {
  if (!nativeMod?.start || !nativeMod?.addListener) {
    throw new Error('Actual audio recognition eval requires native ExpoSpeechRecognitionModule on iOS.');
  }
  const entries: AudioEvalEntry[] = [];
  for (const fx of fixtures) {
    const startedAt = Date.now();
    const recognized = await new Promise<string>((resolve) => {
      let best = '';
      const subs: { remove?: () => void }[] = [];
      const done = () => {
        subs.forEach((s) => s?.remove?.());
        resolve(best.trim());
      };
      subs.push(
        nativeMod.addListener('result', (e: any) => {
          const t = String(e?.results?.[0]?.transcript ?? '').trim();
          if (t) best = t;
        }),
        nativeMod.addListener('end', done),
        nativeMod.addListener('error', done),
      );
      nativeMod.start({
        lang: fx.lang ?? 'en-US',
        interimResults: true,
        continuous: true,
        maxAlternatives: 5,
        audioSource: { uri: fx.uri },
      });
    });
    const wer = computeWordErrorRate(fx.expected, recognized);
    entries.push({
      id: fx.id,
      expected: fx.expected,
      recognized,
      wer,
      latencyMs: Date.now() - startedAt,
    });
  }
  const avg = entries.length ? entries.reduce((sum, e) => sum + e.wer, 0) / entries.length : 0;
  return {
    harnessType: 'actual_audio_recognition',
    total: entries.length,
    averageWer: Number(avg.toFixed(4)),
    exactMatches: entries.filter((e) => e.wer === 0).length,
    entries,
  };
}
