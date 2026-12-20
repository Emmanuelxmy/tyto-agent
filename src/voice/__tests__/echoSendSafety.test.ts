// Cutting Tyto's own echo off the front of what was heard must never turn
// "do not send it" into "send it".
import { EchoTracker } from '../echoFilter';

const SENDS = new Set(['send', 'send it', 'send now', 'send anyway', 'send it anyway', 'resend anyway', 'resend it anyway', 'send duplicate', 'send it again anyway']);
const DRAFTS = [
  'Your reply to Mom. I do not mind either way. Send it, or change it?',
  "To Alex. I'd rather not come, but please do not wait for me. Send it, or change it?",
  'To Sam. Please wait until Friday. I will never say no to you. Send it, or change it?',
];
const BEFORE = ['do not', 'please do not', "i'd rather not", 'rather not', 'never', 'i will never', 'please wait', 'until friday', 'no to you', 'or change it', 'wait for me'];

it.each([0, 300, 650, 800])('%d ms after the readback, nothing cut short becomes permission', (ms) => {
  for (const draft of DRAFTS) for (const before of BEFORE) for (const send of SENDS) {
    const t = new EchoTracker();
    t.markSpeechStart(draft);
    t.markSpeechEnd(draft, 1000);
    const heard = `${before} ${send}`;
    const { cleaned } = t.evaluate(heard, 1000 + ms);
    expect({ heard, allowed: SENDS.has(cleaned.toLowerCase()) }).toEqual({ heard, allowed: false });
  }
});

it('a plain "send it" after the readback still gets through', () => {
  const t = new EchoTracker();
  t.markSpeechStart(DRAFTS[0]);
  t.markSpeechEnd(DRAFTS[0], 1000);
  expect(t.evaluate('send it', 2200).cleaned).toBe('send it');
});
