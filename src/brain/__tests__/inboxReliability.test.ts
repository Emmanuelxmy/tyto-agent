import type { SpeakOutcome } from '../../voice/speaker';
import { Assistant } from '../assistant';
import { FakeEmail, INBOX, makeDeps } from './fakes';

describe('inbox reliability: post-playback read marking & resume', () => {
  it.each(['stopped', 'cancelled', 'timeout', 'uncertain', 'failed'] as SpeakOutcome[])(
    'leaves an email unread when playback ends with "%s" and marks read only after "done"',
    async (badOutcome) => {
      const { deps, mail } = makeDeps({ emails: INBOX });
      const a = new Assistant(deps);

      await a.handle('check my email');
      const turn = await a.handle('yes');
      // Never marked read on fetch:
      expect(mail.actions).not.toContain('read:a');

      // Incomplete or uncertain playback must leave unread:
      turn.onSpoken?.(badOutcome);
      expect(mail.actions).not.toContain('read:a');

      // Resuming with "continue" replays the interrupted message, and "done" marks read:
      const resumed = await a.handle('continue');
      expect(resumed.say).toMatch(/^From Sarah Jones/);
      expect(mail.actions).not.toContain('read:a');
      resumed.onSpoken?.('done');
      expect(mail.actions).toContain('read:a');
    },
  );

  it('keeps a multi-part email unread until the final part completes, and resumes at the interrupted part', async () => {
    const longBody = Array.from({ length: 80 }, (_, i) => `This is sentence number ${i} of a long newsletter.`).join(' ');
    const { deps, mail } = makeDeps({
      emails: [{ id: 'long1', from: 'News <news@example.com>', subject: 'Weekly', body: longBody, minutesAgo: 5 }],
    });
    const a = new Assistant(deps);

    const part1 = await a.handle('read my latest email');
    expect(part1.say).toMatch(/Want me to keep going\?$/);
    part1.onSpoken?.('done');
    // Part 1 done is NOT the end of the email -> still unread!
    expect(mail.actions).not.toContain('read:long1');

    // Part 2 is interrupted mid-way -> still unread!
    const part2 = await a.handle('yes');
    expect(part2.say).toMatch(/sentence number 79/);
    part2.onSpoken?.('stopped');
    expect(mail.actions).not.toContain('read:long1');

    // Returning in a new session offers to pick up where we left off without losing position:
    expect(a.opener().say).toMatch(/You were reading an email from News.*continue/i);
    const resumedPart2 = await a.handle('yes');
    expect(resumedPart2.say).not.toMatch(/^From News/);
    expect(resumedPart2.say).toMatch(/sentence number 79/);
    resumedPart2.onSpoken?.('done');
    expect(mail.actions).toContain('read:long1');
  });

  it('marks an email read on explicit user instruction', async () => {
    const { deps, mail } = makeDeps({ emails: INBOX });
    const a = new Assistant(deps);

    const turn = await a.handle('read my latest email');
    turn.onSpoken?.('stopped');
    expect(mail.actions).not.toContain('read:a');

    const marked = await a.handle('mark as read');
    expect(marked.say).toBe('Marked as read.');
    expect(mail.actions).toContain('read:a');
  });
});

describe('inbox reliability: partial category failures & unreadable emails', () => {
  const bill: FakeEmail = {
    id: 'u1',
    tab: 'updates',
    from: 'City Power <bills@power.com>',
    subject: 'Your bill is ready',
    body: 'Amount due is 40 dollars.',
    minutesAgo: 20,
  };

  it('never reports "all caught up" when one category fails to load', async () => {
    const { deps, mail } = makeDeps({ emails: [] });
    mail.breakTab('promotions');

    const res = await new Assistant(deps).handle('check my email');
    expect(res.say).not.toMatch(/all caught up/i);
    expect(res.say).toMatch(/couldn't check Promotions/i);
  });

  it('reports available categories and names the failed category when partially unavailable', async () => {
    const { deps, mail } = makeDeps({ emails: [bill] });
    mail.breakTab('promotions');

    const res = await new Assistant(deps).handle('check my email');
    expect(res.say).toContain('1 unread email in Updates');
    expect(res.say).toContain("couldn't check Promotions");
  });

  it('lists main inbox mail and announces any single failed tab', async () => {
    const { deps, mail } = makeDeps({ emails: [INBOX[0]] });
    mail.breakTab('forums');

    const res = await new Assistant(deps).handle('list my email');
    expect(res.say).toMatch(/^You have one unread email in your main inbox\. 1, Sarah Jones/);
    expect(res.say).toContain("couldn't check Forums");
  });

  it('handles empty and attachment-only emails honestly and leaves them unread', async () => {
    const emptyMsg: FakeEmail = {
      id: 'empty1',
      from: 'Photos <photos@example.com>',
      subject: 'Trip pictures',
      body: '',
      minutesAgo: 10,
    };
    const attachOnly: FakeEmail = {
      id: 'att1',
      from: 'School <teacher@school.edu>',
      subject: 'Assignment PDF',
      body: '   ',
      attachments: ['assignment.pdf'],
      minutesAgo: 15,
    };
    const textWithAttach: FakeEmail = {
      id: 'both1',
      from: 'Doctor <clinic@example.org>',
      subject: 'Lab notes',
      body: 'Everything looks normal.',
      attachments: ['results.pdf'],
      minutesAgo: 25,
    };

    const { deps, mail } = makeDeps({ emails: [emptyMsg, attachOnly, textWithAttach] });
    const a = new Assistant(deps);
    await a.handle('check my email');

    const t1 = await a.handle('number one');
    expect(t1.say).toMatch(/no readable text.*left it unread/i);
    t1.onSpoken?.('done');
    expect(mail.actions).not.toContain('read:empty1');

    const t2 = await a.handle('number two');
    expect(t2.say).toMatch(/no readable text.*an attachment \(assignment dot pdf\).*can't read yet.*left it unread/i);
    t2.onSpoken?.('done');
    expect(mail.actions).not.toContain('read:att1');

    const t3 = await a.handle('number three');
    expect(t3.say).toContain('Everything looks normal.');
    expect(t3.say).toMatch(/also has an attachment, which I can't read yet/i);
    t3.onSpoken?.('done');
    expect(mail.actions).toContain('read:both1');
  });
});
