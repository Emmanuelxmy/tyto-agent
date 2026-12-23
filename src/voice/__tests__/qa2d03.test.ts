import { adaptivePauseThreshold, COMPLETE_COMMAND_PAUSE_MS, LIKELY_FINISHED_PAUSE_MS } from '../endpointing';

// "Send it … to Alex instead", "send … but not yet". An email can't be called
// back, so the words that send one get the wait "yes send it" already has.
describe('the words that send are not hurried', () => {
  it.each(['send', 'send it', 'Send it.', 'send now', 'send anyway', 'yes send it'])('"%s" leaves room for a second thought', (said) => {
    expect(adaptivePauseThreshold('decision', said).pauseMs).toBeGreaterThanOrEqual(LIKELY_FINISHED_PAUSE_MS);
    expect(adaptivePauseThreshold('command', said).pauseMs).toBeGreaterThanOrEqual(LIKELY_FINISHED_PAUSE_MS);
  });
  it.each(['yes', 'next', 'stop', 'archive', 'check sent'])('"%s" is still quick', (said) => {
    expect(adaptivePauseThreshold('decision', said).pauseMs).toBe(COMPLETE_COMMAND_PAUSE_MS);
  });
});
