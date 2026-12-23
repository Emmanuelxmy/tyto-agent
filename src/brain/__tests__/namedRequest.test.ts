import { Assistant } from '../assistant';
import { namedRequest } from '../namedRequest';
import { makeDeps } from './fakes';

const MAIL = [
  { id: 'o', from: 'Owen Gallagher <owen@example.com>', subject: 'Venue details', body: 'The room holds 80 seated. Set-up can start from 3pm.', minutesAgo: 180 },
  { id: 'g', from: 'Iron Gym <hello@irongym.example.com>', subject: 'We miss you', body: 'Come back for half price.', minutesAgo: 300 },
  { id: 'k', from: 'Keisha Monroe <keisha@example.com>', subject: 'cuts', body: 'Can you do 3 cuts Saturday 10am?', minutesAgo: 60 },
];

function setup(emails = MAIL) {
  const interpret = jest.fn(async () => null);
  const d = makeDeps({ emails });
  d.deps.ai = { ...d.deps.ai, interpret } as never;
  const a = new Assistant(d.deps);
  const say = async (...lines: string[]) => { let out = ''; for (const l of lines) { const t = await a.handle(l); t.onSpoken?.('done'); out = t.say; } return out; };
  return { say, d, interpret };
}

describe('a plain request about somebody who has written needs no AI', () => {
  it.each([
    ['read owen', /^From Owen Gallagher/], ["read me owen's", /^From Owen Gallagher/], ["read owen's thing", /^From Owen Gallagher/], ["read me owen's one", /^From Owen Gallagher/],
    ["what's keisha said", /^Keisha Monroe wrote/], ['yo what keisha sayin', /^Keisha Monroe wrote/], ["what's in from keisha", /^Keisha Monroe wrote/],
    ['what did keisha send', /^Keisha Monroe wrote/], ['has keisha sent anything', /^Keisha Monroe wrote/],
  ])('"%s"', async (said, hears) => {
    const { say, interpret } = setup();
    expect(await say(said)).toMatch(hears);
    expect(interpret).not.toHaveBeenCalled();
  });

  it('a reply with the words given is written and read back, never sent', async () => {
    const { say, d, interpret } = setup();
    expect(await say('answer owen tell him we would like to book')).toMatch(/^Your reply to Owen Gallagher\. .*would like to book/);
    expect(interpret).not.toHaveBeenCalled();
    expect(d.mail.sent).toEqual([]);
  });

  it('binning one Tyto has mentioned is still asked about first', async () => {
    const { say, d, interpret } = setup();
    expect(await say("what's new", 'bin the gym one')).toMatch(/^Move Iron Gym's email, We miss you, to the trash\?$/);
    expect(interpret).not.toHaveBeenCalled();
    expect(d.mail.actions.filter((x) => x.startsWith('trash'))).toEqual([]);
  });
});

describe('anything not certain is left to the AI', () => {
  it.each([
    'read zebedee', "what's zebedee said", 'bin the gym one', // nobody of that name, or nothing mentioned yet
    'read owen and archive it', 'read owen no wait keisha', 'what did owen say about parking', 'reply to owen say yes and archive it',
    'reply to owen say yes please and send it tomorrow', 'answer owen tell him the time she gave works',
  ])('"%s"', async (said) => {
    const { say, d, interpret } = setup();
    await say(said);
    expect(interpret).toHaveBeenCalledTimes(1);
    expect(d.mail.sent).toEqual([]);
  });

  it('a name in somebody else\'s subject is not them, when they have written too', async () => {
    const { say, interpret } = setup([{ id: 's', from: 'Sue Park <sue@example.com>', subject: "Owen's party", body: 'Are you coming?', minutesAgo: 5 }, ...MAIL.map((m) => ({ ...m, unread: false }))]);
    await say("what's new", 'read owen');
    expect(interpret).toHaveBeenCalledTimes(1);
  });

  it('Gmail failing halfway is not the end of the request', async () => {
    const { say, d, interpret } = setup();
    d.deps.mail.summaries = async () => { throw new Error('offline'); };
    await say('read owen');
    expect(interpret).toHaveBeenCalledTimes(1);
  });

  it('asks which when two people have the name', async () => {
    const { say } = setup([...MAIL, { id: 'o2', from: 'Owen Price <owen.price@example.com>', subject: 'Flat', body: 'It is still free.', minutesAgo: 20 }]);
    expect(await say('read owen')).toMatch(/^Owen Price or Owen Gallagher\?$|^Owen Gallagher or Owen Price\?$/);
  });

  it.each(['read the last one', 'archive the other one', 'read the new one', 'bin the big one', 'read me the draft', "what's he said", 'what did they send', 'read the attachment', 'what day', "read today's", 'archive that one'])('"%s" names nobody', (said) => {
    expect(namedRequest(said)).toBeNull();
  });
});

it.each(['reply to sarah saying the same as before', 'answer tom tell him what i said last time', 'read the same one', 'read the one from before'])(
  'leaves "%s" to whoever knows what was said before', (said) => expect(namedRequest(said)).toBeNull());
