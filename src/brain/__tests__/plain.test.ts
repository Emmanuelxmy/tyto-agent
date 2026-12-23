import { Assistant } from '../assistant';
import { asksWhatsNew, asksWhoTo, dayToChange, replyIn, saysIt, takesItBack, wantsToHear } from '../plain';
import { isExplicitSend } from '../sendWords';
import { swapIn } from '../speech';
import { makeDeps, type FakeEmail } from './fakes';

// What the phone settles by itself: no wait, no cost. Wrong here is worse than
// slow, so every rule is tried with what it must leave alone.
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
const EMAILS: FakeEmail[] = [
  { id: 'g', from: 'Greta Lund <greta@example.com>', subject: 'Pottery class', minutesAgo: 30, body: 'Hello! The kiln opens at half past six on Wednesday. It costs $42 with clay. We meet at 9 Orchard Lane. Will you bring an apron?' },
  { id: 'o', from: 'Omar Haddad <omar@example.com>', subject: 'Van', minutesAgo: 90, body: 'The van is back on Monday. Can you collect it?' },
];
function world(emails = EMAILS) {
  const asked: string[] = [];
  const ai = {
    interpret: async (t: string) => { asked.push(t); return null; },
    draftEmail: async (o: { dictation: string }) => ({ subject: 'S', body: o.dictation }),
    decideOnDraft: async (t: string) => { asked.push(t); return { kind: 'unclear' }; },
    reviewDraft: async (t: string) => { asked.push(t); return null; },
  };
  const w = makeDeps({ emails, ai } as any);
  const a = new Assistant(w.deps);
  const say = async (...lines: string[]) => {
    let last = '';
    for (const line of lines) {
      const turn = await a.handle(line);
      turn.onSpoken?.('done');
      last = turn.say;
      await flush();
    }
    return last;
  };
  return { ...w, say, asked };
}

describe('the words of a reply', () => {
  it.each([
    ['answer no we are away that week', 'no we are away that week'],
    ['answer him yes that suits', 'yes that suits'],
    ['okay say yes we would love that', 'yes we would love that'],
    ['reply to her and say the blue one please', 'the blue one please'],
    ['right write back and tell him the key is under the mat', 'the key is under the mat'],
    ['tell \'em we need two more chairs', 'we need two more chairs'],
    ['ask her if the hall is heated', 'ask her if the hall is heated'],
  ])('"%s"', (said, words) => expect(replyIn(said)).toBe(words));
  it.each([
    'say that again', 'say it slower', 'say the amount again', 'say what', 'answer the first one', 'answer the question', 'reply', 'reply to her',
    'answer it later', 'say yes and send it', 'tell \'em the time she said', 'write back something nice then delete it', 'ask her', 'say no',
    'write her a nice note', 'answer his question', 'answer him later', 'write back an apology', 'answer number two',
  ])('leaves "%s" alone', (said) => expect(replyIn(said)).toBeNull());
});

describe('the open email', () => {
  it.each([
    ['when does the kiln open', /half past six/], ['what time is that then', /half past six/],
    ['how much does she charge', /\$42/], ['how much is the clay', /\$42/], ['where is it again', /Orchard Lane/],
  ])('"%s" is answered on the phone', async (q, answer) => {
    const w = world();
    await w.say('read the one from greta');
    expect(await w.say(q)).toMatch(answer);
    expect(w.asked).toEqual([]);
  });
  it.each(['when does the bakery open', 'how much is the parking', 'how much is my half', 'when is it and how much', 'when is the other one', 'when is omar back'])(
    '"%s" goes to the AI', async (q) => {
      const w = world();
      await w.say('read the one from greta', q);
      expect(w.asked).toEqual([q]);
    });
  it('"where was I" is not asking for the address', async () => {
    const w = world();
    expect(await w.say('read the one from greta', 'where was i')).not.toMatch(/^“/);
  });
  it('is never guessed at when it does not say', async () => {
    const w = world([{ id: 'x', from: 'Greta Lund <greta@example.com>', subject: 'Hi', minutesAgo: 5, body: 'Lovely to see you. Shall we do it again?' }]);
    await w.say('read the one from greta', 'how much is it');
    expect(w.asked).toEqual(['how much is it']);
  });
  it('is answered mid-reply too, and the reply is kept', async () => {
    const w = world();
    await w.say('read the one from greta', 'reply saying I will bring an apron');
    expect(await w.say('when does the kiln open')).toMatch(/half past six.*still here/s);
    expect(await w.say('read it back')).toMatch(/apron/);
    expect(w.asked).toEqual([]);
  });
  it('a question that could be about the reply is left to the AI', async () => {
    const w = world();
    await w.say('read the one from greta', 'reply saying I will be at the kiln on Friday', 'when does the kiln open');
    expect(w.asked).toContain('when does the kiln open');
  });
});

describe("somebody's email, with the apostrophe left out", () => {
  it('is found', async () => {
    const w = world();
    expect(await w.say('read omars')).toMatch(/van is back/);
    expect(await w.say('read me gretas email')).toMatch(/kiln/);
    expect(w.asked).toEqual([]);
  });
  it('a name that ends in s is still that name', async () => {
    const w = world([{ id: 'c', from: 'Chris Webb <c@example.com>', subject: 'Bike', minutesAgo: 5, body: 'Bike is fixed.' }, ...EMAILS]);
    expect(await w.say('read chris')).toMatch(/Bike is fixed/);
  });
});

it.each(["hiya what's in", 'any post today', 'has anyone', "who's emailed me", "right then what's arrived"])('"%s"', (s) => expect(asksWhatsNew(s)).toBe(s !== 'has anyone'));
it.each(["what's in the attachment", 'anything from omar', "what's new with omar", 'who wrote that', 'anything else', "who's written about the van"])('"%s" is not "what\'s new"', (s) => expect(asksWhatsNew(s)).toBe(false));

describe('about their own draft', () => {
  it.each(["let's hear it", 'can i hear that again', 'read me what i have so far', 'read that out', 'run it by me again', 'what have you got so far', 'what does my reply say'])(
    '"%s" reads it back', (s) => expect(wantsToHear(s)).toBe(true));
  it.each(['read it and send it', "don't read it", 'read the email from omar', 'tell him that', 'what does she say', 'let me hear omar', 'what have you got from omar', 'tell me what she said'])(
    '"%s" does not', (s) => expect(wantsToHear(s)).toBe(false));
  it.each(["who's that going to now", 'who are you sending it to', 'what address is it going to', 'whos this for'])('"%s" asks who', (s) => expect(asksWhoTo(s)).toBe(true));
  it.each(['who else is going', 'send it to who i said', "who's going to the party", 'who is it from', 'is it going to omar'])('"%s" does not', (s) => expect(asksWhoTo(s)).toBe(false));
  it.each(['um undo that', 'forget the last thing i said', 'scrap the last bit i said'])('"%s" takes the change back', (s) => expect(takesItBack(s)).toBe(true));
  it.each(['forget it', 'scrap it', 'forget what she said', 'undo the archive'])('"%s" does not', (s) => expect(takesItBack(s)).toBe(false));
  it.each([['does it say monday', 'monday'], ['is it still saying the red one', 'red one'], ['does it say how much', null], ['does it say when', null], ['does it say red or blue', null], ['does it say she is coming', null]])(
    '"%s"', (s, words) => expect(saysIt(s as string)).toBe(words));

  it('one day changes and nothing else does', async () => {
    const w = world();
    await w.say('read the one from greta', 'reply saying I can meet Thursday near the library and bring two aprons');
    expect(await w.say('no make it tuesday')).toContain('I can meet Tuesday near the library and bring two aprons');
    expect(w.asked).toEqual([]);
    await w.say('send');
    expect(w.mail.sent[0].msg.body).toContain('I can meet Tuesday near the library and bring two aprons');
  });
  it.each([
    ['make it friday', 'Monday or Tuesday is fine'], ['make it friday', 'See you Thursday the 29th'], ['make it friday', 'See you Thursday 3 March'], ['make it friday', 'I am free on Thursdays'],
    ['make it friday', 'See you soon'], ['make it friday at two', 'See you Thursday'], ['make it friday and add thanks', 'See you Thursday'], ['is it friday', 'See you Thursday'], ['make it friday', 'Thursday, so tomorrow'],
  ])('"%s" is left to the AI for "%s"', (s, body) => expect(dayToChange(s, body)).toBeNull());

  it('hearing it again is what lets "send" count, however it was asked for', async () => {
    const w = world();
    await w.say('read the one from greta', 'reply saying yes I will', 'can i hear that again', 'send');
    expect(w.mail.sent).toHaveLength(1);
  });
});

describe('a question before dictating', () => {
  const SELVI: FakeEmail[] = [{ id: 's', from: 'Selvi Raj <selvi@example.com>', subject: 'Blouse', minutesAgo: 60, body: 'The blouse is ready. My charge for stitching is 450 rupees. Come after four.' }];
  const people = { selvi: [{ name: 'Selvi Raj', email: 'selvi@example.com', score: 9 }] };
  const start = async (emails: FakeEmail[]) => {
    const w = makeDeps({ emails, people, ai: { draftEmail: async (o: any) => ({ subject: 'S', body: o.dictation }) } } as any);
    const a = new Assistant(w.deps);
    const say = async (t: string) => { const r = await a.handle(t); r.onSpoken?.('done'); return r; };
    await say('email selvi');
    return { ...w, say };
  };
  it('is answered from their email, and dictation carries on', async () => {
    const w = await start(SELVI);
    const t = await w.say('first what did she charge for stitching');
    expect(t.say).toMatch(/450 rupees.*Go ahead/s);
    expect(t.listen).toBe('dictation');
    expect((await w.say('please make the sleeve longer')).say).toMatch(/To Selvi Raj.*please make the sleeve longer/is);
  });
  it('says so when there is no email to look in', async () => {
    expect((await (await start([])).say('wait what did she charge')).say).toMatch(/don't have an email from Selvi Raj.*Go ahead/);
  });
  it('without that first word it is something to write', async () => {
    expect((await (await start(SELVI)).say('what did she charge for stitching')).say).toMatch(/what did she charge/i);
  });
});

describe("why won't it go", () => {
  it.each(["why won't it go", "how come it hasn't sent", 'why has it not gone yet'])('"%s" gets the reason, and "send" still works', async (q) => {
    const w = world();
    await w.say('read the one from greta', 'reply saying yes I will');
    expect(await w.say(q)).toMatch(/waiting for you/);
    await w.say('send');
    expect(w.mail.sent).toHaveLength(1);
  });
});

describe('from a second look at how people talk', () => {
  it('a reason after the new word is not written in', () => {
    expect(swapIn('change thirty two to thirty i already paid him two')).toBeNull();
    expect(swapIn('change devon to rohan he is free monday')).toBeNull();
    expect(swapIn('change thirty two to thirty')).toEqual({ from: 'thirty two', to: 'thirty' });
    expect(swapIn('change sleepy to quiet')).toEqual({ from: 'sleepy', to: 'quiet' });
  });
  it('"write to them" answers the open email', () => {
    expect(replyIn('write to them hello orla monday morning is good for me')).toBe('hello orla monday morning is good for me');
    expect(replyIn('write to them about the bill')).toBeNull();
    expect(replyIn('write to him a nice note')).toBeNull();
  });
  it.each(["yes ma'am that's fine send it", 'that sounds just right go ahead and send it', "yeah that's straight send it", 'yes that right send it', 'yes go send', 'yep flick it off send', 'send it too'])('"%s" is a send', (said) => {
    expect(isExplicitSend(said)).toBe(true);
  });
  it.each(['okay can send already', "can't send it", 'go', 'go to the next one', 'yep send her', 'that right', 'no man send it', 'go back and send it', 'send it to too', 'that sounds just wrong send it', 'flick it off', 'man send it tomorrow'])('"%s" is not', (said) => {
    expect(isExplicitSend(said)).toBe(false);
  });
  it('a word can be changed before Tyto knows who it is for', async () => {
    const w = makeDeps({ emails: [] } as any);
    const a = new Assistant(w.deps);
    await a.handle('email zebedee and say he has been a bit sleepy lately');
    const t = await a.handle('change sleepy to quiet');
    expect(t.say).toMatch(/he has been a bit quiet lately.*Who should it go to/i);
    expect(w.mail.sent).toHaveLength(0);
  });
});

describe('an answer that is there in other words', () => {
  const ask = async (q: string, body: string) => {
    const w = makeDeps({ emails: [{ id: 'a', from: 'Abena Owusu <abena@example.com>', subject: 'Venue viewing', minutesAgo: 60, body }], ai: { interpret: async () => ({ command: q.includes('who') ? { kind: 'look', text: 'living', also: ['tenant', 'lodger'] } : { kind: 'look', text: 'place', also: ['address', 'at', 'venue'] } }) } } as any);
    const a = new Assistant(w.deps);
    (await a.handle('read the one from abena')).onSpoken?.('done');
    return (await a.handle(q)).say;
  };
  it('gives the address when asked where', async () => {
    expect(await ask('where exactly is the place', "The hall can be viewed on Saturday at 10am. It's the Palm Court, 14 Cedar Road, behind the filling station. They want half as deposit.")).toMatch(/14 Cedar Road/);
  });
  it('never says it is missing when it could be there', async () => {
    const said = await ask("and who's living there", "The room is still going. You'd be flatting with me, Jess and a greyhound called Noodle.");
    expect(said).toMatch(/could be missing it/);
  });
});
