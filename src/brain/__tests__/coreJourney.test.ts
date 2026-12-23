import type { AiClient } from '../../ai/client';
import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { type FakeEmail, makeDeps, NOW } from './fakes';

// The one journey Tyto has to get right: find an email, understand it, reply,
// change the reply by talking, hear it, send it. Each test here is something
// that went wrong when that journey was played through build 34.

const SARAH: FakeEmail = {
  id: 's1', from: 'Sarah Whitlock <sarah.whitlock@example.com>', subject: 'Supper next week', minutesAgo: 95,
  body: "Hi Tom, it was lovely to see you at the choir. Would you like to come round for supper next week? I was thinking Thursday at half past six, at our house on Elm Road. Let me know if that suits, and tell me if there is anything you can't eat. Sarah",
};
const BOILER: FakeEmail = {
  id: 's2', from: 'Beacon Housing <repairs@beaconhousing.example.com>', subject: 'Boiler service', minutesAgo: 240,
  body: 'Dear Mr Hale, your annual boiler service is booked for Tuesday 27 October between 9am and 1pm. Please make sure an adult is home. Reply to this email if you need another day.',
};

type Review = NonNullable<AiClient['reviewDraft']>;
function setup(review: Partial<Record<string, any>> = {}, emails: FakeEmail[] = [SARAH, BOILER], ai: Partial<AiClient> = {}) {
  const asked: string[] = [];
  const made = makeDeps({
    emails,
    ai: {
      canReview: () => true,
      draftEmail: async ({ dictation }: any) => ({ subject: 'Hello', body: dictation.charAt(0).toUpperCase() + dictation.slice(1) + '.' }),
      reviewDraft: (async (remark: string) => { asked.push(remark); const r = review[remark]; return typeof r === 'function' ? r() : r ?? null; }) as unknown as Review,
      ...ai,
    } as Partial<AiClient>,
  });
  const a = new Assistant(made.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    await turn.after?.();
    return turn.say;
  };
  const reply = async () => {
    await say('what does sarah whitlock want');
    return say("tell her thursday works and i'm looking forward to it");
  };
  return { ...made, a, say, reply, asked };
}
const lose = (made: ReturnType<typeof setup>, recorded: boolean) => made.mail.onSend(async (msg, thread) => {
  if (recorded) made.mail.recordServerAccepted(msg, thread);
  throw new GmailError('network', 0);
});

describe('a send Gmail did not confirm', () => {
  const ASKING = ['did it go', 'did that go', 'has it gone', 'wait did it send', 'did my reply go', 'was that sent', 'did you send it', 'so has that been sent', 'did it work'];
  it.each(ASKING)('"%s" looks in Sent instead of guessing', async (words) => {
    const t = setup({ [words]: { kind: 'question', say: "Not yet, it's still waiting for you to say send." } });
    await t.reply();
    // Sent doesn't list it straight away.
    const search = t.deps.mail.search;
    t.deps.mail.search = async (q, max) => (q.includes('in:sent') || q.includes('rfc822msgid') ? [] : search(q, max));
    lose(t, true);
    expect(await t.say('send it')).toMatch(/can't tell if that sent/);
    t.deps.mail.search = search;
    const said = await t.say(words);
    expect(said).toMatch(/it did go/i);
    expect(said).not.toMatch(/not yet|hasn't/i);
    expect(t.a.composer.active).toBe(false);
    expect(t.mail.sent).toHaveLength(1);
  });

  it.each(['send it again', 'send it', 'try again', 'try sending it again'])('"%s" checks Sent first, so there are never two', async (words) => {
    const t = setup();
    await t.reply();
    const search = t.deps.mail.search;
    t.deps.mail.search = async (q, max) => (q.includes('in:sent') || q.includes('rfc822msgid') ? [] : search(q, max));
    lose(t, true);
    await t.say('send it');
    t.deps.mail.search = search;
    t.mail.onSend(null);
    expect(await t.say(words)).toMatch(/it did go/i);
    expect(t.mail.sent).toHaveLength(1);
  });

  it('is never said to have gone, or not, when Sent does not show it', async () => {
    const t = setup();
    await t.reply();
    lose(t, false);
    await t.say('send it');
    const said = await t.say('did it go');
    expect(said).toMatch(/can't be sure/);
    expect(said).not.toMatch(/it did go|hasn't been sent/i);
    expect(t.a.composer.view()?.body).toMatch(/Thursday works/);
  });
});

describe('a send that certainly failed', () => {
  const refuse = (t: ReturnType<typeof setup>) => t.mail.onSend(async () => { throw new GmailError('network', 0, '', { notSent: true }); });
  it.each(['try again', 'try that again', 'okay try it again please', 'give it another go'])('"%s" reads the reply back, ready to send', async (words) => {
    const t = setup();
    await t.reply();
    refuse(t);
    expect(await t.say('send it')).toMatch(/Nothing was sent/);
    t.mail.onSend(null);
    expect(await t.say(words)).toMatch(/Your reply to Sarah Whitlock\. Thursday works/);
    expect(t.mail.sent).toHaveLength(0);
    expect(await t.say('send it')).toBe('Sent your reply to Sarah Whitlock.');
    expect(t.mail.sent).toHaveLength(1);
  });
  it('"did it go" is a plain no', async () => {
    const t = setup();
    await t.reply();
    refuse(t);
    await t.say('send it');
    expect(await t.say('did it go')).toMatch(/^No/);
  });
});

describe('words are never thrown away by "try again"', () => {
  it('does the change that could not be reached the first time', async () => {
    let up = false;
    const t = setup({ 'make it friday and sound keen': () => (up ? { kind: 'revise', draft: { subject: '', body: 'Friday works.' } } : null) });
    await t.reply();
    expect(await t.say('make it friday and sound keen')).toMatch(/hasn't changed/);
    up = true;
    expect(await t.say('try again')).toMatch(/Friday works/);
  });
  it('starting over can be taken back', async () => {
    const t = setup();
    await t.reply();
    expect(await t.say('start over')).toMatch(/say it again|say the message again/i);
    expect(await t.say('go back')).toMatch(/Thursday works/);
  });
});

describe('while a reply is open', () => {
  it('"did I already reply to her" looks in Sent', async () => {
    const already: FakeEmail = { id: 'old', from: 'Me <me@example.com>', to: 'Sarah Whitlock <sarah.whitlock@example.com>', subject: 'Re: Supper next week', body: 'Lovely, yes please.', minutesAgo: 20, sent: true };
    const words = 'hold on check my sent mail did i already reply to her';
    const review = { [words]: { kind: 'elsewhere', wants: { command: { kind: 'check_sent' } } } };
    const yes = setup(review, [SARAH, BOILER, already]);
    await yes.reply();
    const said = await yes.say(words);
    expect(said).toMatch(/^Yes/);
    expect(said).toMatch(/20 minutes ago/);
    expect(yes.a.composer.view()?.body).toMatch(/Thursday works/);
    const no = setup(review);
    await no.reply();
    expect(await no.say(words)).toMatch(/^No.*Your reply is still here, not sent\.$/);
    const before = setup(review, [SARAH, BOILER, { ...already, minutesAgo: 60 * 24 * 9, subject: 'Choir' }]);
    await before.reply();
    expect(await before.say(words)).toMatch(/^Not since/);
  });

  it('naming the person it already goes to confirms it, with one draft and no second', async () => {
    const words = 'make sure that goes to sarah whitlock';
    const t = setup({ [words]: { kind: 'elsewhere', wants: { command: { kind: 'reply', to: 'Sarah Whitlock' } } } });
    await t.reply();
    expect(await t.say(words)).toMatch(/^Sarah Whitlock\./);
    expect(t.a.composer.parkedName).toBeFalsy();
    expect(await t.say('send it')).toBe('Sent your reply to Sarah Whitlock.');
  });

  it.each(['yeah pop that in', 'yes add that', 'ok put it in please', 'yeah stick that on the end', 'yes do that'])('"%s" takes up a suggestion', async (words) => {
    const t = setup({ 'should i say about pork': { kind: 'suggest', say: "I'd say you don't eat pork. Want that?", draft: { subject: '', body: "Thursday works. I don't eat pork." } } });
    await t.reply();
    await t.say('should i say about pork');
    expect(await t.say(words)).toMatch(/don't eat pork/);
  });

  it.each(['oh thats nice that', "that's lovely", 'yep that is great', 'oh very good'])('"%s" is approval, not a puzzle', async (words) => {
    const t = setup({ [words]: { kind: 'unclear' } });
    await t.reply();
    expect(await t.say(words)).toMatch(/just say send|the word is send/i);
    expect(t.mail.sent).toHaveLength(0);
    expect(t.asked).toHaveLength(0);
  });

  it('a spelling that is already right is confirmed', async () => {
    const t = setup();
    await t.say('what does sarah whitlock want');
    await t.say('tell her thursday works and ask if niamh can come');
    expect(await t.say("it's spelt n i a m h")).toMatch(/^Yes, that's how I have it/);
    expect(await t.say('send it')).toMatch(/^Sent/);
  });

  it('says a warning about the same word once, not on every reading', async () => {
    const t = setup({ 'make it the day after': { kind: 'revise', draft: { subject: '', body: 'Friday works.' } } });
    await t.reply();
    expect(await t.say('make it the day after')).toMatch(/draft says Friday, and I didn't hear/);
    expect(await t.say('read it back')).not.toMatch(/didn't hear/);
  });

  it('"fry day" is Friday', async () => {
    const t = setup({ 'make it fry day': { kind: 'revise', draft: { subject: '', body: 'Friday works.' } } });
    await t.reply();
    expect(await t.say('make it fry day')).not.toMatch(/didn't hear/);
  });

  it.each([['what time did she suggest again', /half past six/], ['wait what day did she say', /Thursday at half past six/], ['where is it', /Elm Road/]])('"%s" is answered from the email, on the phone', async (words, answer) => {
    const t = setup();
    await t.reply();
    expect(await t.say(words)).toMatch(answer);
    expect(t.asked).toHaveLength(0);
    expect(t.a.composer.view()?.body).toMatch(/Thursday works/);
  });
  it('a question about their own words still goes to the draft', async () => {
    const t = setup({ 'what time did i say': { kind: 'question', say: "You didn't give a time." } });
    await t.reply();
    expect(await t.say('what time did i say')).toBe("You didn't give a time.");
  });
});

describe('the main point of an email', () => {
  it('includes when, if the question itself leaves it out', async () => {
    const t = setup();
    const said = await t.say('what does sarah whitlock want');
    void said;
    const gist = setup();
    expect(await gist.say('anything from sarah whitlock')).toMatch(/supper next week.*Thursday at half past six/);
    const boiler = setup();
    expect(await boiler.say('anything from beacon housing')).toMatch(/Tuesday 27 October between 9am and 1pm/);
  });
  it('is not padded when the question already says when', async () => {
    const t = setup({}, [{ ...SARAH, body: 'Hi Tom, hope you are keeping well after the weekend. Could you come at 3pm on Thursday? We will be at the hall from 9am setting up all the tables and chairs.' }]);
    expect(await t.say('anything from sarah whitlock')).not.toMatch(/9am/);
  });
});

it('"what did I say to her" reads what was sent', async () => {
  const words = 'what did i say to her';
  const t = setup({}, [SARAH, BOILER], { interpret: async () => ({ command: { kind: 'check_sent', to: 'Sarah' } }) } as any);
  await t.reply();
  await t.say('send it');
  expect(await t.say(words)).toMatch(/Thursday works and i'm looking forward/i);
});
void NOW;
