// The person can't glance at the screen, so they ask. Whole turns through the
// assistant with the AI out of reach: what the phone alone can say, and that
// asking never costs them their words, their draft or their place.
import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

const sarah = { name: 'Sarah Jones', email: 'sarah@work.com', score: 1 };
const rig = () => {
  const made = makeDeps({ emails: INBOX, people: { sarah: [sarah] } });
  const a = new Assistant(made.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    a.onSpoken('done');
    return turn.say;
  };
  return { ...made, a, say };
};

describe('while dictating', () => {
  it('answers, and writes none of it into the message', async () => {
    const { a, say } = rig();
    await say('email sarah');
    expect(await say('are you listening')).toMatch(/^Yes, I'm listening\. Go ahead with your email to Sarah Jones\./);
    expect(await say('how do i get out of here')).toBe('Say "leave the draft".');
    expect(await say('where am i')).toMatch(/You're writing to Sarah Jones.*If that was for Sarah Jones, say "write that"\.$/);
    expect(a.view().draft).toMatchObject({ stage: 'dictating', body: '' });
    expect(await say('the cake is ready')).toMatch(/the cake is ready/i);
  });

  it('"write that" puts the words in after all', async () => {
    const { a, say } = rig();
    await say('email sarah');
    await say('what happened');
    expect(await say('write that')).toMatch(/what happened/i);
    expect(a.view().draft?.body).toMatch(/what happened/i);
  });

  it('a greeting is the message, not a question', async () => {
    const { say } = rig();
    await say('email sarah');
    expect(await say('hello there')).toMatch(/hello there/i);
  });

  it('gives back what they had said after a break', async () => {
    const { a, say } = rig();
    await say('email sarah');
    a.onPartial('bring the cake on');
    expect(await say('sorry what was i saying')).toMatch(/bring the cake on/);
    expect(await say('friday please')).toMatch(/bring the cake on friday please/i);
  });

  it('"I was talking to you" takes the words back out', async () => {
    const { a, say, mail } = rig();
    await say('email sarah');
    await say('turn the volume up a bit');
    expect(await say('no i was talking to you')).toBe("Okay, that's out. What should it say?");
    expect(a.view().draft?.body).toBe('');
    await say('send');
    expect(mail.sent).toHaveLength(0);
  });

  it('"not you" is ignored', async () => {
    const { a, say } = rig();
    await say('email sarah');
    expect(await say('not you')).toBe('');
    expect(a.view().draft).toMatchObject({ stage: 'dictating', body: '' });
  });
});

describe('with a draft read back', () => {
  const ready = async () => {
    const r = rig();
    await r.say('email sarah');
    await r.say('the cake is ready');
    return r;
  };

  it('asking changes nothing, and one "send" still sends it', async () => {
    for (const ask of ['where am i', 'are you listening', 'what happened', 'what am i supposed to do now', 'did you send that', 'how do i get out of here']) {
      const { a, say, mail } = await ready();
      const before = a.view().draft?.body;
      const answer = await say(ask);
      expect([ask, /\bnot sent|hasn't been sent|leave the draft/i.test(answer)]).toEqual([ask, true]);
      expect(a.view().draft).toMatchObject({ body: before, stage: 'ready' });
      await say('send');
      expect([ask, mail.sent.length]).toEqual([ask, 1]);
    }
  });

  it('after a question, only a plain "send" counts', async () => {
    const { say, mail } = await ready();
    await say('where am i');
    await say('yep send her');
    expect(mail.sent).toHaveLength(0);
  });

  it('after talking to somebody else, the draft is read out again before it can go', async () => {
    const { say, mail } = await ready();
    expect(await say('sorry i was talking to my daughter')).toBe('');
    expect(await say('send')).toMatch(/the cake is ready/i);
    expect(mail.sent).toHaveLength(0);
    await say('send');
    expect(mail.sent).toHaveLength(1);
  });

  it('after an edit, says what changed', async () => {
    const { say } = await ready();
    await say('change ready to finished');
    expect(await say('did that work')).toBe("Yes, it's changed. Not sent yet.");
    expect(await say('what happened')).toMatch(/You said “change ready to finished”, and I changed your draft to Sarah Jones\. Not sent yet\./);
  });

  it('"that\'s not what I said" asks for the wrong bit only, and nothing can be sent meanwhile', async () => {
    const { a, say, mail } = await ready();
    expect(await say("that's not what i said")).toMatch(/^I heard: .*cake is ready\. Which bit is wrong\?$/i);
    expect(a.view().draft?.body).toMatch(/cake is ready/i);
    await say('send');
    expect(mail.sent).toHaveLength(0);
  });

  it('never says not sent when it can\'t tell', async () => {
    const { a, say, mail } = await ready();
    mail.failSendOnce(new GmailError('network', 0, 'sending'));
    await say('send');
    for (const ask of ['where am i', 'what happened', 'are you listening', 'what do i do']) {
      const answer = await say(ask);
      expect([ask, /not sent|hasn't been sent|hasn't gone/i.test(answer)]).toEqual([ask, false]);
      expect([ask, /can't tell/.test(answer)]).toEqual([ask, true]);
    }
    expect(a.view().draft?.duplicateRisk).toBe(true);
  });
});

describe('elsewhere', () => {
  it('after sending, says who and when, without searching', async () => {
    const { say } = rig();
    await say('email sarah'); await say('the cake is ready'); await say('send');
    expect(await say('did that go')).toMatch(/^Yes\. Your email to Sarah Jones was sent just now\./);
    expect(await say('what happened')).toMatch(/Your email to Sarah Jones was sent just now/);
  });

  it('asked who it is for, a question is not a name', async () => {
    const { a, say } = rig();
    await say('send an email');
    expect(await say('hello')).toBe("Yes, I'm listening. Tell me who it's for.");
    expect(await say('i am lost')).toMatch(/don't know who it's for yet/);
    expect(await say('sarah')).toMatch(/Sarah Jones/);
    expect(a.view().draft?.stage).toBe('dictating');
  });

  it('a question that would do something is asked again, and still needs its yes', async () => {
    const { a, say, mail } = rig();
    await say("what's new"); await say('read the first one');
    const asked = await say('delete it');
    expect(await say('where am i')).toContain(asked.slice(-20));
    expect(a.moment().doing).toBe('confirming');
    await say('yes');
    expect(mail.actions.filter((x: string) => x.startsWith('trash:'))).toHaveLength(1);
  });

  it('does what else was said in the same breath', async () => {
    const { say } = rig();
    expect(await say('hello are you there read me my email')).toMatch(/\bemails?\b/i);
  });

  it('nothing here goes to the AI', async () => {
    const { a, deps } = rig();
    const interpret = jest.spyOn(deps.ai, 'interpret');
    const b = new Assistant(deps);
    for (const s of ['where am i', 'what happened', 'are you listening', 'what do i do now', "i'm lost", 'did that work', 'not you']) await b.handle(s);
    expect(interpret).not.toHaveBeenCalled();
    expect(a.moment().doing).toBe('nothing');
  });

  it('repeated trouble gets a smaller ask each time, never a list of features', async () => {
    const { say } = rig();
    const said = [await say('flibber the wotsit'), await say('flibber the wotsit'), await say('flibber the wotsit')];
    expect(said.join(' ')).not.toMatch(/what I can do/);
  });
});

describe('put right in place', () => {
  const draft = async (words: string) => {
    const r = rig();
    await r.say('email sarah');
    await r.say(words);
    return r;
  };

  it('"no, four" puts the figure right and never leaves for email number four', async () => {
    for (const [words, fix, want] of [['the meeting is at fore', 'no four', /at four/], ['come at three', 'no the number four', /at four/], ['bring 12 chairs', 'i said 20', /20 chairs/]] as const) {
      const { a, say, mail } = await draft(words);
      expect(await say(fix)).toMatch(want);
      expect(a.view().draft?.body).toMatch(want);
      expect(mail.sent).toHaveLength(0);
    }
  });

  it('asks which part when it could be more than one', async () => {
    const { a, say } = await draft('come at three or five');
    expect(await say('no four')).toBe('Okay, four. Which part should that be?');
    expect(a.view().draft?.body).toMatch(/three or five/);
  });

  it('"no one" is not a figure', async () => {
    const { a, say } = await draft('come at three');
    await say('no one');
    expect(a.view().draft?.body).toMatch(/at three/);
  });

  it('a draft just set aside is picked up by "go back to it"', async () => {
    const { a, say } = await draft('running late');
    await say('leave the draft');
    expect(await say('go back to it')).toMatch(/running late/);
    expect(a.view().draft).toBeTruthy();
  });
});

describe('more ways of asking', () => {
  it('"reply to the first one" is a place in the list, not a name', async () => {
    const { say } = rig();
    await say("what's new");
    expect(await say('reply to the first one')).toBe('Replying to Sarah Jones. Go ahead.');
    const b = rig();
    await b.say("what's new");
    expect(await b.say('reply to the last one saying see you then')).toMatch(/see you then/i);
    const c = rig();
    await c.say("what's new");
    expect(await c.say('reply to the ninth one')).toMatch(/only 3/);
  });

  it('did you delete it: a yes or no about that', async () => {
    const { say, mail } = rig();
    await say("what's new"); await say('read the first one'); await say('delete it');
    expect(await say('did you delete it')).toMatch(/^Not yet\. Move Sarah Jones's email/);
    await say('no');
    expect(await say('did you delete it')).toBe("No, I haven't deleted anything.");
    await say('delete it'); await say('yes');
    expect(await say('is it deleted')).toMatch(/^Yes\. I moved Sarah Jones/);
    await say('undo');
    expect(await say('did you delete it')).toBe("No, it's back where it was.");
    expect(mail.actions.filter((x) => x.startsWith('trash:'))).toHaveLength(1);
  });

  it('what am I saying yes to: the question again, still waiting', async () => {
    const { a, say } = rig();
    await say("what's new"); await say('read the first one');
    const asked = await say('delete it');
    expect(await say('wait what am i saying yes to')).toContain(asked);
    expect(a.moment().doing).toBe('confirming');
  });

  it('gone: only what was really sent', async () => {
    const { say } = rig();
    await say('email sarah'); await say('the cake is ready');
    expect(await say('gone')).toMatch(/hasn't been sent/);
    await say('send');
    expect(await say('gone')).toMatch(/^Yes\. Your email to Sarah Jones was sent just now/);
    expect(await say('has she got it')).toMatch(/was sent just now/);
  });

  it('an email given up before a word was written is not called written', async () => {
    const { say } = rig();
    await say('email sarah'); await say('cancel');
    expect(await say('where did that go')).toBe('You left the email to Sarah Jones. Nothing had been written.');
  });

  it("the AI's idea of where things stand is never spoken when nothing is open", async () => {
    const { a, say, deps } = rig();
    await say('email sarah'); await say('the cake is ready'); await say('send');
    deps.ai.interpret = async () => ({ command: { kind: 'unknown' }, say: "No, nothing's wrong. Your draft is kept.", chat: true });
    const turn = await a.handle('the writing disappeared is that bad');
    expect(turn.say).toMatch(/Your email to Sarah Jones was sent just now/);
  });

  it('"tell her", with one person and one newsletter, is the person', async () => {
    const r = makeDeps({ emails: [
      { ...INBOX[0], id: 'p', from: 'Priya Nand <priya@example.com>', subject: 'Your session', body: 'Can you do Wednesday or Thursday?' },
      { ...INBOX[1], id: 'q', from: 'Otago Seed Club <news@seedclub.example>', subject: 'January newsletter', body: 'What to plant now.' },
    ] });
    const a = new Assistant(r.deps);
    await a.handle("what's new");
    expect((await a.handle('tell her wednesday at ten')).say).toMatch(/^Your reply to Priya Nand\./);
    expect(r.mail.sent).toHaveLength(0);
  });
});

describe('carrying on', () => {
  const two = () => {
    const r = makeDeps({ emails: [
      { ...INBOX[0], id: 'p', from: 'Margaret Ellis <margaret@example.com>', subject: 'Your tomatoes', body: 'Shall I keep watering them?' },
      { ...INBOX[1], id: 'q', from: 'Luis <luis@example.com>', subject: 'Photos', body: 'Here are the photos.' },
    ] });
    return { ...r, a: new Assistant(r.deps) };
  };

  it('words kept through Home are there when they ask, and when they add to them', async () => {
    const { a, deps, mail } = two();
    await a.handle('reply saying thank you for the water');
    await a.goHome();
    expect(a.opener(true).say).toMatch(/thank you for the water.*Who's it for\?/);
    expect((await a.handle('what was i doing before the telephone rang i lost it')).say).toMatch(/thank you for the water/);
    deps.ai.interpret = async () => ({ command: { kind: 'resume_draft', change: 'I bring you the cake' } });
    await a.handle('and say also i bring the cake');
    const turn = await a.handle('Margaret');
    expect(turn.say).toMatch(/^Your reply to Margaret Ellis\..*thank you for the water.*I bring you the cake/i);
    expect(mail.sent).toHaveLength(0);
  });

  it('a name in another language is offered, and said to be a guess', async () => {
    const { a } = two();
    expect((await a.handle('is there anything from margarita')).say).toBe("I couldn't find any email from margarita. There's email from Margaret Ellis. That one?");
    expect((await a.handle('tell her yes please')).say).toMatch(/^Your reply to Margaret Ellis\./);
  });

  it('after a send that failed, "has he got it" says it failed', async () => {
    const { say, mail, a } = rig();
    await say('email sarah'); await say('the cake is ready');
    mail.failSendOnce(new GmailError('network', 0, 'sending', { notSent: true }));
    await say('send');
    expect(await say("so has she got it or not i'm confused")).toBe('No, it didn\'t send. Your draft is safe. Say "try again".');
    expect(a.view().draft?.body).toMatch(/cake/);
    expect(await say('try again')).toMatch(/the cake is ready/i);
    await say('send');
    expect(mail.sent).toHaveLength(1);
  });

  it('who the reply is going to, however it is put', async () => {
    const { say } = rig();
    await say("what's new"); await say('reply to the first one'); await say('thursday is fine');
    for (const ask of ["who's that addressed to", 'who is this going to', "wait who's it for"]) expect([ask, await say(ask)]).toEqual([ask, expect.stringMatching(/Sarah Jones/)]);
  });

  it('"status" is answered in one short sentence', async () => {
    const { say } = rig();
    await say('email sarah'); await say('the cake is ready');
    expect(await say('status')).toBe('Your email to Sarah Jones is written, not sent.');
    expect(await say("i'm lost")).toBe('Your email to Sarah Jones is written, not sent. Say send, or tell me what to change.');
  });
});
