import { matchCommand } from '../commands';

// Everyday requests the phone can be certain of. Each used to cost an AI call,
// and was a dead end without a connection to it.
describe('plain requests settled on the phone', () => {
  it.each([
    ['read me the first one', { kind: 'open', index: 0 }],
    ['can you read me number two', { kind: 'open', index: 1 }],
    ['read it one more time', { kind: 'reread' }],
    ['read that once more', { kind: 'reread' }],
    ['what time did it come in', { kind: 'ask', aspect: 'who' }],
    ['what day was it sent', { kind: 'ask', aspect: 'who' }],
    ['read the list again', { kind: 'list_inbox' }],
    ['slow down a bit', { kind: 'slower' }],
    ['any mail today', { kind: 'check_inbox' }],
    ['did i get any mail today', { kind: 'check_inbox' }],
    ['what emails do i have', { kind: 'check_inbox' }],
  ])('%s', (said, command) => {
    expect(matchCommand(said)).toEqual(command);
  });

  // Still for someone who understands sentences: a time or thing inside the email.
  it.each(['what time did they say', 'what day is the meeting', 'what emails do i have from the bank about the car', 'read me the one about the boiler', 'slow down the payments'])('not claimed: "%s"', (said) => {
    const c = matchCommand(said);
    expect(['open', 'reread', 'slower', 'check_inbox']).not.toContain(c?.kind);
    expect(c).not.toEqual({ kind: 'ask', aspect: 'who' });
  });
});
