import { Assistant } from '../assistant';
import { Composer } from '../compose';
import { parseSavedDraft } from '../draftStore';
import { INBOX, makeDeps } from './fakes';

const pass = (c: Composer, account = 'me') => parseSavedDraft(JSON.stringify({ accountId: account, saved: c.save() }), account)!;

it('starting over and going back still has the words they first said', async () => {
  // A bad write-up lost their words; "use my original words" is the way back.
  const { deps } = makeDeps({ emails: INBOX, ai: { draftEmail: async () => ({ subject: '', body: 'Okay then, see you.' }) } });
  const a = new Assistant(deps);
  await a.handle('reply to sarah');
  await a.handle('I will bring the goblet');
  await a.handle('start over');
  expect((await a.handle('go back')).say).toMatch(/see you/);
  expect((await a.handle('use my original words')).say).toMatch(/goblet/);
});

it('after a restart, a draft still knows the same words may have gone under another subject', async () => {
  const { deps } = makeDeps({ emails: INBOX });
  const c = (new Assistant(deps) as any).composer as Composer;
  const ids = { clientMessageId: '<x@tyto.app>', sendAttemptId: 'x' };
  c.restore({ to: 'owen@example.com', toName: 'Owen', subject: 'A quick note', body: 'I will bring the kettle.', reply: null }, { ambiguous: true, identifiers: ids });
  (c as any).draft.subject = 'Kettle'; // changed since the attempt, the words the same
  expect(c.sameMessage).toBe(true);
  const next = (new Assistant(deps) as any).composer as Composer;
  next.load(pass(c));
  expect(next.sameMessage).toBe(true);
  expect(next.earlierAttempt).toEqual(ids);
  (next as any).draft.body = 'I cannot come.';
  expect(next.sameMessage).toBe(false);
});
