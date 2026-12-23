// Someone who has never used Tyto says nothing twice. "Paused." alone leaves
// them not knowing that the microphone is off or that a tap brings it back.
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

it('tells a new person how to carry on when it pauses on silence', () => {
  const made = makeDeps({ emails: INBOX });
  const a = new Assistant({ ...made.deps, intro: { stage: () => 0, reached: () => {} } });
  a.opener();
  a.onSilence(1);
  const turn = a.onSilence(2);
  expect(turn.then).toBe('pause');
  expect(turn.say).toMatch(/^Paused\. .*[Tt]ap/);
});
