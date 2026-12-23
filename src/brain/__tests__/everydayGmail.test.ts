import { Assistant } from '../assistant';
import { GmailError } from '../../gmail/api';
import { matchCommand } from '../commands';
import { parseSavedDraft } from '../draftStore';
import type { Turn } from '../types';
import { type FakeEmail, INBOX, makeDeps } from './fakes';

const GROUP: FakeEmail = {
  id: 'g', from: 'Sarah Jones <sarah@example.com>', to: 'Me <me@example.com>, Alex Lee <alex@work.com>', cc: 'Priya Shah <priya@work.com>',
  subject: 'Picnic', body: 'Can everyone do Saturday?', minutesAgo: 5,
};
const LONG = 'I can meet on Thursday at four by the main entrance. I will bring the lease papers and the spare keys with me. '
  + 'Your brother is welcome to come along if he wants to see the flat. Parking is easiest behind the library on the left.';

function rig(emails: FakeEmail[] = INBOX, opts: Parameters<typeof makeDeps>[0] = {}) {
  const d = makeDeps({ emails, ai: { draftEmail: async ({ dictation }) => ({ subject: 'S', body: dictation }) }, ...opts });
  d.deps.mail.myAddress = async () => 'me@example.com';
  const a = new Assistant(d.deps);
  const hear = async (t: Turn) => { t.onSpoken?.('done'); await t.after?.(); return t.say; };
  const say = async (text: string) => hear(await a.handle(text));
  return { ...d, a, say };
}
const changes = (r: ReturnType<typeof rig>) => r.mail.actions.filter((x) => !x.startsWith('read:'));

describe('going back to a reply after checking the original', () => {
  it.each(['what did her email say', 'what does the email say', "what did Sarah's email say", 'what did her message say again'])('"%s" is about the email being answered', async (q) => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply saying Thursday is fine');
    const answer = await r.say(q);
    expect(answer).toContain('coffee Thursday at 3');
    expect(answer).toMatch(/Your reply is still here, not sent\.$/);
    expect(r.a.view().draft?.body).toBe('Thursday is fine');
  });

  it('says where the reply was left once, not after every question', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply saying Thursday is fine');
    expect(await r.say('what did she say')).toMatch(/still here/);
    expect(await r.say('what did she say')).not.toMatch(/still here/);
  });

  it('never lets "send" through after other words without reading the draft again', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply saying Thursday is fine');
    await r.say('what did her email say');
    expect(await r.say('send it')).toContain('Thursday is fine');
    expect(r.mail.sent).toHaveLength(0);
    await r.say('send it');
    expect(r.mail.sent).toHaveLength(1);
  });

  it.each(['where was I', 'where were we', 'where did I get to', 'what was I writing'])('"%s" reads the draft back', async (q) => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply saying Thursday is fine');
    expect(await r.say(q)).toMatch(/Here's your draft\. .*Thursday is fine/);
  });

  it('reminds them of the words kept from before a pause', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply');
    r.a.onPartial('I would love to come but');
    const turn = await r.a.handle('read me the original email');
    expect(turn.say).toMatch(/So far you have: “I would love to come but”\. Carry on\.$/);
    expect(turn.listen).toBe('dictation');
  });
});

describe('a small correction in a long email', () => {
  it('says the corrected sentence first, then reads the whole draft', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say(`reply saying ${LONG}`);
    const said = await r.say('change four to five');
    expect(said).toMatch(/^Okay\. Now: “I can meet on Thursday at five by the main entrance\.” In full: Your reply to Sarah Jones\./);
    expect(said).toContain('Parking is easiest');
    await r.say('send it');
    expect(r.mail.sent[0].msg.body).toContain('Thursday at five');
  });

  it('adds nothing to a short one', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply saying I can meet at four');
    expect(await r.say('change four to five')).toMatch(/^Okay\. Your reply to/);
  });

  it('hearing only the corrected sentence is not enough to send', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say(`reply saying ${LONG}`);
    const turn = await r.a.handle('change four to five');
    turn.onSpoken?.('stopped', 14);
    expect(await r.say('send it')).toMatch(/hasn't gone/);
    expect(r.mail.sent).toHaveLength(0);
  });
});

describe('silence while dictating', () => {
  it('reopens the microphone without talking over them', async () => {
    const r = rig();
    await r.say('open the latest');
    await r.say('reply');
    expect(r.a.onSilence(1)).toMatchObject({ say: '', listen: 'dictation' });
  });
});

describe('filing by number and in groups', () => {
  it('archives the one with that number, and says whose', async () => {
    const r = rig();
    await r.say('list my email');
    expect(await r.say('archive number two')).toBe("Archived Alex Lee's email.");
    expect(changes(r)).toEqual(['archive:t-b']);
    await r.say('undo');
    expect(changes(r)).toEqual(['archive:t-b', 'unarchive:t-b']);
  });

  it('asks first about one it has not read out', async () => {
    const r = rig(Array.from({ length: 6 }, (_, i) => ({ ...INBOX[0], id: `n${i}`, from: `P${i} Smith <p${i}@example.com>` })));
    await r.say('list my email');
    expect(await r.say('archive number five')).toBe("Do you want me to archive P4 Smith's email?");
    expect(changes(r)).toEqual([]);
    await r.say('yes');
    expect(changes(r)).toEqual(['archive:t-n4']);
  });

  it('deleting by number is still asked about by name', async () => {
    const r = rig();
    await r.say('list my email');
    expect(await r.say('delete the second one')).toMatch(/Move Alex Lee's email.*trash\?/);
    expect(changes(r)).toEqual([]);
  });

  it('a number that is not there changes nothing', async () => {
    const r = rig();
    await r.say('list my email');
    expect(await r.say('archive number nine')).toMatch(/only 3/);
    expect(changes(r)).toEqual([]);
  });

  it.each([['archive the first two', ['t-a', 't-b'], 'Sarah Jones and Alex Lee'], ['archive numbers one and three', ['t-a', 't-c'], 'Sarah Jones and Mom'], ['archive all of them', ['t-a', 't-b', 't-c'], 'Sarah Jones, Alex Lee and Mom']])('"%s" names them, waits for a yes, and can be undone', async (words, ids, names) => {
    const r = rig();
    await r.say('list my email');
    expect(await r.say(words)).toBe(`Archive ${ids.length} emails, from ${names}?`);
    expect(changes(r)).toEqual([]);
    expect(await r.say('yes')).toBe(`Archived ${ids.length} emails. Say undo to put them back.`);
    expect(changes(r).sort()).toEqual(ids.map((t) => `archive:${t}`));
    await r.say('undo');
    expect(changes(r).filter((x) => x.startsWith('unarchive')).sort()).toEqual(ids.map((t) => `unarchive:${t}`));
  });

  it.each(['no', 'what did mom say', 'never mind'])('"%s" instead of yes changes nothing', async (words) => {
    const r = rig();
    await r.say('list my email');
    await r.say('archive all of them');
    await r.say(words);
    await r.say('yes');
    expect(changes(r)).toEqual([]);
  });

  it("the AI's reading of a yes is not a yes", async () => {
    const r = rig(INBOX, { ai: { interpret: async () => ({ command: { kind: 'yes' } }) } });
    await r.say('list my email');
    await r.say('archive all of them');
    expect(await r.say('hmm the thing with the stuff')).toMatch(/plain yes or no/);
    expect(changes(r)).toEqual([]);
  });

  it('only covers what has been read out, however many there are', async () => {
    const r = rig(Array.from({ length: 9 }, (_, i) => ({ ...INBOX[0], id: `n${i}`, from: `P${i} Smith <p${i}@example.com>` })));
    await r.say('list my email');
    expect(await r.say('archive all of them')).toBe('Archive 3 emails, from P0 Smith, P1 Smith and P2 Smith?');
  });

  it('archives everything from one sender, and nobody else', async () => {
    const shop = (id: string, from = 'Groupon <deals@groupon.com>') => ({ ...INBOX[0], id, from });
    const r = rig([shop('x'), shop('y'), shop('z', 'Groupon Fan <fan@example.com>'), ...INBOX]);
    r.deps.mail.search = async () => ['x', 'y', 'c'].map((id) => ({ id, threadId: `t-${id}` }));
    expect(await r.say('archive everything from groupon')).toBe('Archive 2 emails, from Groupon?');
    await r.say('yes');
    expect(changes(r).sort()).toEqual(['archive:t-x', 'archive:t-y']);
  });

  // Alex's was read and starred long before.
  const withLabels = (labels: Record<string, string[]>) => {
    const r = rig();
    const { summaries } = r.deps.mail;
    r.deps.mail.summaries = async (refs) => (await summaries(refs)).map((m) => ({ ...m, labels: labels[m.id] ?? ['INBOX', 'UNREAD'] }));
    return { ...r, a: new Assistant(r.deps) };
  };

  it('undo leaves alone the ones that were already that way', async () => {
    const r = withLabels({ b: ['INBOX', 'STARRED'] });
    for (const words of ['list my email', 'mark all of them as read', 'yes', 'undo']) await r.a.handle(words);
    expect(r.mail.actions.filter((x) => x.startsWith('unread:')).sort()).toEqual(['unread:a', 'unread:c']);
  });

  it('says so when it was already starred, and undo does not remove that star', async () => {
    const r = withLabels({ a: ['INBOX', 'STARRED'] });
    await r.a.handle('open the latest');
    expect((await r.a.handle('star it')).say).toBe("It's already starred.");
    await r.a.handle('undo');
    expect(changes(r as any)).toEqual([]);
  });

  it('leaves alone, and mentions, one it could not check', async () => {
    const r = rig();
    const { summaries } = r.deps.mail;
    let gone = false;
    r.deps.mail.summaries = async (refs) => (await summaries(refs)).filter((m) => !gone || m.id !== 'b');
    const a = new Assistant(r.deps);
    await a.handle('list my email');
    await a.handle('archive all of them');
    gone = true;
    expect((await a.handle('yes')).say).toMatch(/^Archived 2 of 3\. The other one hasn't changed\./);
    expect(changes(r).sort()).toEqual(['archive:t-a', 'archive:t-c']);
  });

  it('says exactly what worked when some fail', async () => {
    const r = rig();
    const archive = r.deps.mail.archive;
    r.deps.mail.archive = async (t) => { if (t === 't-b') throw new GmailError('rate', 429); return archive(t); };
    const a = new Assistant(r.deps);
    await a.handle('list my email');
    await a.handle('archive all of them');
    expect((await a.handle('yes')).say).toMatch(/^Archived 2 of 3\. The other one hasn't changed\./);
    await a.handle('undo');
    expect(changes(r).filter((x) => x.startsWith('unarchive')).sort()).toEqual(['unarchive:t-a', 'unarchive:t-c']);
  });

  it('bins several by number or list after naming them, without opening, and undo brings them back', async () => {
    const r = rig();
    await r.say('list my email');
    const ask = await r.a.handle('delete numbers one and three');
    expect(ask.say).toBe('Move 2 emails, from Sarah Jones and Mom to the trash?');
    expect(ask.allowVoiceBargeIn).toBe(false);
    expect(changes(r)).toEqual([]);
    expect(r.mail.actions.filter((x) => x.startsWith('read:'))).toEqual([]);

    expect(await r.say('yes')).toBe('Moved 2 emails to the trash. Say undo to put them back.');
    expect(changes(r).sort()).toEqual(['trash:t-a', 'trash:t-c']);

    expect(await r.say('undo')).toBe("They're out of the trash and back in your inbox.");
    expect(changes(r).filter((x) => x.startsWith('untrash')).sort()).toEqual(['untrash:t-a', 'untrash:t-c']);
  });

  it('bins the first N after naming them, and still refuses unbounded inbox wipes', async () => {
    const r = rig();
    await r.say('list my email');
    expect(await r.say('delete the first two')).toBe('Move 2 emails, from Sarah Jones and Alex Lee to the trash?');
    expect(changes(r)).toEqual([]);
    expect(await r.say('no')).toMatch(/left them|okay/i);
    expect(changes(r)).toEqual([]);
    expect(await r.say('delete all my emails')).toMatch(/whole inbox/i);
    expect(changes(r)).toEqual([]);
  });
});

describe('unread and stars', () => {
  it('marks as unread, and hearing it end does not mark it read again', async () => {
    const r = rig();
    await r.say('open the latest');
    expect(await r.say('mark it as unread')).toBe('Marked as unread.');
    await r.say('read it again');
    expect(r.mail.actions.filter((x) => /read:/.test(x))).toEqual(['read:a', 'unread:a']);
  });

  it('stars, and undo takes back the star rather than an earlier archive', async () => {
    const r = rig();
    await r.say('list my email');
    await r.say('archive number two');
    await r.say('open number one');
    expect(await r.say('star it')).toBe('Starred.');
    await r.say('undo');
    expect(changes(r)).toEqual(['archive:t-b', 'star:a', 'unstar:a']);
  });

  it('reads out starred email', async () => {
    const r = rig();
    const asked: string[] = [];
    r.deps.mail.search = async (q) => { asked.push(q); return [{ id: 'b', threadId: 't-b' }]; };
    expect(await r.say('read my starred emails')).toMatch(/^You have one starred email\. 1, Alex Lee/);
    expect(asked).toEqual(['is:starred']);
  });
});

describe('replying to everyone', () => {
  it('names everyone before it can be sent, and copies them', async () => {
    const r = rig([GROUP]);
    await r.say('open the latest');
    expect(await r.say('reply all saying Saturday works')).toMatch(/^Your reply to Sarah Jones, with Alex Lee and Priya Shah copied\. Saturday works/);
    expect(await r.say('send it')).toBe('Sent your reply to Sarah Jones and 2 others.');
    expect(r.mail.sent[0].msg).toMatchObject({ to: 'sarah@example.com', cc: ['alex@work.com', 'priya@work.com'] });
  });

  it('a plain reply goes to the sender only, and says so when others were on it', async () => {
    const r = rig([GROUP]);
    await r.say('open the latest');
    expect(await r.say('reply')).toBe('Replying to just Sarah Jones. Go ahead.');
    await r.say('Saturday works');
    await r.say('send it');
    expect(r.mail.sent[0].msg.cc).toBeUndefined();
  });

  it.each(['reply to everyone', 'send it to everyone', 'copy everyone in'])('"%s" can be decided after the reply is written', async (words) => {
    const r = rig([GROUP]);
    await r.say('open the latest');
    await r.say('reply saying Saturday works');
    expect(await r.say(words)).toMatch(/with Alex Lee and Priya Shah copied\. Saturday works/);
    expect(r.mail.sent).toHaveLength(0);
    expect(await r.say('just Sarah')).toMatch(/Your reply to Sarah Jones\. Saturday works/);
    await r.say('send it');
    expect(r.mail.sent[0].msg.cc).toBeUndefined();
  });

  it('if finding everyone fails, "send" does not quietly go to one person', async () => {
    const r = rig([GROUP]);
    const a = new Assistant({ ...r.deps, mail: { ...r.deps.mail, myAddress: async () => { throw new GmailError('network', 0); } } });
    await a.handle('open the latest');
    (await a.handle('reply saying Saturday works')).onSpoken?.('done');
    expect((await a.handle('reply to everyone')).say).toMatch(/can't reach Gmail/);
    expect((await a.handle('send it')).say).toMatch(/Your reply to Sarah Jones/);
    expect(r.mail.sent).toHaveLength(0);
  });

  it('cut off before the last name, "send" does not count', async () => {
    const r = rig([GROUP]);
    await r.say('open the latest');
    (await r.a.handle('reply all saying Saturday works')).onSpoken?.('stopped', 6);
    await r.say('send it');
    expect(r.mail.sent).toHaveLength(0);
  });

  it('nobody else on it: says so and replies to the sender', async () => {
    const r = rig();
    await r.say('open the latest');
    expect(await r.say('reply all saying yes')).toMatch(/^It only went to you\. Your reply to Sarah Jones\. /);
  });

  it('sending it to another person instead leaves the rest off', async () => {
    const r = rig([GROUP], { people: { bob: [{ name: 'Bob Hart', email: 'bob@example.com', score: 9 }] } });
    await r.say('open the latest');
    await r.say('reply all saying Saturday works');
    await r.say('send it to bob instead');
    await r.say('send it');
    expect(r.mail.sent[0].msg).toMatchObject({ to: 'bob@example.com' });
    expect(r.mail.sent[0].msg.cc).toBeUndefined();
  });

  it('survives Tyto being closed', () => {
    const draft = { to: 's@x.com', toName: 'S', subject: 'Re: P', body: 'Hi', reply: null, cc: [{ name: 'Al', email: 'al@x.com' }, { bad: 1 }] };
    const saved = parseSavedDraft(JSON.stringify({ accountId: 'me', saved: { step: 'confirm', draft } }), 'me');
    expect(saved?.draft.cc).toEqual([{ name: 'Al', email: 'al@x.com' }]);
  });
});

describe('ways of asking', () => {
  it.each(['just the senders and subjects', 'read me the subject lines', 'skim my inbox', 'who are they all from'])('"%s" is the list', (w) => {
    expect(matchCommand(w)).toEqual({ kind: 'list_inbox' });
  });
  it.each(['archive the one', 'delete one', 'answer all my emails', 'delete the email from yesterday', 'archive the email from sarah about dinner'])('"%s" is not guessed at', (w) => {
    expect(matchCommand(w)).toBeNull();
  });
  it.each([
    ['archive number one', { kind: 'at', act: 'archive', index: 0 }], ['bin the third one', { kind: 'at', act: 'trash', index: 2 }],
    ['mark number two as unread', { kind: 'at', act: 'mark_unread', index: 1 }], ['mark everything as read', { kind: 'many', act: 'mark_read' }],
    ["archive sarah's email", { kind: 'archive', of: { name: 'sarah' } }], ['archive it', { kind: 'archive' }], ['delete that one', { kind: 'trash' }],
    ['keep it unread', { kind: 'mark_unread' }], ['reply all', { kind: 'reply_all' }],
  ])('"%s"', (w, cmd) => { expect(matchCommand(w)).toEqual(cmd); });
  it('"forward" is answered plainly, not blamed on the connection', async () => {
    const r = rig();
    await r.say('open the latest');
    expect(await r.say('forward this to Alex')).toMatch(/^I can't forward email yet\./);
  });
});
