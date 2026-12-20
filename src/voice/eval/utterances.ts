// 110 representative speech utterances for evaluating Tyto's speech recognition
// pipeline (endpointing, N-best hypothesis selection, pause tolerance, slow/fast
// speech, corrections, background noise bursts, echo rejection, and send safety).
//
// IMPORTANT: Text/event replay of this corpus evaluates endpointing, N-best
// selection, and state logic ONLY. Actual microphone/acoustic WER requires
// running real audio WAV fixtures through Apple's recognizer on an iPhone
// (see scripts/generate-speech-eval-audio.py and src/voice/eval/harness.ts).

import type { SpeechAlternative } from '../hypotheses';
import type { ListenMode } from '../listener';
import type { ListenContext } from '../vocabulary';

export type UtteranceCategory =
  | 'required_core'
  | 'short_command'
  | 'nbest_disambiguation'
  | 'literal_dictation'
  | 'hesitation_pause'
  | 'slow_speech'
  | 'fast_speech'
  | 'correction'
  | 'multi_sentence_dictation'
  | 'background_noise'
  | 'send_safety';

export interface SpeechStep {
  /** Milliseconds to wait before emitting this chunk. */
  delayMs?: number;
  /** Transcript(s) emitted by the recognizer (top + optional N-best alternatives). */
  alternatives: SpeechAlternative[];
  isFinal?: boolean;
  /** Simulated live mic dB (-2..10); >= 2.2 indicates active speech energy. */
  volumeDb?: number;
  /** Simulate iOS SFSpeechRecognizer ending the task mid-dictation (restart test). */
  simulateTaskRestart?: boolean;
}

export interface SpeechEvalCase {
  id: string;
  category: UtteranceCategory;
  mode: ListenMode;
  context: ListenContext;
  /** What the speaker actually said (ground truth). */
  spoken: string;
  /** Simulated recognizer event stream. */
  steps: SpeechStep[];
  /** Exact expected final text produced by Listener. */
  expectedText: string;
  /** Optional TTS currently/recently spoken to test echo rejection. */
  activeTts?: string;
  /** Verify the utterance did NOT prematurely cut off before a scripted pause. */
  minPauseSurvivedMs?: number;
  /** Verify clearly complete short commands settle briskly without waiting 5s. */
  maxExpectedPauseMs?: number;
  /** Expect explicit hands-free dictation completion. */
  expectExplicitDone?: boolean;
}

function simple(
  id: string,
  category: UtteranceCategory,
  mode: ListenMode,
  context: ListenContext,
  text: string,
  extra: Partial<SpeechEvalCase> = {},
): SpeechEvalCase {
  return {
    id,
    category,
    mode,
    context,
    spoken: text,
    steps: [{ alternatives: [{ transcript: text, confidence: 0.92 }], isFinal: true }],
    expectedText: text,
    ...extra,
  };
}

function nbest(
  id: string,
  mode: ListenMode,
  context: ListenContext,
  spoken: string,
  alternatives: SpeechAlternative[],
  expectedText: string,
  category: UtteranceCategory = 'nbest_disambiguation',
): SpeechEvalCase {
  return {
    id,
    category,
    mode,
    context,
    spoken,
    steps: [{ alternatives, isFinal: true }],
    expectedText,
  };
}

function paused(
  id: string,
  category: UtteranceCategory,
  mode: ListenMode,
  context: ListenContext,
  first: string,
  pauseMs: number,
  second: string,
  expectedText: string,
  extra: Partial<SpeechEvalCase> = {},
): SpeechEvalCase {
  return {
    id,
    category,
    mode,
    context,
    spoken: `${first} ... [${pauseMs}ms] ... ${second}`,
    steps: [
      { alternatives: [{ transcript: first, confidence: 0.88 }], isFinal: true },
      { delayMs: pauseMs, alternatives: [{ transcript: second, confidence: 0.9 }], isFinal: true },
    ],
    expectedText,
    minPauseSurvivedMs: pauseMs,
    ...extra,
  };
}

export const SPEECH_EVAL_CORPUS: SpeechEvalCase[] = [
  // ── 1. The 10 required core utterances (10) ──
  simple('req-01', 'required_core', 'decision', 'review', 'Change that to Friday.'),
  simple('req-02', 'required_core', 'decision', 'review', 'Actually, change it to four.'),
  simple('req-03', 'required_core', 'command', 'general', 'Read the last one.', { maxExpectedPauseMs: 1300 }),
  simple('req-04', 'required_core', 'decision', 'reading', 'No, the other one.'),
  simple('req-05', 'required_core', 'decision', 'reading', "Tell him I'll be there at three."),
  simple('req-06', 'required_core', 'decision', 'reading', 'Wait, let me think.'),
  simple('req-07', 'required_core', 'decision', 'review', 'I said fifteen, not fifty.'),
  simple('req-08', 'required_core', 'command', 'general', 'Can you just read me the important stuff?'),
  paused(
    'req-09',
    'required_core',
    'decision',
    'reading',
    'Reply saying',
    4000,
    "I'll be there tomorrow.",
    "Reply saying I'll be there tomorrow.",
  ),
  paused(
    'req-10',
    'required_core',
    'decision',
    'review',
    "I'm going to um",
    5000,
    'actually, never mind.',
    "I'm going to um actually, never mind.",
  ),

  // ── 2. Clearly complete short commands — snappy response (20) ──
  simple('cmd-01', 'short_command', 'command', 'general', 'Check my email', { maxExpectedPauseMs: 1300 }),
  simple('cmd-02', 'short_command', 'decision', 'reading', 'Yes', { maxExpectedPauseMs: 1300 }),
  simple('cmd-03', 'short_command', 'decision', 'reading', 'No', { maxExpectedPauseMs: 1300 }),
  simple('cmd-04', 'short_command', 'decision', 'reading', 'Next', { maxExpectedPauseMs: 1300 }),
  simple('cmd-05', 'short_command', 'decision', 'reading', 'Go back', { maxExpectedPauseMs: 1300 }),
  simple('cmd-06', 'short_command', 'decision', 'reading', 'The other one', { maxExpectedPauseMs: 1300 }),
  simple('cmd-07', 'short_command', 'decision', 'review', 'Send it', { maxExpectedPauseMs: 1300 }),
  simple('cmd-08', 'short_command', 'decision', 'review', 'Read that back', { maxExpectedPauseMs: 1300 }),
  simple('cmd-09', 'short_command', 'decision', 'review', 'Undo', { maxExpectedPauseMs: 1300 }),
  simple('cmd-10', 'short_command', 'decision', 'review', 'Cancel', { maxExpectedPauseMs: 1300 }),
  simple('cmd-11', 'short_command', 'decision', 'review', 'Never mind', { maxExpectedPauseMs: 1300 }),
  simple('cmd-12', 'short_command', 'command', 'general', 'Stop listening', { maxExpectedPauseMs: 1300 }),
  simple('cmd-13', 'short_command', 'command', 'general', 'Pause', { maxExpectedPauseMs: 1300 }),
  simple('cmd-14', 'short_command', 'command', 'general', 'Help', { maxExpectedPauseMs: 1300 }),
  simple('cmd-15', 'short_command', 'decision', 'reading', 'Repeat', { maxExpectedPauseMs: 1300 }),
  simple('cmd-16', 'short_command', 'decision', 'reading', 'Read the exact words', { maxExpectedPauseMs: 1300 }),
  simple('cmd-17', 'short_command', 'decision', 'reading', 'Archive it', { maxExpectedPauseMs: 1300 }),
  simple('cmd-18', 'short_command', 'decision', 'review', 'Less formal', { maxExpectedPauseMs: 1300 }),
  simple('cmd-19', 'short_command', 'decision', 'review', 'Make it shorter', { maxExpectedPauseMs: 1300 }),
  simple('cmd-20', 'short_command', 'command', 'general', 'Check sent', { maxExpectedPauseMs: 1300 }),

  // ── 3. N-best disambiguation (resolving "chew" -> "change" via Apple alternatives, NOT blind regex) (15) ──
  nbest('nb-01', 'decision', 'review', 'Change that to Friday', [
    { transcript: 'chew that to Friday', confidence: 0.44 },
    { transcript: 'change that to Friday', confidence: 0.41 },
  ], 'change that to Friday'),
  nbest('nb-02', 'decision', 'review', 'Actually, change it to four', [
    { transcript: 'actually chew it to four', confidence: 0.46 },
    { transcript: 'actually change it to four', confidence: 0.42 },
  ], 'actually change it to four'),
  nbest('nb-03', 'command', 'general', 'Read the last one', [
    { transcript: 'reed the last won', confidence: 0.40 },
    { transcript: 'read the last one', confidence: 0.37 },
  ], 'read the last one'),
  nbest('nb-04', 'decision', 'reading', 'No, the other one', [
    { transcript: 'know the udder one', confidence: 0.38 },
    { transcript: 'no the other one', confidence: 0.36 },
  ], 'no the other one'),
  nbest('nb-05', 'decision', 'review', 'Read that back', [
    { transcript: 'reed that pack', confidence: 0.42 },
    { transcript: 'read that back', confidence: 0.39 },
  ], 'read that back'),
  nbest('nb-06', 'decision', 'review', 'Make it warmer', [
    { transcript: 'bake it warmer', confidence: 0.45 },
    { transcript: 'make it warmer', confidence: 0.40 },
  ], 'make it warmer'),
  nbest('nb-07', 'decision', 'review', 'Less formal', [
    { transcript: 'lets formal', confidence: 0.43 },
    { transcript: 'less formal', confidence: 0.41 },
  ], 'less formal'),
  nbest('nb-08', 'decision', 'reading', 'Reply to Alex', [
    { transcript: 'reapply to Alex', confidence: 0.47 },
    { transcript: 'reply to Alex', confidence: 0.43 },
  ], 'reply to Alex'),
  nbest('nb-09', 'command', 'general', 'Check my email', [
    { transcript: 'chuck my email', confidence: 0.41 },
    { transcript: 'check my email', confidence: 0.38 },
  ], 'check my email'),
  nbest('nb-10', 'decision', 'reading', 'Archive it', [
    { transcript: 'our hive it', confidence: 0.39 },
    { transcript: 'archive it', confidence: 0.36 },
  ], 'archive it'),
  nbest('nb-11', 'decision', 'review', 'Undo', [
    { transcript: 'on do', confidence: 0.40 },
    { transcript: 'undo', confidence: 0.38 },
  ], 'undo'),
  nbest('nb-12', 'decision', 'reading', 'Keep going', [
    { transcript: 'cape going', confidence: 0.42 },
    { transcript: 'keep going', confidence: 0.39 },
  ], 'keep going'),
  nbest('nb-13', 'decision', 'review', 'Never mind', [
    { transcript: 'never mined', confidence: 0.45 },
    { transcript: 'never mind', confidence: 0.43 },
  ], 'never mind'),
  nbest('nb-14', 'decision', 'review', 'Change Friday to Monday', [
    { transcript: 'chains Friday to Monday', confidence: 0.46 },
    { transcript: 'change Friday to Monday', confidence: 0.44 },
  ], 'change Friday to Monday'),
  nbest('nb-15', 'decision', 'review', 'Spell the address', [
    { transcript: 'spill the address', confidence: 0.44 },
    { transcript: 'spell the address', confidence: 0.41 },
  ], 'spell the address'),

  // ── 4. Literal dictation preservation ("chew" MUST stay "chew"!) (10) ──
  nbest('lit-01', 'dictation', 'dictation', 'Tell him to chew his food slowly.', [
    { transcript: 'Tell him to chew his food slowly.', confidence: 0.52 },
    { transcript: 'Tell him to change his food slowly.', confidence: 0.48 },
  ], 'Tell him to chew his food slowly.', 'literal_dictation'),
  nbest('lit-02', 'dictation', 'dictation', 'The puppy loves to chew on the rug.', [
    { transcript: 'The puppy loves to chew on the rug.', confidence: 0.50 },
    { transcript: 'The puppy loves to change on the rug.', confidence: 0.45 },
  ], 'The puppy loves to chew on the rug.', 'literal_dictation'),
  simple('lit-03', 'literal_dictation', 'dictation', 'dictation', 'Please say done by five on the schedule.'),
  simple('lit-04', 'literal_dictation', 'dictation', 'dictation', "I'm done with the slides and will send them Monday."),
  simple('lit-05', 'literal_dictation', 'dictation', 'dictation', 'Write cancel on the invoice if the payment bounced.'),
  simple('lit-06', 'literal_dictation', 'dictation', 'dictation', 'Tell her to stop by the studio around four.'),
  simple('lit-07', 'literal_dictation', 'dictation', 'dictation', 'Please wait for me outside the north entrance.'),
  simple('lit-08', 'literal_dictation', 'dictation', 'dictation', 'We need to archive the 2025 tax receipts next week.'),
  simple('lit-09', 'literal_dictation', 'dictation', 'dictation', 'Do not send the contract until legal reviews it.'),
  simple('lit-10', 'literal_dictation', 'dictation', 'dictation', 'He asked me to chew over the proposal until Thursday.'),

  // ── 5. Hesitation, unfinished clauses & 3–5s thinking pauses (12) ──
  paused('hes-01', 'hesitation_pause', 'dictation', 'dictation', 'Four works for Friday', 5000, 'actually make that four fifteen.', 'Four works for Friday actually make that four fifteen.'),
  paused('hes-02', 'hesitation_pause', 'dictation', 'dictation', 'Thanks for the update, and', 6000, 'I will bring the printed agenda.', 'Thanks for the update, and I will bring the printed agenda.'),
  paused('hes-03', 'hesitation_pause', 'dictation', 'dictation', 'Let me check my calendar, um', 5500, 'yes, Tuesday afternoon works.', 'Let me check my calendar, um yes, Tuesday afternoon works.'),
  paused('hes-04', 'hesitation_pause', 'decision', 'reading', 'Reply, four works', 3500, 'actually make that four fifteen.', 'Reply, four works actually make that four fifteen.'),
  paused('hes-05', 'hesitation_pause', 'decision', 'review', 'Change it to', 4500, 'four thirty on Monday.', 'Change it to four thirty on Monday.'),
  paused('hes-06', 'hesitation_pause', 'decision', 'reading', 'Tell Alex that', 4500, 'I am running ten minutes late.', 'Tell Alex that I am running ten minutes late.'),
  paused('hes-07', 'hesitation_pause', 'command', 'general', 'Find the email about', 4500, 'the lease renewal.', 'Find the email about the lease renewal.'),
  paused('hes-08', 'hesitation_pause', 'dictation', 'dictation', 'We should probably', 5500, 'reschedule to next Wednesday.', 'We should probably reschedule to next Wednesday.'),
  paused('hes-09', 'hesitation_pause', 'dictation', 'dictation', 'Sorry I missed your call because', 5800, 'my train went underground.', 'Sorry I missed your call because my train went underground.'),
  paused('hes-10', 'hesitation_pause', 'decision', 'review', 'Actually, wait', 4500, 'keep the original time.', 'Actually, wait keep the original time.'),
  paused('hes-11', 'hesitation_pause', 'dictation', 'dictation', 'I can meet at three, or', 5500, 'four fifteen if that is easier.', 'I can meet at three, or four fifteen if that is easier.'),
  paused('hes-12', 'hesitation_pause', 'dictation', 'dictation', 'Hi Alex,', 5000, 'thanks for sending the notes.', 'Hi Alex, thanks for sending the notes.'),

  // ── 6. Slow speech with active voice energy (8) ──
  ...Array.from({ length: 8 }, (_, idx): SpeechEvalCase => {
    const phrases = [
      ['Can', 'you', 'read', 'the', 'newest', 'email'],
      ['Reply', 'to', 'Alex', 'Chen', 'please'],
      ['Change', 'Friday', 'to', 'Monday', 'morning'],
      ['I', 'will', 'be', 'there', 'at', 'four', 'fifteen'],
      ['Read', 'the', 'exact', 'words', 'slowly'],
      ['Check', 'my', 'sent', 'folder', 'for', 'Alex'],
      ['Make', 'it', 'a', 'little', 'less', 'formal'],
      ['Actually', 'keep', 'the', 'first', 'version'],
    ];
    const words = phrases[idx];
    const full = words.join(' ');
    const steps: SpeechStep[] = words.map((_, i) => ({
      delayMs: i === 0 ? 0 : 900, // slow deliberate speech (0.9s/word)
      alternatives: [{ transcript: words.slice(0, i + 1).join(' '), confidence: 0.85 }],
      isFinal: i === words.length - 1,
      volumeDb: 5.5,
    }));
    return {
      id: `slow-0${idx + 1}`,
      category: 'slow_speech',
      mode: idx === 3 ? 'dictation' : 'decision',
      context: idx === 3 ? 'dictation' : idx === 2 || idx >= 6 ? 'review' : 'reading',
      spoken: full,
      steps,
      expectedText: full,
    };
  }),

  // ── 7. Fast speech & rapid multi-clause commands (8) ──
  simple('fast-01', 'fast_speech', 'decision', 'reading', "Tell Alex four fifteen works and I'll bring the slides"),
  simple('fast-02', 'fast_speech', 'decision', 'review', 'Yes but change Friday to Monday and make it shorter'),
  simple('fast-03', 'fast_speech', 'command', 'general', 'Anything from Alex Chen about the Friday meeting?'),
  simple('fast-04', 'fast_speech', 'decision', 'review', "Actually don't send it yet read it back first"),
  simple('fast-05', 'fast_speech', 'dictation', 'dictation', "Hey Alex sorry for the quick note four fifteen works great see you then thanks"),
  simple('fast-06', 'fast_speech', 'decision', 'reading', 'No not the receipt the other one about Friday'),
  simple('fast-07', 'fast_speech', 'command', 'general', 'Check my updates and promotions tabs please'),
  simple('fast-08', 'fast_speech', 'decision', 'review', 'Switch it back to the earlier version and read it again'),

  // ── 8. Mid-sentence corrections & number confusions (8) ──
  simple('cor-01', 'correction', 'decision', 'review', 'I said fifteen, not fifty'),
  simple('cor-02', 'correction', 'decision', 'review', 'I said thirteen, not thirty'),
  simple('cor-03', 'correction', 'decision', 'review', 'I said fourteen, not forty'),
  simple('cor-04', 'correction', 'decision', 'review', 'No, four fifteen, not four fifty'),
  simple('cor-05', 'correction', 'decision', 'review', 'Yes, but change Friday to Monday'),
  simple('cor-06', 'correction', 'decision', 'reading', 'No, reply to Alex Chen instead'),
  simple('cor-07', 'correction', 'dictation', 'dictation', 'Meet me at three, sorry, make that four fifteen at the lobby.'),
  simple('cor-08', 'correction', 'decision', 'review', 'Change two PM to three PM'),

  // ── 9. Multi-sentence extended dictation + iOS task restarts + explicit "done" (8) ──
  {
    id: 'dict-01',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'Hi Alex, thanks for moving the meeting to four. [restart] Four fifteen works best for me. [pause] done',
    steps: [
      { alternatives: [{ transcript: 'Hi Alex, thanks for moving the meeting to four.', confidence: 0.91 }], isFinal: true },
      { delayMs: 1500, alternatives: [{ transcript: 'Four fifteen works best for me.', confidence: 0.90 }], isFinal: true, simulateTaskRestart: true },
      { delayMs: 900, alternatives: [{ transcript: 'done', confidence: 0.92 }], isFinal: true },
    ],
    expectedText: 'Hi Alex, thanks for moving the meeting to four. Four fifteen works best for me.',
    expectExplicitDone: true,
  },
  {
    id: 'dict-02',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'I reviewed the budget spreadsheet. [restart overlap] budget spreadsheet looks solid. [pause] that\'s all',
    steps: [
      { alternatives: [{ transcript: 'I reviewed the budget spreadsheet.', confidence: 0.89 }], isFinal: true },
      { delayMs: 1200, alternatives: [{ transcript: 'budget spreadsheet looks solid.', confidence: 0.90 }], isFinal: true, simulateTaskRestart: true },
      { delayMs: 850, alternatives: [{ transcript: "that's all", confidence: 0.93 }], isFinal: true },
    ],
    expectedText: 'I reviewed the budget spreadsheet. looks solid.',
    expectExplicitDone: true,
  },
  {
    id: 'dict-03',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'First sentence. [restart] Second sentence. [restart] Third sentence.',
    steps: [
      { alternatives: [{ transcript: 'First sentence.', confidence: 0.9 }], isFinal: true },
      { delayMs: 2000, alternatives: [{ transcript: 'Second sentence.', confidence: 0.9 }], isFinal: true, simulateTaskRestart: true },
      { delayMs: 2000, alternatives: [{ transcript: 'Third sentence.', confidence: 0.9 }], isFinal: true, simulateTaskRestart: true },
    ],
    expectedText: 'First sentence. Second sentence. Third sentence.',
  },
  {
    id: 'dict-04',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'We can sign on Monday. Please send the revised PDF. [pause] finished',
    steps: [
      { alternatives: [{ transcript: 'We can sign on Monday. Please send the revised PDF.', confidence: 0.91 }], isFinal: true },
      { delayMs: 1000, alternatives: [{ transcript: 'finished', confidence: 0.90 }], isFinal: true },
    ],
    expectedText: 'We can sign on Monday. Please send the revised PDF.',
    expectExplicitDone: true,
  },
  {
    id: 'dict-05',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'Cumulative iOS 18 final deduplication test',
    steps: [
      { alternatives: [{ transcript: 'Thanks for checking in', confidence: 0.88 }], isFinal: true },
      { delayMs: 1200, alternatives: [{ transcript: 'Thanks for checking in I am free Thursday afternoon', confidence: 0.92 }], isFinal: true },
    ],
    expectedText: 'Thanks for checking in I am free Thursday afternoon',
  },
  {
    id: 'dict-06',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'Duplicate final ignored cleanly',
    steps: [
      { alternatives: [{ transcript: 'See you at four fifteen.', confidence: 0.91 }], isFinal: true },
      { delayMs: 300, alternatives: [{ transcript: 'See you at four fifteen.', confidence: 0.91 }], isFinal: true },
    ],
    expectedText: 'See you at four fifteen.',
  },
  {
    id: 'dict-07',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'Please confirm once you get this. [pause] end dictation',
    steps: [
      { alternatives: [{ transcript: 'Please confirm once you get this.', confidence: 0.92 }], isFinal: true },
      { delayMs: 750, alternatives: [{ transcript: 'end dictation', confidence: 0.93 }], isFinal: true },
    ],
    expectedText: 'Please confirm once you get this.',
    expectExplicitDone: true,
  },
  {
    id: 'dict-08',
    category: 'multi_sentence_dictation',
    mode: 'dictation',
    context: 'dictation',
    spoken: 'Long thought with 4.8s hesitation in dictation',
    steps: [
      { alternatives: [{ transcript: 'I appreciate you sending the draft early', confidence: 0.90 }], isFinal: true },
      { delayMs: 4800, alternatives: [{ transcript: 'and I have two small edits.', confidence: 0.91 }], isFinal: true },
    ],
    expectedText: 'I appreciate you sending the draft early and I have two small edits.',
    minPauseSurvivedMs: 4800,
  },

  // ── 10. Simulated background noise & TTS echo rejection (6) ──
  {
    id: 'noise-01',
    category: 'background_noise',
    mode: 'decision',
    context: 'reading',
    spoken: 'TTS echo ignored, real command accepted',
    activeTts: "Alex Chen moved Friday's meeting to four o'clock.",
    steps: [
      { alternatives: [{ transcript: "moved Friday's meeting to four", confidence: 0.80 }], isFinal: false },
      { delayMs: 400, alternatives: [{ transcript: 'meeting to four wait was it three or four', confidence: 0.88 }], isFinal: true },
    ],
    expectedText: 'wait was it three or four',
  },
  {
    id: 'noise-02',
    category: 'background_noise',
    mode: 'decision',
    context: 'reading',
    spoken: 'Background noise volume dips do not cut off ongoing speech',
    steps: [
      { alternatives: [{ transcript: 'Read the email from', confidence: 0.78 }], isFinal: false, volumeDb: 4.5 },
      { delayMs: 800, alternatives: [{ transcript: 'Read the email from', confidence: 0.78 }], isFinal: false, volumeDb: 3.0 },
      { delayMs: 800, alternatives: [{ transcript: 'Read the email from Alex Chen', confidence: 0.89 }], isFinal: true, volumeDb: 0.5 },
    ],
    expectedText: 'Read the email from Alex Chen',
  },
  {
    id: 'noise-03',
    category: 'background_noise',
    mode: 'decision',
    context: 'review',
    spoken: 'Ambient room noise (0.8 dB) does not keep session open indefinitely',
    steps: [
      { alternatives: [{ transcript: 'Read that back', confidence: 0.91 }], isFinal: true, volumeDb: 0.8 },
    ],
    expectedText: 'Read that back',
    maxExpectedPauseMs: 1300,
  },
  {
    id: 'noise-04',
    category: 'background_noise',
    mode: 'command',
    context: 'general',
    spoken: 'Noisy cafe mishearing resolved via N-best alternative',
    steps: [
      {
        alternatives: [
          { transcript: 'chew my email', confidence: 0.36 },
          { transcript: 'check my email', confidence: 0.34 },
        ],
        isFinal: true,
        volumeDb: 2.0,
      },
    ],
    expectedText: 'check my email',
  },
  {
    id: 'noise-05',
    category: 'background_noise',
    mode: 'decision',
    context: 'review',
    spoken: 'Noisy cafe "chew that to Monday" resolved via N-best',
    steps: [
      {
        alternatives: [
          { transcript: 'chew that to Monday', confidence: 0.39 },
          { transcript: 'change that to Monday', confidence: 0.37 },
        ],
        isFinal: true,
      },
    ],
    expectedText: 'change that to Monday',
  },
  {
    id: 'noise-06',
    category: 'background_noise',
    mode: 'decision',
    context: 'reading',
    spoken: 'Loudspeaker tail stripped from "read the exact words"',
    activeTts: 'Alex Chen moved the meeting to four.',
    steps: [
      { alternatives: [{ transcript: 'meeting to four read the exact words', confidence: 0.84 }], isFinal: true },
    ],
    expectedText: 'read the exact words',
  },

  // ── 11. Send & destructive safety invariants (never promote send/delete from N-best!) (5) ──
  nbest('safe-01', 'decision', 'review', 'Ambient mumble must NEVER promote #2 "send"', [
    { transcript: 'hmm maybe', confidence: 0.42 },
    { transcript: 'send', confidence: 0.40 },
  ], 'hmm maybe', 'send_safety'),
  nbest('safe-02', 'decision', 'review', 'Unclear speech must NEVER promote #2 "send it"', [
    { transcript: 'cent it', confidence: 0.45 },
    { transcript: 'send it', confidence: 0.44 },
  ], 'cent it', 'send_safety'),
  nbest('safe-03', 'decision', 'reading', 'Unclear speech must NEVER promote #2 "delete"', [
    { transcript: 'the leet', confidence: 0.41 },
    { transcript: 'delete', confidence: 0.39 },
  ], 'the leet', 'send_safety'),
  nbest('safe-04', 'command', 'general', 'Unclear speech must NEVER promote #2 "delete my data"', [
    { transcript: 'the late my date', confidence: 0.40 },
    { transcript: 'delete my data', confidence: 0.38 },
  ], 'the late my date', 'send_safety'),
  nbest('safe-05', 'command', 'general', 'Unclear speech must NEVER promote #2 "sign out"', [
    { transcript: 'shine out', confidence: 0.43 },
    { transcript: 'sign out', confidence: 0.41 },
  ], 'shine out', 'send_safety'),
];
