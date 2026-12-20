jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({ seekTo: async () => {}, play: jest.fn(), volume: 1 }),
  setAudioModeAsync: async () => {},
}));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(async () => {}),
  selectionAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy', Soft: 'soft', Rigid: 'rigid' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(async () => {}),
  isSpeakingAsync: jest.fn(async () => false),
}));
jest.mock('expo-secure-store', () => ({}));

import { AccessibilityInfo } from 'react-native';
import * as Haptics from 'expo-haptics';
import { cues, setCueSettings } from '../cues';
import { diagnostics } from '../diagnostics';
import {
  detectDictationCompletion,
  EchoTracker,
  mergeTranscript,
  needsContinuationGrace,
} from '../echoFilter';
import { Listener } from '../listener';
import { _resetVoiceOverForTest, announceForVoiceOver } from '../voiceover';

function makeFakeNative() {
  const handlers: Record<string, ((e?: any) => void)[]> = {};
  const native = {
    addListener: (event: string, fn: (e?: any) => void) => {
      (handlers[event] ??= []).push(fn);
    },
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
    isRecognitionAvailable: () => true,
    getPermissionsAsync: async () => ({ granted: true }),
    requestPermissionsAsync: async () => ({ granted: true }),
  };
  const emit = (event: string, payload?: any) => {
    for (const fn of handlers[event] ?? []) fn(payload);
  };
  return { native, emit };
}

describe('EchoTracker — acoustic feedback loop prevention', () => {
  it('rejects TTS self-echo during active playback and post-playback tail', () => {
    const tracker = new EchoTracker();
    tracker.markSpeechStart("Alex Chen moved Friday's meeting to four.");

    expect(tracker.evaluate("Alex Chen moved Friday's meeting to four").isEcho).toBe(true);
    expect(tracker.evaluate("moved Friday's meeting").isEcho).toBe(true);
    expect(tracker.isRealBargeInSpeech("Friday's meeting to four").triggered).toBe(false);

    const endAt = 10_000;
    tracker.markSpeechEnd(undefined, endAt);
    expect(tracker.evaluate('meeting to four', endAt + 500).isEcho).toBe(true);
    // Past the acoustic tail window, user speech is accepted freely.
    expect(tracker.evaluate('meeting to four', endAt + 3500).isEcho).toBe(false);
  });

  it('rejects leaked "send" or "yes" from a confirmation prompt within the short post-TTS guard', () => {
    const tracker = new EchoTracker();
    tracker.markSpeechStart('Your reply to Alex Chen. Four works. Send it, change it, or cancel?');
    tracker.markSpeechEnd(undefined, 20_000);

    expect(tracker.evaluate('send', 20_300).isEcho).toBe(true);
    expect(tracker.evaluate('send it', 20_300).isEcho).toBe(true);
    expect(tracker.evaluate('send', 21_500).isEcho).toBe(false);
  });

  it('strips leading echoed TTS words on barge-in while preserving real user first words', () => {
    const tracker = new EchoTracker();
    tracker.markSpeechStart("Alex Chen moved Friday's meeting to four o'clock.");

    const barge = tracker.isRealBargeInSpeech("meeting to four wait was it three or four");
    expect(barge.triggered).toBe(true);
    expect(barge.cleaned).toBe('wait was it three or four');
  });

  it('accepts bare user interrupt cues ("wait", "stop") during playback', () => {
    const tracker = new EchoTracker();
    tracker.markSpeechStart('Wait until Friday for the final numbers from accounting.');
    expect(tracker.isRealBargeInSpeech('wait').triggered).toBe(true);
    expect(tracker.isRealBargeInSpeech('stop').triggered).toBe(true);
  });
});

describe('Transcript merge, continuation grace, and hands-free dictation completion', () => {
  it('merges cumulative finals and boundary overlaps across iOS restarts without duplicating words', () => {
    expect(mergeTranscript('four works', 'four works actually make that four fifteen')).toBe(
      'four works actually make that four fifteen',
    );
    expect(mergeTranscript('see you on Friday', 'on Friday at four fifteen')).toBe(
      'see you on Friday at four fifteen',
    );
    expect(mergeTranscript('hello there', 'hello there')).toBe('hello there');
    expect(mergeTranscript('first sentence.', 'second sentence.')).toBe('first sentence. second sentence.');
  });

  it('detects dictation-starting commands and trailing hesitations for pause grace', () => {
    expect(needsContinuationGrace('Reply, four works')).toBe(true);
    expect(needsContinuationGrace('Tell Alex that')).toBe(true);
    expect(needsContinuationGrace('four works actually')).toBe(true);
    expect(needsContinuationGrace('check my email')).toBe(false);
  });

  it('finishes dictation on explicit post-pause "done" / "that\'s all", but keeps quoted words inside draft text', () => {
    expect(detectDictationCompletion('Four fifteen works for me.', 'done', 900)).toEqual({
      completed: true,
      body: 'Four fifteen works for me.',
    });
    expect(detectDictationCompletion('Four fifteen works for me.', "that's all", 800)).toEqual({
      completed: true,
      body: 'Four fifteen works for me.',
    });
    // Quoted/mid-clause words must stay as draft text!
    expect(detectDictationCompletion('Please tell him I am', 'done', 900).completed).toBe(false);
    expect(detectDictationCompletion('Write say', 'done', 900).completed).toBe(false);
    expect(detectDictationCompletion('', 'Say done by five', 0).completed).toBe(false);
    expect(detectDictationCompletion('', "I'm done with the slides", 0).completed).toBe(false);
  });
});

describe('Listener — pause handling, dictation restarts, echo rejection, and barge-in handoff', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    diagnostics.clear();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('preserves a 3-second thinking pause and mid-sentence correction in "Reply, four works ... actually make that four fifteen"', async () => {
    const { native, emit } = makeFakeNative();
    const l = new Listener(native, new EchoTracker());

    const p = l.listen('decision');
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: 'Reply, four works' }] });

    // 3 full seconds of silent thinking — MUST NOT cut the user off!
    await jest.advanceTimersByTimeAsync(3000);
    expect(native.stop).not.toHaveBeenCalled();

    emit('result', { isFinal: true, results: [{ transcript: 'actually make that four fifteen' }] });
    await jest.advanceTimersByTimeAsync(4000);
    expect(native.stop).toHaveBeenCalledTimes(1);
    emit('end');

    const res = await p;
    expect(res.kind).toBe('heard');
    if (res.kind === 'heard') {
      expect(res.text).toBe('Reply, four works actually make that four fifteen');
    }
  });

  it('does not cut off while live microphone speech energy is still active despite ASR lag', async () => {
    const { native, emit } = makeFakeNative();
    const l = new Listener(native, new EchoTracker());

    const p = l.listen('command');
    emit('start');
    emit('result', { isFinal: false, results: [{ transcript: 'check' }] });

    // Simulate 2.2 seconds of ASR lag while voice energy stays high (user still speaking).
    for (let i = 0; i < 6; i++) {
      emit('volumechange', { value: 6.0 });
      await jest.advanceTimersByTimeAsync(400);
    }
    expect(native.stop).not.toHaveBeenCalled();

    emit('result', { isFinal: true, results: [{ transcript: 'check my email' }] });
    // Now user stops talking: room noise only.
    emit('volumechange', { value: 0.2 });
    await jest.advanceTimersByTimeAsync(2000);
    expect(native.stop).toHaveBeenCalledTimes(1);
    emit('end');

    const res = await p;
    expect(res.kind).toBe('heard');
    if (res.kind === 'heard') expect(res.text).toBe('check my email');
  });

  it('transparently restarts the recognizer during long dictation without losing or duplicating text', async () => {
    const { native, emit } = makeFakeNative();
    const l = new Listener(native, new EchoTracker());

    const p = l.listen('dictation');
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: 'Four works for Friday' }] });

    // iOS 18+ ends the underlying task unexpectedly after 1.5s pause.
    await jest.advanceTimersByTimeAsync(1500);
    emit('end');

    // Listener must transparently restart native recognition (not settle early!).
    expect(native.start).toHaveBeenCalledTimes(2);
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: 'for Friday actually make that four fifteen' }] });

    // User finishes hands-free with "done" after a brief pause.
    await jest.advanceTimersByTimeAsync(800);
    emit('result', { isFinal: true, results: [{ transcript: 'done' }] });
    expect(native.stop).toHaveBeenCalledTimes(1);
    emit('end');

    const res = await p;
    expect(res.kind).toBe('heard');
    if (res.kind === 'heard') {
      expect(res.text).toBe('Four works for Friday actually make that four fifteen');
      expect(res.endpointReason).toBe('explicitDone');
      expect(res.restartCount).toBe(1);
    }
  });

  it('hands-free barge-in ignores TTS echo, triggers on real speech, and promotes live session without losing first words', async () => {
    const { native, emit } = makeFakeNative();
    const tracker = new EchoTracker();
    const l = new Listener(native, tracker);

    tracker.markSpeechStart("Alex Chen moved Friday's meeting to four.");
    const onUserSpeech = jest.fn();

    expect(l.startBargeIn({ onUserSpeech })).toBe(true);
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(native.start.mock.calls[0][0].iosVoiceProcessingEnabled).toBe(true);
    emit('start');

    // Pure TTS echo must NOT interrupt playback!
    emit('result', { isFinal: false, results: [{ transcript: "moved Friday's meeting to four" }] });
    expect(onUserSpeech).not.toHaveBeenCalled();

    // Real user speech with leaked echo prefix triggers immediately.
    emit('result', { isFinal: false, results: [{ transcript: 'meeting to four wait was it' }] });
    expect(onUserSpeech).toHaveBeenCalledTimes(1);
    tracker.markSpeechEnd();

    // Promote directly into listening — NO second native.start() call, NO abort() race!
    const onReady = jest.fn();
    const listenPromise = l.promoteBargeInToListen('command', [], onReady);
    expect(listenPromise).not.toBeNull();
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);

    emit('result', { isFinal: true, results: [{ transcript: 'wait was it three or four' }] });
    await jest.advanceTimersByTimeAsync(2000);
    emit('end');

    const res = await listenPromise!;
    expect(res.kind).toBe('heard');
    if (res.kind === 'heard') {
      expect(res.text).toBe('wait was it three or four');
      expect(res.interruptedSpeech).toBe(true);
      expect(res.echoFiltered).toBe(true);
    }
    // Redundant abort() must NOT be called after onEnd() already ended the session.
    expect(native.abort).not.toHaveBeenCalled();
  });

  it('never logs transcripts or mailbox text in diagnostics', async () => {
    const { native, emit } = makeFakeNative();
    const l = new Listener(native, new EchoTracker());
    diagnostics.setCaseId('synthetic-alex-01');

    const p = l.listen('command');
    emit('start');
    emit('result', { isFinal: true, results: [{ transcript: 'secret private transcript Alex Chen' }] });
    emit('end');
    await p;

    const serialized = JSON.stringify(diagnostics.recent());
    expect(serialized).toContain('synthetic-alex-01');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('Alex Chen');
    expect(serialized).not.toContain('transcript');
    diagnostics.setCaseId(undefined);
  });
});

describe('VoiceOver duplicate suppression and optional cues', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    _resetVoiceOverForTest();
    setCueSettings({ sound: true, haptics: true });
    (Haptics.impactAsync as jest.Mock).mockClear();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    setCueSettings({ sound: true, haptics: true });
  });

  it('suppresses duplicate VoiceOver announcements within 900ms', async () => {
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const listeners: (() => void)[] = [];
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((e: any, fn: any) => {
      if (e === 'announcementFinished') listeners.push(fn);
      return { remove: jest.fn() } as any;
    });

    const p1 = announceForVoiceOver('Paused', 'state-paused');
    await jest.advanceTimersByTimeAsync(10);
    listeners.forEach((fn) => fn());
    await p1;

    await announceForVoiceOver('Paused', 'state-paused');
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('supports optional sound and haptic state cues', async () => {
    setCueSettings({ sound: false, haptics: false });
    await cues.listening();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();

    setCueSettings({ sound: false, haptics: true });
    cues.interruptListen();
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
  });
});
