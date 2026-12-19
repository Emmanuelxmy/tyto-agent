// Where the conversational features meet the send safeguards and pausing.
import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import type { SavedDraft } from '../compose';
import { INBOX, makeDeps } from './fakes';

const sarah = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };
// Says each line and lets Tyto finish speaking.
async function go(a: Assistant, ...lines: string[]) {
  let last = '';
  for (const l of lines) { const t = await a.handle(l); last = t.say; t.onSpoken?.('done'); }
  return last;
}
const setup = () => { const made = makeDeps({ emails: INBOX, people: { sarah: [sarah] } }); return { ...made, a: new Assistant(made.deps) }; };
const draft = ['list my email', 'yes', 'reply', 'see you there'];

describe('a draft that has been somewhere else must be read out again', () => {
  it.each([
    ['set aside', ['check my email', 'back to my draft']],
    ['cancelled and brought back', ['cancel', 'undo']],
    ['put back to earlier wording', ['make it shorter', 'go back']],
    ['pointed at another email', ['reply to alex instead']],
    ['left unchanged after all', ['change it', 'never mind']],
  ])('%s', async (_how, lines) => {
    const { a, mail } = setup();
    await go(a, ...draft, ...lines.slice(0, -1));
    const back = await a.handle(lines[lines.length - 1]);
    expect(back.say).toMatch(/Your reply to .*Send it, or change it\?/);
    back.onSpoken?.('stopped'); // not heard to the end
    expect((await a.handle('send')).say).not.toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(0);
    expect(await go(a, 'read it back', 'send')).toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(1);
  });

  it('also after asking about the email being answered', async () => {
    const { a, mail } = setup();
    await go(a, ...draft);
    expect(await go(a, 'what did she say again')).toMatch(/coffee Thursday/i);
    expect(await go(a, 'send')).not.toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(0);
  });
});

it('the duplicate warning survives cancel and undo, and being set aside', async () => {
  for (const lines of [['cancel', 'undo'], ['check my email', 'back to my draft']]) {
    const { a, mail } = setup();
    await go(a, ...draft);
    mail.failSendOnce(new GmailError('network', 0));
    await go(a, 'send');
    expect(await go(a, ...lines)).toMatch(/may already have sent/);
    expect(await go(a, 'send')).toMatch(/could send a duplicate/);
    expect(mail.sent).toHaveLength(0);
  }
});

it('a draft set aside is still kept on the phone', async () => {
  const made = makeDeps({ emails: INBOX });
  let stored: SavedDraft | null = null;
  made.deps.account.id = async () => 'one';
  made.deps.drafts = { get: async () => stored, set: async (_id, d) => { stored = d; }, clear: async () => { stored = null; } };
  const a = new Assistant(made.deps);
  await go(a, ...draft, 'check my email');
  await new Promise((r) => setTimeout(r, 5));
  expect(stored).toMatchObject({ step: 'confirm', draft: { to: 'sarah@example.com' } });
});

it('"message" after "change it" is an answer, not a request for mail', async () => {
  const { a } = setup();
  await go(a, ...draft, 'change it');
  expect(await go(a, 'message')).toBe('Say the new message.');
  expect(await go(a, 'running late')).toMatch(/^Okay\. Your reply to Sarah Jones\..*running late/i);
});

it('a pause drops a half-finished "which one?", so a later name cannot archive anything', async () => {
  const made = makeDeps({ emails: [INBOX[0], { ...INBOX[1], body: 'Can you send me the budget today?' }] });
  const a = new Assistant(made.deps);
  await go(a, "what's new");
  expect(await go(a, 'archive it')).toMatch(/^Sarah Jones or Alex Lee\?$/);
  a.onSessionEnd();
  a.opener(true);
  await go(a, 'alex');
  expect(made.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
});

it('a briefing never marks mail read, and an unheard short email stays unread', async () => {
  const { a, mail } = setup();
  await go(a, "what's new");
  expect(mail.actions).toEqual([]);
  const told = await a.handle('what did mom say');
  expect(told.say).toMatch(/Call me when you can/);
  told.onSpoken?.('stopped');
  expect(mail.actions).toEqual([]);
});

it('a briefing says which tabs it could not check', async () => {
  const made = makeDeps({ emails: INBOX });
  made.mail.breakTab('social');
  expect((await new Assistant(made.deps).handle("what's new")).say).toMatch(/I couldn't check Social right now\.$/);
});

it('resuming counts words from the email, not from what Tyto said before it', async () => {
  const body = 'The first door is locked. The second door is open. The third door is blue.';
  const made = makeDeps({ emails: [INBOX[0], { ...INBOX[1], id: 'doors', body }] });
  const a = new Assistant(made.deps);
  await go(a, ...draft);
  const turn = await a.handle('open the email from alex');
  expect(turn.say).toMatch(/^I'll keep your draft to Sarah Jones\. From Alex/);
  turn.onSpoken?.('stopped', turn.say.slice(0, turn.say.indexOf('door is open')).trim().split(/\s+/).length);
  expect((await a.handle('keep going')).say).toMatch(/^The second door is open\. The third/);
});
