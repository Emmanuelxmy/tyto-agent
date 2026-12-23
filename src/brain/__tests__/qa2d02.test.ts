// Tyto is holding half a dictation (after a call, a tap or Help). Asking to
// hear it must read it, not add the question to the email.
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

it.each(['read it back', 'read that back to me'])('"%s" reads the held words and leaves them as they were', async (ask) => {
  const a = new Assistant(makeDeps({ emails: INBOX }).deps);
  await a.handle('reply to Sarah');
  a.onPartial('Thursday works for me');
  const back = await a.handle(ask);
  expect(back.say).toMatch(/Thursday works for me/);
  expect(back.say).not.toMatch(/read (?:it|that) back/i);
  const done = await a.handle("that's all");
  expect(done.say).toMatch(/Thursday works for me/);
  expect(done.say).not.toMatch(/read (?:it|that) back/i);
});
