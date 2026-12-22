import type { Interpreted } from '../../ai/client';
import { Assistant } from '../assistant';
import { isExplicitSend } from '../compose';
import { makeDeps, type FakeEmail } from './fakes';

const MAIL: FakeEmail[] = [
  { id: 'p', from: 'Priya Shah <priya@x.com>', subject: 'Lunch', body: 'Is Sam coming to lunch? The other table is free. Tell me by noon.', minutesAgo: 10 },
  { id: 's', from: 'Sam Ortiz <sam@y.com>', subject: 'Rent', body: 'The rent of 640 is due on Friday.', minutesAgo: 20 },
  { id: 'm', from: 'Mom <mom@family.net>', subject: 'Dinner', body: 'Call me.', minutesAgo: 30 },
  { id: 'g', from: 'Greenfield Surgery <desk@surgery.org>', subject: 'Your repeat', body: 'Your prescription is ready.', minutesAgo: 40 },
];

function setup(answers: Record<string, Interpreted> = {}, emails = MAIL, extra: Parameters<typeof makeDeps>[0] = {}) {
  const d = makeDeps({ emails, ai: { interpret: async (t: string) => answers[t] ?? null }, ...extra });
  const a = new Assistant(d.deps);
  const say = async (...lines: string[]) => {
    let last = '';
    for (const line of lines) {
      const turn = await a.handle(line);
      turn.onSpoken?.('done');
      await turn.after?.();
      last = turn.say;
    }
    return last;
  };
  return { a, d, say };
}

describe('files only the email they mean', () => {
  it('a name mentioned in passing does not move "archive" to that person', async () => {
    const { say, d } = setup({ 'right archive I already told Sam': { command: { kind: 'archive' } } });
    await say("what's new", 'what did Priya say', 'right archive I already told Sam');
    expect(d.mail.actions).not.toContain('archive:t-s');
  });

  it('a guess is asked about by name, and a yes then files it', async () => {
    const { say, d } = setup({ 'archive the one from the chemist': { command: { kind: 'archive', of: { name: 'the chemist', also: ['pharmacy', 'prescription'] } } } });
    expect(await say('archive the one from the chemist')).toMatch(/archive Greenfield Surgery's email\?/);
    expect(d.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
    await say('yes');
    expect(d.mail.actions).toContain('archive:t-g');
  });

  it('"yes" to "that one?" is not yet a yes to archiving it', async () => {
    const { say, d } = setup({ 'archive the one from Zork': { command: { kind: 'archive', of: { name: 'Zork' } } } }, [MAIL[2]]);
    await say('archive the one from Zork');
    expect(await say('yes')).toBe("Do you want me to archive Mom's email?");
    expect(d.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
  });

  it('somebody plainly named is filed at once, and named', async () => {
    const { say, d } = setup({ "archive Sam's one": { command: { kind: 'archive', of: { name: 'Sam' } } } });
    expect(await say("what's new", "archive Sam's one")).toMatch(/^Archived Sam Ortiz's email\./);
    expect(d.mail.actions).toContain('archive:t-s');
  });
});

describe('answers the person they mean', () => {
  it('asking whether an email mentions somebody stays in that email', async () => {
    const { a, say } = setup({ 'is there anything in there about Sam': { command: { kind: 'look', text: 'sam' } } });
    expect(await say("what's new", 'what did Priya say', 'is there anything in there about Sam')).toContain('Is Sam coming');
    await say('reply saying yes he is');
    expect(a.composer.draftName).toContain('Priya');
  });

  it('"Rico, what time?" is still about Rico', async () => {
    const { say } = setup({ 'sam sam what time': { command: { kind: 'ask', aspect: 'when' } } });
    expect(await say("what's new", 'what did Priya say', 'sam sam what time')).toContain('Friday');
  });

  it('with no AI, a name is never matched to someone who only mentions it', async () => {
    const { a, say } = setup({}, [MAIL[0], { ...MAIL[1], unread: false }, MAIL[2]]);
    await say("reply saying I'll be there", 'from Sam');
    expect(a.composer.draftName).not.toContain('Priya');
  });

  it('a new message to somebody named does not carry the last one with it', async () => {
    const { say } = setup({ 'could you answer Mom and say love you': { command: { kind: 'reply', to: 'Mom', body: 'love you' } } });
    const back = await say("reply saying I can't stand this any more", 'could you answer Mom and say love you');
    expect(back).toMatch(/love you/i);
    expect(back).not.toMatch(/stand this/);
  });

  it('Home says a reply to nobody was not kept, and does not use it later', async () => {
    const { a, say } = setup();
    await say('reply saying I quit');
    expect((await a.goHome()).say).toContain("didn't keep that reply");
    expect(await say('reply', 'Sam')).not.toMatch(/quit/i);
  });

  it('naming the email after "whose?" keeps what they dictated', async () => {
    const { say } = setup();
    expect(await say("reply saying I'll be there", 'the email from Sam')).toMatch(/Your reply to Sam Ortiz\. .*I'll be there/);
  });

  it('"read it to me" before saying who keeps their words and says which email is which', async () => {
    const { say } = setup();
    const back = await say("reply saying I'll be there", 'read it to me');
    expect(back).toMatch(/I'll be there/i);
    expect(back).toMatch(/Priya Shah, about Lunch/);
    expect(await say('Mom')).toMatch(/Your reply to Mom\. .*I'll be there/);
  });

  it('"the other one" is not somebody whose email has the word other in it', async () => {
    const { a, say } = setup({}, MAIL, { people: [{ name: 'Alex Shah', email: 'priya@x.com' }, { name: 'Alex Chen', email: 'c@z.com' }] } as never);
    await say('email Alex', 'the other one');
    expect(a.composer.draftName).not.toContain('priya@x.com');
  });
});

describe('a yes answers only the question just asked', () => {
  it.each([['help'], ['faster'], ['hmm what about the weather']])('"delete my data", "%s", "yes" ', async (between) => {
    const { say, d } = setup({ 'hmm what about the weather': { command: { kind: 'unknown' } } });
    await say('delete my data');
    const reply = await say(between);
    await say('yes');
    // Only a reply that asks the question again may leave it open.
    expect(d.account.wiped).toBe(/erase|delete/i.test(reply) && /\?/.test(reply));
  });

  it('still works straight away', async () => {
    const { say, d } = setup();
    await say('delete my data', 'yes');
    expect(d.account.wiped).toBe(true);
  });

  it('"yes obviously" is a plain yes', async () => {
    const { say, d } = setup();
    await say("what's new", 'open the one from Sam', 'delete it', 'yes obviously');
    expect(d.mail.actions).toContain('trash:t-s');
  });
});

describe('says things once, and truthfully', () => {
  it('does not read one sentence twice for two questions', async () => {
    const { say } = setup({ 'how much and when': { command: { kind: 'look', text: 'rent' }, more: [{ kind: 'ask', aspect: 'when' }] } });
    const back = await say("what's new", 'what did Sam say', 'how much and when');
    expect(back.match(/640/g)).toHaveLength(1);
  });

  it('"did that go?" about an unsent draft says no', async () => {
    const { say, d } = setup({ 'did that actually go': { command: { kind: 'check_sent' } } });
    expect(await say("what's new", 'reply to Sam saying ok', 'did that actually go')).toContain("hasn't been sent");
    expect(d.mail.sent).toEqual([]);
  });

  it.each(['jesus christ finally send', 'send the damn thing', "ok that's her done send it", 'yes do send it'])('"%s" is a send', (s) => {
    expect(isExplicitSend(s)).toBe(true);
  });
  it.each(["for god's sake don't send it", 'send the damn thing tomorrow', 'finally', "that's her done", 'send it to him instead', 'obviously not send it', 'did you finally send it'])('"%s" is not', (s) => {
    expect(isExplicitSend(s)).toBe(false);
  });
});
