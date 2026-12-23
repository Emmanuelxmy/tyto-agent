import type { Interpreted } from '../../ai/client';
import { Assistant } from '../assistant';
import { clocksIn } from '../details';
import { pickDescribed } from '../references';
import { reported } from '../reported';
import { almostSend, isExplicitSend } from '../sendWords';
import { makeDeps, type FakeEmail } from './fakes';

// Failures from sixty conversations nobody had seen while the app was changed.
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
function world(emails: FakeEmail[], ai: object = {}, people: object = {}) {
  const w = makeDeps({ emails, people, ai } as any);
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
  return { ...w, say, assistant: a };
}
const reads = (by: Record<string, Interpreted>) => ({ interpret: async (t: string) => by[t] ?? null });

describe('sending, in their own way', () => {
  it.each(['send it bud', 'send it chuck', 'send it cariad', 'send it innit', 'send it once more', 'off it goes send it', 'yes this one send', 'now you send it', 'send that awa'])(
    '"%s" sends', (s) => expect(isExplicitSend(s)).toBe(true));
  it.each(['send it tomorrow', 'send it bud tomorrow', "don't send it bud", 'send it to chuck', 'send bud', 'send love', 'send chuck', 'send it but', 'send it butt', 'send it not', 'send it when i say', 'send it later bud', 'send it once'])(
    '"%s" does not', (s) => expect(isExplicitSend(s)).toBe(false));
  it.each(['send it sunshine', 'send it big man'])('"%s" is told the word, and nothing goes', (s) => {
    expect(isExplicitSend(s)).toBe(false);
    expect(almostSend(s)).toBe(true);
  });
  it.each(['send it tomorrow', 'send it but', 'send it instead', 'send it monday', 'send it to alex', 'send it at nine', 'send it not', 'send it again', 'send it on friday', 'send it when ready'])(
    '"%s" is still taken as a condition', (s) => expect(almostSend(s)).toBe(false));

  it.each(['yalla send it', 'canny now send it', 'now you can send it', 'perfect you send it', 'send lah', 'yes po please send it now', 'try again please send it'])(
    '"%s" sends', (s) => expect(isExplicitSend(s)).toBe(true));
  it.each(['did you send it', "you can't send it", "you don't send it", 'can you send it tomorrow', 'try again', 'you'])(
    '"%s" does not send', (s) => expect(isExplicitSend(s)).toBe(false));

  it('an unknown word costs one more "send", and only that', async () => {
    const w = world([{ id: 'a', from: 'Rhodri Vale <r@example.com>', subject: 'Match', minutesAgo: 9, body: 'Want a lift?' }]);
    await w.say('read the one from rhodri', 'reply saying yes please');
    expect(await w.say('send it sunshine')).toMatch(/^Not sent yet\. Just say send\. Your reply to Rhodri Vale/);
    expect(w.mail.sent).toHaveLength(0);
    await w.say('send');
    expect(w.mail.sent).toHaveLength(1);
  });
});

it('a correction said while Tyto asks which email is not lost', async () => {
  const asked: string[] = [];
  const w = world([
    { id: 'v', from: 'Harbourside Vets <desk@vets.example.com>', subject: 'Biscuit: dental and booster', minutesAgo: 60, body: 'Which day suits for the booster?' },
    { id: 'g', from: 'Garden Centre <hi@garden.example.com>', subject: 'Members week', minutesAgo: 90, body: 'Ten percent off.' },
  ], {
    ...reads({
      'read me the one from the bets': { command: { kind: 'find', sender: 'the bets' } },
      'Reply and say yes to the rooster on Friday': { command: { kind: 'reply', body: 'yes to the rooster on Friday' } },
      'Not rooster. Booster. B for Bravo. Booster.': { command: { kind: 'find', about: 'booster' } },
    }),
    reviewDraft: async (t: string) => { asked.push(t); return null; },
    decideOnDraft: async (t: string) => { asked.push(t); return { kind: 'revise', instruction: t }; },
  });
  await w.say('read me the one from the bets', 'Reply and say yes to the rooster on Friday', 'Not rooster. Booster. B for Bravo. Booster.');
  expect(asked.join()).toMatch(/not rooster/i);
});

it('starting to write to somebody and then replying leaves no empty draft behind', async () => {
  const w = world([{ id: 'n', from: 'Peter Novak <pn@example.com>', subject: 'Key', minutesAgo: 60, body: 'I found the key.' }], {}, {
    peter: [{ name: 'Peter Lang', email: 'pl@example.com', score: 5 }, { name: 'Peter Novak', email: 'pn@example.com', score: 5 }],
  });
  await w.say('I want to write to Peter', 'read the one from novak', 'reply saying thank you');
  expect(await w.say('send')).toBe('Sent to Peter Novak.');
});

const MEETING: FakeEmail[] = [
  { id: 'g', from: 'Mr Gauthier <gauthier@school.example.com>', subject: 'Parent night', minutesAgo: 120, body: "Could you do Wednesday at 5:40 or 7:10 to discuss Noor's reading?" },
  { id: 't', from: 'Transit Accessible <booking@ride.example.com>', subject: 'Ride confirmed', minutesAgo: 240, body: 'Your Wednesday ride picks you up at 4:30 and returns from 6:30.' },
];
describe('a time only the other email mentions', () => {
  it('asks whose reply it is before writing, and keeps the words', async () => {
    const w = world(MEETING);
    await w.say('what did gauthier say', 'read the one from transit');
    expect(await w.say("reply I'll take the five forty")).toMatch(/Gauthier or Transit Accessible\?/);
    expect(await w.say('gauthier')).toMatch(/Your reply to Mr Gauthier\. .*five forty/i);
  });
  it('says nothing when the open email has that time, or nobody does', async () => {
    const w = world(MEETING);
    await w.say('what did gauthier say', 'read the one from transit');
    expect(await w.say('reply four thirty is fine')).toMatch(/Your reply to Transit Accessible/);
    const other = world(MEETING);
    await other.say('what did gauthier say', 'read the one from transit');
    expect(await other.say('reply make it three fifteen')).toMatch(/Your reply to Transit Accessible/);
  });
  it('clock times however they are put', () => {
    expect(clocksIn('5:40 or 7.10, not £4.50')).toEqual(['5:40', '7:10']);
    expect(clocksIn("I'll take the five forty")).toEqual(['5:40']);
    expect(clocksIn('twelve oh five')).toEqual(['0:5']);
    expect(clocksIn('forty five people at nine')).toEqual([]);
  });
});

describe('choosing by what somebody is', () => {
  const m = (name: string, subject: string): any => ({ from: { name, email: 'x@y.com' }, subject });
  it('"the plumber greene" is Greene Plumbing', () => {
    const options = [{ m: m('Green Lawn Co', 'Invoice September'), body: 'Two cuts.' }, { m: m('Greene Plumbing', 'Invoice 2291'), body: 'Water heater valve.' }];
    expect(pickDescribed(options, '', 'the plumber greene', [])).toEqual({ i: 1, sure: true });
  });
  it('one on offer, and words for somebody else in them', async () => {
    const w = world([{ id: 'k', from: 'Kennels <stay@kennels.example.com>', subject: 'Collection', minutesAgo: 60, body: 'Who is picking him up?' }], reads({
      'any news on my fella': { command: { kind: 'gist', sender: 'my fella' } },
      'right say Tadhg will collect him at eleven': { command: { kind: 'reply', body: 'Tadhg will collect him at eleven' } },
    }));
    expect(await w.say('any news on my fella')).toMatch(/Kennels/);
    expect(await w.say('right say Tadhg will collect him at eleven')).toMatch(/Your reply to Kennels\. .*Tadhg/);
  });
});

it('words for "the maintenance people" are found an address, or kept while Tyto asks', async () => {
  const w = world([{ id: 'p', from: 'Property Desk <office@aspen.example.com>', subject: 'How to report repairs', minutesAgo: 60, body: 'Email us.' }], reads({
    'I need to email the maintenance people': { command: { kind: 'compose', to: 'the maintenance people', also: ['repairs'] } },
  }));
  expect(await w.say('I need to email the maintenance people')).toMatch(/This might be it\. (?:Replying|Your reply) to Property Desk/);
});

describe('while an answer is being written', () => {
  const ROSIE: FakeEmail[] = [
    { id: 'r', from: 'Rosie Okafor <rosie@example.com>', subject: 'Stag do', minutesAgo: 90, body: 'York, 14 November. In or out?', cc: 'Ben Ilori <ben@example.com>' } as any,
    { id: 't', from: 'Train Alerts <noreply@rail.example.com>', subject: 'Delay repay', minutesAgo: 60, body: 'Claim now.' },
  ];
  it('"is Ben on it" is about who else got it', async () => {
    const w = world(ROSIE);
    await w.say('read the one from rosie', "reply saying I'm in");
    const said = await w.say('is Ben on it');
    expect(said).toMatch(/Ben Ilori copied\. Your reply goes only to Rosie Okafor\./);
  });
  it('"what\'s that say" is the draft just read', async () => {
    const w = world(ROSIE);
    await w.say('read the one from rosie', "reply saying I'm in");
    expect(await w.say("what's that say")).toMatch(/Your reply to Rosie Okafor/);
  });
  it('"the number eight" settles a number in the draft, and it can still be sent', async () => {
    const w = world(ROSIE);
    await w.say('read the one from rosie', 'reply saying there will be eight of us');
    expect(await w.say('the number eight')).toBe('Yes, it says eight.');
    await w.say('send');
    expect(w.mail.sent).toHaveLength(1);
  });
  it('"what did I just tell her", once it has gone', async () => {
    const w = world(ROSIE, reads({ 'what did I just tell her': { command: { kind: 'resume_draft' } } }));
    await w.say('read the one from rosie', "reply saying I'm in", 'send');
    expect(await w.say('what did I just tell her')).toMatch(/You told Rosie Okafor: “.*I'm in\.?” It's been sent\./);
  });
});

describe('questions about an email', () => {
  it('who a doubtful one came from is its address, not its words', async () => {
    const w = world([{ id: 'p', from: 'Parcel Fees <help@parcel-held.example.com>', subject: 'Action needed', minutesAgo: 60, body: 'Your parcel is held.' }], reads({
      'what address did the parcel one come from': { command: { kind: 'look', text: 'parcel' } },
    }));
    expect(await w.say('check my email', 'what address did the parcel one come from')).toMatch(/help@parcel-held\.example\.com/);
  });
  it('"when is the bonfire" is answered from the line about it', async () => {
    const w = world([{ id: 'e', from: 'Residents Association <chair@estate.example.com>', subject: 'Update', minutesAgo: 60, body: 'Bins will be painted. Bonfire night will not be held on the green this year. Can you open up on Thursday at 6.45?' }], reads({
      'when is bonfire thing': { command: { kind: 'ask', aspect: 'when', about: 'bonfire' } },
    }));
    await w.say('read the one from residents association');
    const said = await w.say('when is bonfire thing');
    expect(said).toMatch(/will not be held/);
    expect(said).not.toMatch(/6\.45/);
  });
  it('a question it cannot turn round is quoted', () => expect(reported('Is the gate wide enough?', 'Sean')).toBeNull());
});
