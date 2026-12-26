// The Home button may mention a draft only when Home would really keep one.
import { Composer } from '../../brain/compose';
import { makeAi, makeContacts } from '../../brain/__tests__/fakes';
import { homeWords } from '../homeWords';
import { SCREEN } from '../../voice/screenWords';

const draft = (patch: any) => ({ kind: 'draft' as const, unresolvedSend: false, draft: { stage: 'review', ...patch } as any });

it('says nothing about a draft when there is none', () => {
  expect(homeWords({ kind: 'none', unresolvedSend: false })).toEqual({ hint: 'Returns to the home screen.', action: 'Home' });
  expect(homeWords({ kind: 'message', from: 'Maya', unresolvedSend: false }).action).toBe('Home');
});

it('mentions the draft Home would keep', () => {
  expect(homeWords(draft({ keeps: true }))).toEqual({ hint: SCREEN.homeHint.draft, action: 'Home, keeps your draft' });
});

it('promises no draft when there is only a name, but does keep what gets dictated', () => {
  expect(homeWords(draft({ stage: 'dictating', keeps: false }))).toEqual({ hint: SCREEN.homeHint.dictating, action: 'Home' });
  expect(homeWords(draft({ stage: 'recipient', keeps: false }))).toEqual({ hint: SCREEN.homeHint.plain, action: 'Home' });
});

it('does not claim to save an email that is on its way', () => {
  expect(homeWords(draft({ stage: 'sending', keeps: true }))).toEqual({ hint: SCREEN.homeHint.sending, action: 'Home' });
});

it('the draft knows whether Home would keep it', async () => {
  const contacts = makeContacts({ sam: [{ name: 'Sam Lee', email: 'sam@example.com', score: 1 }] });
  const c = new Composer(contacts.deps, makeAi());
  await c.start({ to: 'Sam' });
  expect(c.view()).toMatchObject({ stage: 'dictating', keeps: false });
  c.hold('see you Friday');
  expect(c.view()).toMatchObject({ keeps: true });
});
