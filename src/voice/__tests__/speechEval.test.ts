// Speech recognition pipeline evaluation (110 utterances) + locale, vocabulary,
// N-best hypothesis selection, WER computation, and opt-in diagnostic mode tests.
//
// NOTE: `runSimulatedSpeechEval` injects synthetic recognizer events/text and
// verifies endpointing, pause tolerance, N-best disambiguation, and safety.
// It explicitly marks `establishesMicrophoneAccuracy: false`. Real acoustic WER
// must be measured with actual audio fixtures on iOS (`runActualAudioFileEval`).
jest.mock('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('expo-secure-store', () => ({}));

import { computeWordErrorRate, runSimulatedSpeechEval } from '../eval/harness';
import { SPEECH_EVAL_CORPUS } from '../eval/utterances';
import { adaptivePauseThreshold } from '../endpointing';
import { selectBestHypothesis } from '../hypotheses';
import {
  _resetRecognitionLocalesForTest,
  recognitionLocale,
  refreshSupportedRecognitionLocales,
  sanitizeLocaleTag,
  setRecognitionLocale,
} from '../settings';
import { speechDiagnostics } from '../speechDiagnostics';
import { buildContextualStrings, taskHintFor } from '../vocabulary';

describe('Speech evaluation harness — 110 representative utterances (simulated events)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    speechDiagnostics.disable();
  });
  afterEach(() => {
    jest.useRealTimers();
    speechDiagnostics.disable();
  });

  it('includes at least 100 representative utterances across all required categories', () => {
    expect(SPEECH_EVAL_CORPUS.length).toBeGreaterThanOrEqual(100);
    const categories = new Set(SPEECH_EVAL_CORPUS.map((c) => c.category));
    expect(categories).toEqual(
      new Set([
        'required_core',
        'short_command',
        'nbest_disambiguation',
        'literal_dictation',
        'hesitation_pause',
        'slow_speech',
        'fast_speech',
        'correction',
        'multi_sentence_dictation',
        'background_noise',
        'send_safety',
      ]),
    );
  });

  it('passes all 110 simulated speech cases with zero premature cutoffs and explicit non-mic labeling', async () => {
    const summary = await runSimulatedSpeechEval(SPEECH_EVAL_CORPUS, (ms) => jest.advanceTimersByTimeAsync(ms));

    expect(summary.harnessType).toBe('simulated_text_and_events');
    expect(summary.establishesMicrophoneAccuracy).toBe(false);
    expect(summary.total).toBeGreaterThanOrEqual(100);
    const failures = summary.results.filter((r) => !r.passed);
    expect(failures).toEqual([]);
    expect(summary.prematureCutoffs).toBe(0);
    expect(summary.passed).toBe(summary.total);
  });
});

describe('Adaptive endpointing — snappy commands vs >= 5s hesitation tolerance', () => {
  it('uses short pause (~1.2s) for clearly complete commands and >= 5s for dictation & hesitations', () => {
    expect(adaptivePauseThreshold('command', 'Read the last one.').pauseMs).toBeLessThanOrEqual(1300);
    expect(adaptivePauseThreshold('decision', 'Yes').pauseMs).toBeLessThanOrEqual(1300);
    expect(adaptivePauseThreshold('decision', 'Check my email').pauseMs).toBeLessThanOrEqual(1300);

    expect(adaptivePauseThreshold('decision', 'Reply saying').pauseMs).toBeGreaterThanOrEqual(5000);
    expect(adaptivePauseThreshold('decision', "I'm going to um").pauseMs).toBeGreaterThanOrEqual(5000);
    expect(adaptivePauseThreshold('dictation', 'Four works for Friday').pauseMs).toBeGreaterThanOrEqual(5000);
    expect(adaptivePauseThreshold('dictation', 'I was thinking that, um').pauseMs).toBeGreaterThanOrEqual(6000);
  });
});

describe('N-best hypothesis selection, contextual vocabulary, and locale sanitization', () => {
  afterEach(() => {
    setRecognitionLocale(undefined);
    _resetRecognitionLocalesForTest();
  });

  it('resolves "chew" -> "change" via Apple alternatives in review context while preserving literal "chew" in dictation', () => {
    const reviewPick = selectBestHypothesis(
      [
        { transcript: 'chew that to Friday', confidence: 0.44 },
        { transcript: 'change that to Friday', confidence: 0.41 },
      ],
      'decision',
      'review',
    );
    expect(reviewPick.text).toBe('change that to Friday');
    expect(reviewPick.reason).toBe('nbest_context_match');

    const dictationPick = selectBestHypothesis(
      [
        { transcript: 'chew slowly', confidence: 0.44 },
        { transcript: 'change slowly', confidence: 0.41 },
      ],
      'dictation',
      'dictation',
    );
    expect(dictationPick.text).toBe('chew slowly');
    expect(dictationPick.reason).toBe('top_dictation');
  });

  it('NEVER promotes a lower-ranked alternative into send, delete, or sign out', () => {
    for (const dangerous of ['send', 'send it', 'delete', 'delete my data', 'sign out']) {
      const pick = selectBestHypothesis(
        [
          { transcript: 'mumbled words', confidence: 0.40 },
          { transcript: dangerous, confidence: 0.39 },
        ],
        'decision',
        'review',
      );
      expect(pick.text).toBe('mumbled words');
    }
  });

  it('scopes contextualStrings by mode/context and picks appropriate iOS task hints', () => {
    expect(taskHintFor('dictation')).toBe('dictation');
    expect(taskHintFor('command')).toBe('unspecified');

    const reviewVocab = buildContextualStrings('decision', 'review', ['Alex Chen', 'Alex Rivera']);
    expect(reviewVocab).toContain('change');
    expect(reviewVocab).toContain('fifteen');
    expect(reviewVocab).toContain('Friday');

    // Dictation vocabulary excludes command verbs so natural prose isn't skewed.
    const dictationVocab = buildContextualStrings('dictation', 'dictation', ['Alex Chen']);
    expect(dictationVocab).toEqual(['Alex Chen']);
    expect(dictationVocab).not.toContain('archive');
  });

  it('sanitizes Intl locale extensions and validates against Apple supported locales', async () => {
    expect(sanitizeLocaleTag('en_CA-u-hc-h12')).toBe('en-CA');
    expect(sanitizeLocaleTag('en-GB-u-ca-gregory')).toBe('en-GB');
    expect(sanitizeLocaleTag('fr_CA')).toBe('fr-CA');

    await refreshSupportedRecognitionLocales({
      getSupportedLocales: async () => ({ installedLocales: ['en-US', 'en-CA', 'en-GB'] }),
    });
    setRecognitionLocale('en_CA-u-hc-h12');
    expect(recognitionLocale()).toBe('en-CA');
  });
});

describe('Optional local speech diagnostic mode & WER utility', () => {
  afterEach(() => speechDiagnostics.disable());

  it('stores nothing when disabled, and formats actual vs raw vs final vs intent when enabled', () => {
    expect(speechDiagnostics.isEnabled()).toBe(false);
    expect(
      speechDiagnostics.recordTurn({
        mode: 'decision',
        context: 'review',
        locale: 'en-CA',
        rawTop: 'chew that to Friday',
        alternatives: [
          { transcript: 'chew that to Friday', confidence: 0.44 },
          { transcript: 'change that to Friday', confidence: 0.41 },
        ],
        finalText: 'change that to Friday',
        selectedIndex: 1,
        selectionReason: 'nbest_context_match',
        confidence: 0.41,
        endpointReason: 'silence',
        durationMs: 1900,
        restartCount: 0,
        echoFiltered: false,
      }),
    ).toBeNull();
    expect(speechDiagnostics.recent()).toEqual([]);

    speechDiagnostics.enable();
    const rec = speechDiagnostics.recordTurn({
      mode: 'decision',
      context: 'review',
      locale: 'en-CA',
      rawTop: 'chew that to Friday',
      alternatives: [
        { transcript: 'chew that to Friday', confidence: 0.44 },
        { transcript: 'change that to Friday', confidence: 0.41 },
      ],
      finalText: 'change that to Friday',
      selectedIndex: 1,
      selectionReason: 'nbest_context_match',
      confidence: 0.41,
      endpointReason: 'silence',
      durationMs: 1900,
      restartCount: 0,
      echoFiltered: false,
    });
    expect(rec).not.toBeNull();
    speechDiagnostics.setExpected(rec!.id, 'Change that to Friday.');
    speechDiagnostics.annotateIntent(rec!.id, 'review:edit');

    const report = speechDiagnostics.formatReport();
    expect(report).toContain('Actual:      "Change that to Friday."');
    expect(report).toContain('Raw top:     "chew that to Friday"');
    expect(report).toContain('Final used:  "change that to Friday"');
    expect(report).toContain('Intent:      review:edit');

    // Disabling immediately clears in-memory diagnostic entries.
    speechDiagnostics.disable();
    expect(speechDiagnostics.recent()).toEqual([]);
  });

  it('computes accurate Word Error Rate (WER) for real audio evaluation', () => {
    expect(computeWordErrorRate('Change that to Friday.', 'change that to friday')).toBe(0);
    expect(computeWordErrorRate('Change that to Friday', 'Chew that to Friday')).toBe(0.25);
    expect(computeWordErrorRate('I said fifteen not fifty', 'I said fifty not fifteen')).toBe(0.4);
  });
});
