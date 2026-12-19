import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

async function say(a: Assistant, ...lines: string[]) {
  let last = { say: '' } as Awaited<ReturnType<Assistant['handle']>>;
  for (const line of lines) last = await a.handle(line);
  return last;
}

describe('reading email', () => {
  it('lists unread email with senders, subjects and times', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    const turn = await new Assistant(deps).handle('list my email');
    expect(turn.say).toBe(
      'You have 3 unread emails. 1, Sarah Jones: Coffee Thursday?, 2 hours ago. 2, Alex Lee: Budget, 5 hours ago. 3, Mom: Dinner, yesterday. Want me to read the first one? Or say a number.',
    );
  });

  it('says when the inbox is empty', async () => {
    const { deps } = makeDeps({ emails: [] });
    expect((await new Assistant(deps).handle('any new emails')).say).toBe("You're all caught up. No unread email.");
  });

  it('reads the first one on "yes", marks it read, then moves on with "next"', async () => {
    const { deps, mail } = makeDeps({ emails: INBOX });
    const a = new Assistant(deps);
    await a.handle('list my email');
    const first = await a.handle('yes');
    expect(first.say).toMatch(/^From Sarah Jones, 2 hours ago\. Subject: Coffee Thursday\?\. Want to grab coffee Thursday at 3\?/);
    expect(mail.actions).toContain('read:a');
    const second = await a.handle('next');
    expect(second.say).toMatch(/^From Alex Lee, 5 hours ago\. Subject: Budget\. Approved\. Ship it\./);
    const third = await a.handle('next');
    expect(third.say).toMatch(/^From Mom/);
    expect((await a.handle('next')).say).toBe('That was the last unread email.');
    expect((await a.handle('go back')).say).toMatch(/^From Alex Lee/);
  });

  it('opens by number, even before the list was read', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    expect((await new Assistant(deps).handle('number three')).say).toMatch(/^From Mom/);
  });

  it('refuses numbers past the end of the list', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    const a = new Assistant(deps);
    await a.handle('check my email');
    expect((await a.handle('number 7')).say).toBe('There are only 3 in the list.');
  });

  it('pages long lists five at a time', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, from: `Person ${i} <p${i}@x.com>`, subject: `Subject ${i}`, body: 'x', minutesAgo: 10 + i }));
    const { deps } = makeDeps({ emails: many });
    const a = new Assistant(deps);
    const first = await a.handle('list my email');
    expect(first.say).toMatch(/^You have 12 unread emails\. 1, Person 0/);
    expect(first.say).toMatch(/5, Person 4: Subject 4, 14 minutes ago\. Want me to read the first one\? Or say a number, or "more" for the next 5\.$/);
    const second = await a.handle('more');
    expect(second.say).toMatch(/^6, Person 5.*10, Person 9.*Say a number to hear one, or "more" for the next 2\.$/);
    const third = await a.handle('more');
    expect(third.say).toMatch(/^11, Person 10.*12, Person 11.*Say a number to hear one\.$/);
    expect((await a.handle('number 12')).say).toMatch(/^From Person 11/);
  });

  it('splits a very long email into parts and continues on "yes"', async () => {
    const long = Array.from({ length: 80 }, (_, i) => `This is sentence number ${i} of a long newsletter.`).join(' ');
    const { deps } = makeDeps({ emails: [{ id: 'n', from: 'News <news@x.com>', subject: 'Weekly', body: long, minutesAgo: 5 }] });
    const a = new Assistant(deps);
    const part1 = await a.handle('read my latest email');
    expect(part1.say).toMatch(/Want me to keep going\?$/);
    expect(part1.say.length).toBeLessThan(2900);
    const part2 = await a.handle('yes');
    expect(part2.say).not.toMatch(/^From News/);
    expect(part2.say).toMatch(/sentence number 79/);
  });

  it('finds emails by topic and lists them when there are several', async () => {
    const emails = [
      ...INBOX,
      { id: 'd', from: 'Sarah Jones <sarah@example.com>', subject: 'Dinner Friday', body: 'Dinner at 8?', minutesAgo: 60 * 50, unread: false },
    ];
    const { deps } = makeDeps({ emails });
    const a = new Assistant(deps);
    const found = await a.handle('find emails about dinner');
    expect(found.say).toBe("I found 2 emails about dinner, newest first. 1, Mom: Dinner, yesterday. 2, Sarah Jones: Dinner Friday, on Friday. Want me to read the first one? Or say a number.");
    expect((await a.handle('number two')).say).toMatch(/^From Sarah Jones, on Friday\. Subject: Dinner Friday\. Dinner at 8\?/);
    expect((await a.handle('next')).say).toBe('That was the last one I found.');
    expect((await a.handle('emails from sarah about dinner')).say).toMatch(/^From Sarah Jones, on Friday\. Subject: Dinner Friday/);
    expect((await a.handle('find the email about the lease')).say).toBe("I couldn't find any email about lease.");
  });

  it('reads the latest from a named sender', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    expect((await new Assistant(deps).handle('read the email from mom')).say).toMatch(/^From Mom/);
    expect((await new Assistant(deps).handle('anything from zelda')).say).toBe("I couldn't find any email from zelda.");
  });

  it('archives, trashes and undoes', async () => {
    const { deps, mail } = makeDeps({ emails: INBOX });
    const a = new Assistant(deps);
    await say(a, 'check my email', 'number one');
    expect((await a.handle('archive it')).say).toBe('Archived. Want to hear the next one? Say undo if that was a mistake.');
    expect((await a.handle('undo')).say).toBe("Okay, it's back in your inbox.");
    expect(mail.actions).toEqual(['read:a', 'archive:t-a', 'unarchive:t-a']);
    expect((await a.handle('yes')).say).toMatch(/^Okay|^What would/);
  });

  it('explains when an old sign-in cannot modify the inbox', async () => {
    const { deps, mail } = makeDeps({ emails: INBOX, canModify: false });
    const a = new Assistant(deps);
    await say(a, 'number one');
    expect((await a.handle('delete this')).say).toMatch(/permission/);
    expect(mail.actions).toEqual([]);
  });
});

describe('when a send fails', () => {
  const sarah = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };

  it('admits it cannot tell whether the email went out if the connection dropped mid-send', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'hello');
    mail.failSendOnce(new GmailError('network', 0, 'sending'));
    expect((await a.handle('send')).say).toBe(
      "The connection dropped while I was sending, so I can't tell if it went out. I've kept your draft. Say \"send\" to send it again, or \"cancel\".",
    );
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it('ends for sign-in when access is lost, and offers the draft again afterwards', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'hello');
    mail.failSendOnce(new GmailError('signed_out', 0));
    const turn = await a.handle('send');
    expect(turn.then).toBe('end');
    expect(turn.say).toMatch(/lost access.*kept your draft/);
    expect(a.opener().say).toMatch(/^You have a draft to Sarah Jones/);
  });
});

describe('writing email', () => {
  const sarah = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };

  it('drafts, reads back, and sends only on an explicit "send"', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    const draft = await a.handle('email sarah');
    expect(draft).toEqual({ say: 'An email to Sarah Jones. What should it say?', listen: 'dictation' });
    const readback = await a.handle("um I'm running late");
    expect(readback.say).toBe("To Sarah Jones. Subject: Drafted subject. Polished: um I'm running late Send it, change it, or cancel?");
    // "send it tomorrow" is not "send".
    await a.handle('send it tomorrow');
    expect(mail.sent).toHaveLength(0);
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent[0].msg).toMatchObject({ to: 'sarah@example.com', subject: 'Drafted subject', body: "Polished: um I'm running late" });
  });

  it('remembers the contact for next time', async () => {
    const { deps, contacts } = makeDeps({ people: { sarah: [sarah] } });
    await new Assistant(deps).handle('email sarah');
    expect(contacts.remembered.sarah).toEqual(sarah);
  });

  it('picks a clear favourite without asking', async () => {
    const rare = { name: 'Sarah Lee', email: 'slee@acme.com', score: 1 };
    const { deps } = makeDeps({ people: { sarah: [sarah, rare] } });
    expect((await new Assistant(deps).handle('email sarah')).say).toBe('An email to Sarah Jones. What should it say?');
  });

  it('asks which person when the name is ambiguous', async () => {
    const work = { name: 'Sarah Lee', email: 'slee@acme.com', score: 6 };
    const { deps, mail } = makeDeps({ people: { sarah: [sarah, work] } });
    const a = new Assistant(deps);
    expect((await a.handle('email sarah')).say).toBe('I found 2 people called sarah. 1, Sarah Jones, at example. 2, Sarah Lee, at acme. Which one?');
    expect((await a.handle('the second one')).say).toBe('An email to Sarah Lee. What should it say?');
    await say(a, 'lunch is moved to noon', 'send');
    expect(mail.sent[0].msg.to).toBe('slee@acme.com');
  });

  it('asks for a name that matches nobody again', async () => {
    const { deps } = makeDeps({ people: {} });
    const a = new Assistant(deps);
    expect((await a.handle('email zelda')).say).toMatch(/^I couldn't find anyone called zelda/);
    expect((await a.handle('zelda@castle.org')).say).toBe('An email to zelda@castle.org. What should it say?');
  });

  it('understands spoken email addresses', async () => {
    const { deps } = makeDeps();
    const a = new Assistant(deps);
    await a.handle('write an email');
    expect((await a.handle('bob dot smith at gmail dot com')).say).toBe('An email to bob.smith@gmail.com. What should it say?');
  });

  it('applies spoken edits, and the AI can never send on its own', async () => {
    const { deps, mail } = makeDeps({
      people: { sarah: [sarah] },
      ai: { decideOnDraft: async (text) => (/shorter/.test(text) ? { kind: 'revise', instruction: 'make it shorter' } : { kind: 'send' }) },
    });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'running late');
    const revised = await a.handle('can you make it shorter');
    expect(revised.say).toMatch(/^Okay, here's the new version\. To Sarah Jones\. .*\[make it shorter\] Send it, change it, or cancel\?$/);
    // The fake AI says "send" to anything, but there's no affirmative word here.
    expect((await a.handle('the thing about lunch')).say).toMatch(/Just to be sure/);
    expect(mail.sent).toHaveLength(0);
    await a.handle('yep go ahead');
    expect(mail.sent).toHaveLength(1);
  });

  it('keeps the draft when sending fails', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'running late');
    mail.failSendOnce();
    expect((await a.handle('send')).say).toMatch(/Your draft is safe\. Say "send" to try again/);
    expect((await a.handle('send')).say).toBe('Sent to Sarah Jones.');
    expect(mail.sent).toHaveLength(1);
  });

  it('cancels at any step', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'running late');
    expect((await a.handle('cancel')).say).toBe(`Okay, I've thrown that draft away. Say "undo" if that was a mistake. What next?`);
    expect((await a.handle('send')).say).not.toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(0);
  });

  it('keeps the wording history when Gmail refuses a send', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'running late', 'make it shorter');
    mail.failSendOnce();
    expect((await a.handle('send')).say).toContain('Your draft is safe');
    expect((await a.handle('go back')).say).toContain('Polished: running late ');
    expect(mail.sent).toHaveLength(0);
  });

  it('replies in-thread to the open email, using Reply-To', async () => {
    const emails = [{ ...INBOX[0], replyTo: 'Sarah <sarah.personal@example.com>' }];
    const { deps, mail } = makeDeps({ emails });
    const a = new Assistant(deps);
    await say(a, 'check my email', 'yes');
    expect((await a.handle('reply')).say).toBe('Replying to Sarah. What would you like to say?');
    expect((await a.handle('sounds great')).say).toBe('Your reply to Sarah says: Polished: sounds great Send it, change it, or cancel?');
    await a.handle('send');
    expect(mail.sent[0]).toEqual({
      msg: { to: 'sarah.personal@example.com', subject: 'Re: Coffee Thursday?', body: 'Polished: sounds great', inReplyTo: '<a@mail.example.com>', references: '' },
      threadId: 't-a',
    });
  });

  it('replies with the message in one go', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    const a = new Assistant(deps);
    await say(a, 'number one');
    expect((await a.handle('reply saying yes thursday works')).say).toBe('Your reply to Sarah Jones says: Polished: yes thursday works Send it, change it, or cancel?');
  });

  it('routes free-form requests through the AI', async () => {
    const interpret = jest.fn(async () => ({ command: { kind: 'compose' as const, to: 'sarah', body: "I'll be there at six" } }));
    const { deps } = makeDeps({ people: { sarah: [sarah] }, ai: { interpret } });
    const turn = await new Assistant(deps).handle('shoot sarah a note telling her I will be there at six');
    expect(interpret).toHaveBeenCalled();
    expect(turn.say).toBe("To Sarah Jones. Subject: Drafted subject. Polished: I'll be there at six Send it, change it, or cancel?");
  });

  it('keeps working on plain commands when the AI is offline', async () => {
    const { deps } = makeDeps({ emails: INBOX });
    expect((await new Assistant(deps).handle('check my email')).say).toMatch(/^You have 3/);
  });

  it('offers to resume a draft left mid-way', async () => {
    const { deps } = makeDeps({ people: { sarah: [sarah] } });
    const a = new Assistant(deps);
    await say(a, 'email sarah', 'running late');
    expect((await a.handle('goodbye')).then).toBe('end');
    expect(a.opener().say).toMatch(/^You have a draft to Sarah Jones\. To Sarah Jones/);
  });
});

describe('account + settings', () => {
  it('needs a yes before deleting data', async () => {
    const { deps, account } = makeDeps();
    const a = new Assistant(deps);
    expect((await a.handle('delete my data')).say).toMatch(/Should I go ahead\?$/);
    expect((await a.handle('no')).say).toBe('Okay, nothing was deleted. What next?');
    expect(account.wiped).toBe(false);
    await a.handle('delete my data');
    const yes = await a.handle('yes');
    expect(yes.then).toBe('end');
    await yes.after?.();
    expect(account.wiped).toBe(true);
  });

  it('signs out after speaking', async () => {
    const { deps, account } = makeDeps();
    const turn = await new Assistant(deps).handle('sign out');
    expect(account.signedOut).toBe(false);
    await turn.after?.();
    expect(account.signedOut).toBe(true);
  });

  it('changes speed and repeats', async () => {
    const { deps } = makeDeps();
    const a = new Assistant(deps);
    expect((await a.handle('faster')).say).toBe('Okay, is this better?');
    expect((await a.handle('say that again')).say).toBe('Okay, is this better?');
  });
});
