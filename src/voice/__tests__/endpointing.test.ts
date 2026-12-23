import { adaptivePauseThreshold, HESITATION_COMMAND_PAUSE_MS } from '../endpointing';

// Someone finding their words. Cutting them off here sends half a sentence on.
describe('a command that is plainly not finished yet', () => {
  it.each([
    'erm', 'um can you erm', 'uh let me see', 'let me see', 'let me just', 'give me a second', 'just a minute',
    'one sec', 'bear with me', 'the thing is', 'I mean', 'I was wondering', 'so anyway',
  ])('"%s" gets thinking time', (said) => {
    expect(adaptivePauseThreshold('command', said).pauseMs).toBeGreaterThanOrEqual(HESITATION_COMMAND_PAUSE_MS);
  });

  it.each(['check my email', 'next', 'read the first one', "who's it from", 'archive that', 'the second one'])('"%s" is still taken promptly', (said) => {
    expect(adaptivePauseThreshold('command', said).pauseMs).toBeLessThanOrEqual(3000);
  });
});
