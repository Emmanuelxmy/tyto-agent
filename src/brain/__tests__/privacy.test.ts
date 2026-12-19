import type { AiClient } from '../../ai/client';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

// Tyto's Google verification rests on one promise: Gmail data never leaves
// the phone. These walk through every feature that touches the AI and fail if
// a sender, address, subject or any piece of an email body is sent to it.

const SECRETS = [
  'Sarah', 'Jones', 'sarah@example.com', 'Coffee Thursday', 'grab coffee',
  'Alex', 'alex@work.com', 'Budget', 'Approved', 'Ship it',
  'Mom', 'mom@family.net', 'Dinner', 'Call me when you can',
  'Sarah Lee', 'slee@acme.com',
];

function recordingAi(log: string[]): Partial<AiClient> {
  const record = (...args: unknown[]) => log.push(JSON.stringify(args));
  return {
    interpret: async (...args) => { record(...args); return null; },
    decideOnDraft: async (...args) => { record(...args); return { kind: 'revise', instruction: 'make it warmer' }; },
    draftEmail: async (...args) => { record(...args); return { subject: 'Running late', body: "I'm running late." }; },
    reviseEmail: async (...args) => { record(...args); return { subject: 'Running late', body: "Sorry, I'm running late!" }; },
  };
}

function expectNoGmailData(log: string[]) {
  expect(log.length).toBeGreaterThan(0);
  for (const entry of log) {
    for (const secret of SECRETS) {
      expect({ entry, leaked: entry.toLowerCase().includes(secret.toLowerCase()) }).toEqual({ entry, leaked: false });
    }
  }
}

describe('privacy: nothing from Gmail goes to the AI', () => {
  it('while reading, replying, editing and composing', async () => {
    const log: string[] = [];
    const sarahs = [
      { name: 'Sarah Jones', email: 'sarah@example.com', score: 4 },
      { name: 'Sarah Lee', email: 'slee@acme.com', score: 4 },
    ];
    const { deps } = makeDeps({ emails: INBOX, ai: recordingAi(log), people: { sarah: sarahs } });
    const a = new Assistant(deps);

    await a.handle('check my email');
    await a.handle('yes');
    // Free-form sentences go to the AI with the email open.
    await a.handle('what was that about again');
    await a.handle('hmm interesting one');
    // Reply: dictation, edit instruction, confirm decision.
    await a.handle('reply');
    await a.handle("i'm running late");
    await a.handle('could you make it a bit warmer');
    await a.handle('cancel');
    // New email with a recipient picked from Gmail contacts.
    await a.handle('email sarah');
    await a.handle('the second one');
    await a.handle("i'm running late");
    await a.handle('hmm not sure about that');
    await a.handle('cancel');
    // Reply addressed by name while the list is loaded.
    await a.handle('number two');
    await a.handle('something about the next one');

    expectNoGmailData(log);
  });

  it('while asking about emails, clarifying, redirecting and setting drafts aside', async () => {
    const log: string[] = [];
    const { deps } = makeDeps({ emails: INBOX, ai: recordingAi(log) });
    const a = new Assistant(deps);
    for (const line of [
      "what's new", 'hmm tell me something about those', 'the second one', 'so what is all that about then',
      'when is it due', 'what did they mean', 'the other one', 'i wonder what that is about',
      'reply', "i'm running late", 'make it warmer', 'reply to that one instead', 'hmm is that alright',
      'check my email', 'that is interesting you know', 'back to my draft', 'could you make it softer', 'cancel',
      'read them all', 'well well well who knew',
    ]) await a.handle(line);
    expectNoGmailData(log);
  });
});
