import type { SendEntry } from '../../brain/sendSignal';
import { NO_TASK, type TaskView } from '../../brain/view';
import { currentSentence, ScreenInput, screenModel, STILL_SENDING_MS } from '../screenModel';

const base: ScreenInput = { phase: 'idle', micReady: false, task: NO_TASK, send: null, now: 10_000, voiceOver: false, line: '', heard: '' };
const at = (patch: Partial<ScreenInput>) => screenModel({ ...base, ...patch });

const draft = (stage: NonNullable<TaskView['draft']>['stage'], extra: Partial<NonNullable<TaskView['draft']>> = {}): TaskView => ({
  kind: 'draft',
  unresolvedSend: false,
  draft: {
    stage, toName: 'Maya Chen', address: 'maya.chen@studio.example', subject: 'Re: Studio visit',
    body: 'I’ll be there at five.', isReply: true, duplicateRisk: false, ...extra,
  },
});
const entry = (status: SendEntry['status'], extra: Partial<SendEntry> = {}): SendEntry => ({
  id: 1, scope: 1, status, attempt: 'a1', recipient: 'Maya Chen', draftKept: true, pendingSince: 10_000, acknowledged: false, ...extra,
});

describe('screen model: the sample journey', () => {
  it('Ready', () => {
    const m = at({});
    expect([m.heading, m.detail, m.action]).toEqual(['Ready', 'Say “Check my email” after the chime', 'Tap to start']);
    expect(m.tone).toBe('paper');
  });

  it('names the real gesture under VoiceOver', () => {
    expect(at({ voiceOver: true }).action).toBe('Double-tap to start');
    expect(at({ phase: 'speaking', line: 'Hi.', voiceOver: true }).action).toBe('Double-tap to interrupt');
  });

  it('says it is paused and how to resume', () => {
    expect(at({ paused: true })).toMatchObject({ state: 'Paused', action: 'Tap to resume', live: true });
    expect(at({ paused: true, voiceOver: true }).action).toBe('Double-tap to resume');
    expect([at({ paused: true }).heading, at({ paused: true }).detail].join(' ')).toMatch(/microphone is off/i);
  });

  it('shows how to pause while Tyto is speaking', () => {
    expect(at({ phase: 'speaking', line: 'Hi.' }).state).toBe('Hold to pause');
    expect(at({ phase: 'speaking', line: 'Hi.', voiceOver: true }).state).toBe('Two-finger double-tap to pause');
  });

  it('Listening only once recognition is ready', () => {
    const waiting = at({ phase: 'listening', micReady: false });
    expect(waiting.state).toBeUndefined();
    expect(waiting.action).toBe('Wait for the chime');
    const ready = at({ phase: 'listening', micReady: true });
    expect(ready.state).toBe('Listening');
    expect(ready.action).toBe('Tap when you’re done');
  });

  it('Reading: sender and subject above, the current sentence below them', () => {
    const m = at({
      phase: 'speaking',
      task: { kind: 'message', from: 'Maya Chen', subject: 'Studio visit', unresolvedSend: false },
      line: 'The side door is locked.',
    });
    expect([m.heading, m.detail, m.caption, m.action]).toEqual(['Maya Chen', 'Studio visit', 'The side door is locked.', 'Tap to interrupt']);
  });

  it('Draft: recipient with the exact address', () => {
    const m = at({ phase: 'speaking', task: draft('review'), line: 'I’ll be there at five.' });
    expect(m.heading).toBe('Reply to Maya Chen');
    expect(m.detail).toBe('maya.chen@studio.example');
  });

  it('Ready to send only after the brain says the readback completed', () => {
    expect(at({ phase: 'listening', micReady: true, task: draft('review') }).heading).toBe('Reply to Maya Chen');
    const m = at({ phase: 'listening', micReady: true, task: draft('ready') });
    expect(m.heading).toBe('Ready to send');
    expect(m.detail).toBe('Say “Send”, “Change it” or “Cancel”');
    // The microphone state stays separate from the review state.
    expect(m.state).toBe('Listening');
  });

  it('Sending: no tap action, and "Still sending" only after three seconds', () => {
    const early = at({ phase: 'thinking', send: entry('pending'), now: 10_000 + STILL_SENDING_MS - 1 });
    expect(early.heading).toBe('Sending to Maya Chen');
    expect(early.detail).toBeUndefined();
    expect(early.live).toBe(false);
    expect(early.action).toBe('Waiting for Gmail');
    const late = at({ phase: 'thinking', send: entry('pending'), now: 10_000 + STILL_SENDING_MS });
    expect(late.detail).toBe('Still sending');
  });

  it('Sent: a receipt above, the conversation carries on below', () => {
    const m = at({ phase: 'listening', micReady: true, send: entry('accepted') });
    expect(m.tone).toBe('receipt');
    expect([m.heading, m.detail]).toEqual(['Sent', 'To Maya Chen']);
    expect(m.state).toBe('Listening');
  });

  it('the receipt goes once the user moves on', () => {
    expect(at({ send: entry('accepted', { acknowledged: true }) }).tone).toBe('paper');
  });

  it('Unknown: comes from the brain, survives phase changes, offers options, never success', () => {
    const task = { ...draft('review', { duplicateRisk: true }), unresolvedSend: true };
    for (const phase of ['idle', 'listening', 'speaking', 'thinking'] as const) {
      const m = at({ phase, task, send: entry('unknown'), micReady: true, line: 'x' });
      expect(m.heading).toBe('Send unconfirmed');
      expect(m.detail).toBe('Say “Check sent” or “Read it back”');
      expect(m.tone).toBe('paper');
      expect(m.options).toBe(true);
    }
    // After a restart there is no event, only the brain's record.
    expect(at({ task: { ...NO_TASK, unresolvedSend: true } }).heading).toBe('Send unconfirmed');
    expect(at({ task: { ...NO_TASK, unresolvedSend: true } }).detail).toBe('Say “Check sent”');
  });

  it('a Sent-folder heuristic can never produce a receipt', () => {
    // Unresolved in the brain, and no accepted event: never "Sent".
    const m = at({ task: { ...NO_TASK, unresolvedSend: true }, send: entry('unknown', { acknowledged: true }) });
    expect(m.heading).not.toBe('Sent');
    expect(m.tone).toBe('paper');
  });

  it('Rejected: says the draft is still here only when it is', () => {
    const kept = at({ phase: 'listening', micReady: true, task: draft('review'), send: entry('rejected') });
    expect([kept.heading, kept.detail]).toEqual(['Not sent', 'Your draft is still here']);
    const gone = at({ send: entry('rejected', { draftKept: false }) });
    expect(gone.heading).toBe('Not sent');
    expect(gone.detail).toBeUndefined();
  });

  it('never claims more than Gmail acceptance', () => {
    const words = JSON.stringify(at({ send: entry('accepted') }));
    expect(words).not.toMatch(/deliver|received|arrived/i);
  });
});

describe('caption pages', () => {
  const chunk = 'The side door is locked. Meet me at the front desk at four. Thanks.';
  it('follow the words iOS has started', () => {
    expect(currentSentence(chunk, 0)).toBe('The side door is locked.');
    expect(currentSentence(chunk, 5)).toBe('The side door is locked.');
    expect(currentSentence(chunk, 6)).toBe('Meet me at the front desk at four.');
    expect(currentSentence(chunk, 14)).toBe('Thanks.');
  });
  it('hold the last complete sentence past the end', () => {
    expect(currentSentence(chunk, 99)).toBe('Thanks.');
  });
  it('a single sentence is shown whole', () => {
    expect(currentSentence('Sent to Maya Chen.', 3)).toBe('Sent to Maya Chen.');
  });
});
