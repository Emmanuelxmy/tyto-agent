// Speaking naturally about a draft: corrections, changes of mind and exact
// words, without altered meaning or an accidental send. All names are made up.
import type { AiClient, Review } from '../../ai/client';
import { Assistant } from '../assistant';
import { makeDeps, INBOX } from './fakes';

const PEOPLE = {
  alex: [{ name: 'Alex Chen', email: 'alex@x.example', score: 5 }],
  priya: [{ name: 'Priya Rao', email: 'priya@x.example', score: 5 }],
};

// A draft to Alex with the given body, read out and waiting.
async function drafted(body: string, ai: Partial<AiClient> = {}, dictation = body) {
  const asked: string[] = []; // edits that reached the AI
  const made = makeDeps({
    emails: INBOX,
    people: PEOPLE,
    ai: {
      draftEmail: async () => ({ subject: 'Plans', body }),
      reviseEmail: async (d, instruction) => { asked.push(instruction); return { subject: d.subject, body: `${d.body} Edited.` }; },
      ...ai,
    },
  });
  const assistant = new Assistant(made.deps);
  const say = async (line: string) => {
    const turn = await assistant.handle(line);
    turn.onSpoken?.('done');
    return turn.say;
  };
  await say('send an email to alex');
  const first = await say(dictation);
  return { ...made, assistant, say, first, asked, body: () => assistant.composer.view()?.body };
}
const revising = (body: string): Partial<AiClient> => ({ reviseEmail: async (d) => ({ subject: d.subject, body }) });

describe('corrections never garble the message', () => {
  it.each([
    ['Lunch Friday. Bring the file.', 'change Friday to Monday and drop the last line'],
    ['I am coming on Friday.', "I'm not coming"],
    ['I am coming on Friday.', 'say I am not coming'],
    ['Make sure you bring it.', 'make sure to mention parking'],
    ['The meeting is at noon.', 'change the meeting to Friday'],
    ['Hello, the greeting is short.', 'change the greeting to something warmer'],
    ['Come if it is not too late.', "tell her it's not too late"],
  ])('leaves "%s" to the editor for "%s"', async (body, remark) => {
    const review: Partial<AiClient> = { reviewDraft: async () => ({ kind: 'revise', draft: { subject: '', body: 'Rewritten by the editor.' } }) };
    const t = await drafted(body, { ...revising('Rewritten by the editor.'), ...review });
    await t.say(remark);
    expect(t.body()).toBe('Rewritten by the editor.');
  });

  it('keeps a time a time', async () => {
    const t = await drafted('See you at 4:50.');
    await t.say('no, I said fifteen not fifty');
    expect(t.body()).toBe('See you at 4:15.');
  });

  it('says so when a word appears twice', async () => {
    const t = await drafted('Friday lunch, report Friday.');
    expect(await t.say('change Friday to Monday')).toMatch(/^Okay, I changed both\./);
    expect(t.body()).toBe('Monday lunch, report Monday.');
  });

  it.each([
    ['change Friday to Monday', /can't find Friday/i],
    ['no, I said fifteen not fifty', /can't find fifty/i],
  ])('asks rather than invents when the target is not there: "%s"', async (remark, reply) => {
    const t = await drafted('Lunch soon.');
    expect(await t.say(remark)).toMatch(reply);
    expect(t.body()).toBe('Lunch soon.');
    expect(t.asked).toEqual([]);
    // They tried to change it, so "send" reads it out again first.
    await t.say('send it');
    expect(t.mail.sent).toHaveLength(0);
  });

  it('undoes and redoes across several edits', async () => {
    const t = await drafted('Lunch Friday at four.');
    await t.say('change Friday to Monday');
    await t.say('change four to five');
    await t.say('undo');
    await t.say('undo');
    expect(t.body()).toBe('Lunch Friday at four.');
    await t.say('redo');
    expect(t.body()).toBe('Lunch Monday at four.');
    await t.say('redo that');
    expect(t.body()).toBe('Lunch Monday at five.');
    await t.say('undo');
    expect(t.body()).toBe('Lunch Monday at four.');
    expect(t.mail.sent).toHaveLength(0);
  });

  it('undo after a spelling fix still remembers what they said', async () => {
    const t = await drafted('Ask Jon for 5 chairs.', {}, 'ask jon for chairs');
    await t.say("it's spelled J O H N");
    expect(await t.say('undo')).toMatch(/the draft says 5/);
  });

  it.each(['nothing', 'nothing really', 'no thanks', "don't"])('"%s" after "what should I change" changes nothing', async (answer) => {
    const t = await drafted('Lunch Friday.');
    await t.say('change it');
    await t.say(answer);
    expect(t.body()).toBe('Lunch Friday.');
    expect(t.asked).toEqual([]);
  });
});

describe('only their own send, of what they heard', () => {
  it('a question is not a send', async () => {
    const t = await drafted('Lunch Friday.');
    expect(await t.say('Send it?')).toMatch(/haven't sent/);
    expect(t.mail.sent).toHaveLength(0);
    expect(await t.say('Send it.')).toMatch(/^Sent/);
  });

  it('an offer lapses once something else has happened', async () => {
    const offer: Review = { kind: 'suggest', say: "I'd drop the sorry. Want that?", draft: { subject: '', body: 'Changed by the offer.' } };
    const t = await drafted('Sorry, lunch Friday.', { reviewDraft: async () => offer });
    await t.say('does that sound alright to you');
    t.assistant.composer.invalidateReview(); // an interruption, a pause, a call
    await t.say('yes');
    expect(t.body()).toBe('Sorry, lunch Friday.');
  });

  it('an edit that arrives after they interrupted is dropped', async () => {
    let arrive: () => void = () => {};
    const slow: Partial<AiClient> = {
      reviseEmail: (d) => new Promise((resolve) => { arrive = () => resolve({ subject: d.subject, body: 'Late edit.' }); }),
    };
    const t = await drafted('Lunch Friday.', slow);
    const controller = new AbortController();
    const pending = t.assistant.handle('make it shorter', { signal: controller.signal });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    controller.abort();
    arrive();
    await pending;
    expect(t.body()).toBe('Lunch Friday.');
  });

  it('saying yes twice does not start offering to leave', async () => {
    const t = await drafted('Lunch Friday.');
    const replies = [await t.say('yes'), await t.say('yes'), await t.say('yes')];
    expect(replies[0]).toMatch(/^Not sent yet\. Just say send\. To Alex Chen\./);
    expect(replies[1]).not.toBe(replies[0]);
    expect(replies.join(' ')).not.toMatch(/leave it/);
    expect(t.mail.sent).toHaveLength(0);
  });
});

describe('after an interrupted turn', () => {
  it('a new recipient is still looked up', async () => {
    const t = await drafted('Lunch Friday.');
    const controller = new AbortController();
    await t.assistant.handle('yes', { signal: controller.signal });
    controller.abort();
    expect(await t.say('send it to priya instead')).toMatch(/To Priya Rao\./);
  });
});

describe('a new recipient is not greeted by the old name', () => {
  it('uses the new name', async () => {
    const t = await drafted('Hey Alex, lunch Friday.');
    expect(await t.say('send it to priya instead')).toMatch(/To Priya Rao\..*Hey Priya, lunch Friday\./);
    expect(t.mail.sent).toHaveLength(0);
  });

  it('leaves a greeting that names nobody', async () => {
    const t = await drafted('Hi all, lunch Friday.');
    await t.say('send it to priya instead');
    expect(t.body()).toBe('Hi all, lunch Friday.');
  });
});

describe('exact words', () => {
  it('takes them as dictated, with no AI', async () => {
    let calls = 0;
    const t = await drafted('unused', { draftEmail: async () => { calls++; return { subject: 'x', body: 'Polished.' }; } },
      'write exactly: stop calling me, send nothing else');
    expect(t.body()).toBe('Stop calling me, send nothing else.');
    expect(calls).toBe(0);
    expect(t.mail.sent).toHaveLength(0);
  });

  it('replaces a draft under review, and undo brings it back', async () => {
    const t = await drafted('Lunch Friday.');
    await t.say('use my exact words: I will not be there');
    expect(t.body()).toBe('I will not be there.');
    await t.say('undo');
    expect(t.body()).toBe('Lunch Friday.');
  });

  it('"say exactly when" is a request, not the words', async () => {
    const t = await drafted('Lunch Friday.', revising('Lunch Friday at noon.'));
    await t.say('say exactly when we should meet');
    expect(t.body()).toBe('Lunch Friday at noon.');
  });

  it('quoted commands stay part of the message', async () => {
    const t = await drafted('unused', { draftEmail: async ({ dictation }) => ({ subject: 'x', body: dictation }) }, 'tell her to stop calling');
    expect(t.body()).toBe('tell her to stop calling');
  });
});

describe('meaning survives an edit, or they are told', () => {
  it.each([
    ['I cannot come.', 'I would love to come!', /took out a “not” or “no”/],
    ['Dinner costs fifteen dollars.', 'Dinner costs fifty dollars.', /the draft says fifty/],
    ['Lunch on June third.', 'Lunch on July third.', /the draft says July/],
    ['Lunch Friday.', "Lunch Friday. I'll pay.", /the draft says “I'll pay”/],
    ['My car is broken.', 'Your car is broken.', /“your car” where you said “my car”/],
  ])('warns when "%s" becomes "%s"', async (before, after, warning) => {
    const t = await drafted(before, revising(after));
    expect(await t.say('make it warmer')).toMatch(warning);
  });

  it.each([
    ['I cannot come.', "I won't be able to make it, sorry.", 'make it warmer'],
    ['I cannot come on Friday. Sorry.', 'Friday works for me.', 'take out the part about not coming'],
    ["I don't want the blue one.", 'I want the red one.', 'say I want the red one instead'],
    ['Lunch Friday.', 'Lunch Friday. I will bring cake.', 'add that I will bring cake'],
    ['Got her gift.', 'I got your gift.', 'make it warmer'],
  ])('stays quiet when "%s" becomes "%s" as asked', async (before, after, request) => {
    const t = await drafted(before, revising(after));
    expect(await t.say(request)).not.toMatch(/Please check this/);
  });

  it('warns when the first write-up drops the not', async () => {
    const t = await drafted('I am coming to the party.', {}, "tell alex i'm not coming to the party");
    expect(t.first).toMatch(/took out a “not” or “no”/);
  });
});
