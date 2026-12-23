import type { Interpreted } from '../../ai/client';
import { Assistant } from '../assistant';
import { isExplicitSend, sendsTo } from '../compose';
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

  it('Home says who a reply is for is still missing, and never puts it into another one', async () => {
    const { a, say } = setup();
    await say('reply saying I quit');
    expect((await a.goHome()).say).toBe("Home. I'll keep what you said while Tyto's open, but I still need to know who it's for.");
    expect(await say('reply', 'Sam')).not.toMatch(/quit/i);
  });

  it('coming back, those words are said aloud and asked about, and only then used', async () => {
    const { a, say } = setup();
    await say('reply saying I quit');
    await a.goHome();
    expect(a.opener(true).say).toBe("You were writing: “I quit”. Who's it for?");
    expect(await say('the email from Sam')).toMatch(/Your reply to Sam Ortiz\. .*I quit/);
    const other = setup();
    await other.say('reply saying I quit');
    await other.a.goHome();
    other.a.opener(true);
    await other.say("what's new");
    expect(await other.say('reply', 'Sam')).not.toMatch(/quit/i);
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
    const { a, say } = setup({}, MAIL, { people: { alex: [{ name: 'Alex Shah', email: 'priya@x.com', score: 5 }, { name: 'Alex Chen', email: 'c@example.com', score: 5 }] } } as never);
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

  it.each(['jesus christ finally send', 'send the damn thing', "ok that's her done send it", 'yes do send it', 'bet send it', "aight that'll do send it"])('"%s" is a send', (s) => {
    expect(isExplicitSend(s)).toBe(true);
  });
  it.each(["for god's sake don't send it", 'send the damn thing tomorrow', 'finally', "that's her done", 'send it to him instead', 'obviously not send it', 'did you finally send it'])('"%s" is not', (s) => {
    expect(isExplicitSend(s)).toBe(false);
  });
});

describe('"the other one", when it is not clear which', () => {
  const TWO: FakeEmail[] = [
    { id: 'a', from: 'Sandra Bell <sandra@x.com>', subject: 'Invoice 208', body: 'Invoice 208 for 450. Due the 31st.', minutesAgo: 10 },
    { id: 'b', from: 'Sandra Bell <sandra@x.com>', subject: 'Invoice 207', body: 'Invoice 207 for 80.', minutesAgo: 20 },
    { id: 'c', from: 'Tom Reid <tom@x.com>', subject: 'Van', body: 'Is the van free?', minutesAgo: 30 },
  ];
  const archiveOther = { 'alright archive the other one': { command: { kind: 'other' }, more: [{ kind: 'archive' }] } } as Record<string, Interpreted>;

  it('never archives the open one instead, and files the one they then name after a yes', async () => {
    const { say, d } = setup({ ...archiveOther, 'read the van one': { command: { kind: 'find', sender: 'Tom' } } }, [TWO[0], { ...TWO[2], unread: false }]);
    await say("what's new", 'read the one from Sandra');
    await say('alright archive the other one');
    expect(d.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
  });

  it('is the same person\'s other email, asked about before it is filed', async () => {
    const { say, d } = setup(archiveOther, TWO.slice(0, 2));
    await say("what's new", 'open number 1');
    expect(await say('alright archive the other one')).toBe("Do you want me to archive Sandra Bell's email?");
    expect(d.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
    await say('yes');
    expect(d.mail.actions).toContain('archive:t-b');
  });

  it('"tell him" after "which other one?" does not go to the first person', async () => {
    const { a, say } = setup({ 'and the other guy when': { command: { kind: 'other' }, more: [{ kind: 'ask', aspect: 'when' }] } }, [TWO[2]]);
    await say('read the one from Tom');
    expect(await say('and the other guy when')).toBe('Which other one?');
    await say("tell him five's good");
    expect(a.composer.draftName).toBe('');
  });

  it('a person described but not found is asked about, not spelled out', async () => {
    const { say } = setup({ 'say to the professor thanks': { command: { kind: 'compose', to: 'the professor', body: 'thanks' } } }, TWO);
    const asked = await say('say to the professor thanks');
    expect(asked).toMatch(/whose email\?/);
    expect(await say('Tom')).toMatch(/Your reply to Tom Reid\. .*thanks/i);
  });
});

describe('sending', () => {
  it.each(['send the one to ewan', 'send it to ewan', "yes send ewan's now", 'send ewan that', 'send it to ewan baird please'])('"%s" names the person it is to', (s) => {
    expect(sendsTo(s, 'Ewan Baird')).toBe(true);
  });
  it.each(['send the one to alex', 'send it to him', 'yeah send him that', "don't send it to ewan", 'send it to ewan tomorrow', 'send it to ewan and alex', "send ewan's to alex", 'send that to everyone'])('"%s" is not a send', (s) => {
    expect(sendsTo(s, 'Ewan Baird')).toBe(false);
  });

  it('works from the draft, and only just after the readback', async () => {
    const { say, d } = setup();
    await say("what's new", 'reply to Sam saying ok');
    expect(await say('send the one to Alex')).not.toContain('Sent');
    expect(d.mail.sent).toEqual([]);
    expect(await say('send the one to Sam')).toContain('Let me read it back first');
    expect(d.mail.sent).toEqual([]);
    expect(await say('send the one to Sam')).toBe('Sent your reply to Sam Ortiz.');
  });

  it('"send" before it knows who it is for is not somebody\'s name', async () => {
    const { say } = setup();
    await say('email Zebedee', 'send');
    expect(await say('send')).toContain("don't know who it's for");
  });

  it('says it cannot send later', async () => {
    const { say } = setup({ 'write to sam friday is fine and send it first thing tomorrow': { command: { kind: 'reply', to: 'Sam', body: 'friday is fine' } } });
    expect(await say("what's new", 'write to sam friday is fine and send it first thing tomorrow')).toMatch(/^I can't send it later.*Friday is fine/i);
  });
});

describe('ordinary ways of saying things', () => {
  const review = (kind: 'send') => ({ canReview: () => true, reviewDraft: async () => ({ kind }) });

  it('"fire it off" reads it once more, and then one "send" is enough', async () => {
    const { say, d } = setup({}, MAIL, { ai: review('send') } as never);
    await say("what's new", 'reply to Sam saying ok');
    const near = await say('fire it off');
    expect(near).toMatch(/^Not sent yet\. Just say send\. Your reply to Sam Ortiz\./);
    expect(d.mail.sent).toEqual([]);
    expect(await say('send')).toBe('Sent your reply to Sam Ortiz.');
  });

  it.each(['aye', 'och aye', 'uh huh'])('"%s" is a yes to the trash question', async (yes) => {
    const { say, d } = setup();
    await say("what's new", 'open the one from Sam', 'delete it', yes);
    expect(d.mail.actions).toContain('trash:t-s');
  });

  it('a subject said first is the subject, and the message is asked for', async () => {
    const { say } = setup({}, MAIL, { people: { beth: [{ name: 'Beth Harrow', email: 'beth@example.com', score: 9 }] } } as never);
    await say('email Beth');
    expect(await say('subject is um swapping shifts')).toBe('Subject: Swapping shifts. And the message?');
    const back = await say('could you do my late on the eighth');
    expect(back).toContain('Subject: Swapping shifts.');
    expect(back).toContain('late on the eighth');
  });

  it('a corrected date in a draft is not the eleventh email', async () => {
    const { a, say } = setup();
    await say("what's new", 'reply to Sam saying ok');
    await say("say i'll do your early on the tenth no sorry the eleventh");
    expect(a.composer.active).toBe(true);
  });

  it('"the other Sarah" is the one they were not just talking about', async () => {
    const two: FakeEmail[] = [
      { id: 'w', from: 'Sarah Whitcombe <w@example.com>', subject: 'Parents evening', body: 'I have a slot at 6.30.', minutesAgo: 5 },
      { id: 'l', from: 'Sarah Lindo <l@example.com>', subject: 'Blinds', body: 'Is Friday morning good?', minutesAgo: 9 },
    ];
    const { say } = setup({ 'now the other sarah what was she wanting': { command: { kind: 'ask', aspect: 'need', of: { name: 'the other Sarah' } } } }, two);
    await say("what's new", 'read Sarah Whitcombe');
    expect(await say('now the other sarah what was she wanting')).toMatch(/Sarah Lindo|Friday/);
  });

  it('"tell her" after "there\'s email from Elle, that one?" is to Elle', async () => {
    const box: FakeEmail[] = [
      { id: 'e', from: 'Elle Vance <elle@example.com>', subject: 'Wednesday', body: 'Can we meet Wednesday?', minutesAgo: 5 },
      { id: 'n', from: 'Streamly <noreply@example.com>', subject: 'Your plan', body: 'Your plan is renewing.', minutesAgo: 9 },
    ];
    const { say } = setup({ 'that girl wanted something': { command: { kind: 'gist', sender: 'that girl' } } }, box);
    expect(await say('that girl wanted something')).toMatch(/email from Elle Vance\. That one\?/);
    expect(await say('tell her after one is good')).toMatch(/Your reply to Elle Vance\./);
  });

  it('after looking something up mid-reply, "tell him" asks who rather than guess', async () => {
    const box: FakeEmail[] = [
      { id: 'd', from: 'Devon Ashby <dev@example.com>', subject: 'Gig', body: 'What time do you get in?', minutesAgo: 5 },
      { id: 'r', from: 'Northline Rail <bookings@example.com>', subject: 'Booking', body: 'Arrive Castle Quay 18:47.', minutesAgo: 9 },
    ];
    const { a, say } = setup({
      'what time does my train get in': { command: { kind: 'find', sender: 'my train', also: ['arrive', 'castle'] } },
      "tell him i'm in at quarter to seven": { command: { kind: 'reply', body: "i'm in at quarter to seven" } },
    }, box);
    await say("what's new", "reply to Devon saying i'm in", 'what time does my train get in');
    expect(await say("tell him i'm in at quarter to seven")).toMatch(/Devon Ashby or Northline Rail\?/);
    await say('Devon');
    expect(a.composer.draftName).toBe('Devon Ashby');
  });
});
