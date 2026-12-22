import type { AiClient, Draft } from '../../ai/client';
import type { MailMessage } from '../../gmail/api';
import { Assistant } from '../assistant';
import { blankOut, choose, couldBe, detailsIn, fill, hasBlank, hintsFor } from '../details';
import { makeDeps, type FakeEmail } from './fakes';

const NOW = new Date(2026, 5, 10, 12).getTime(); // a Wednesday
const mail = (body: string, daysAgo = 0): MailMessage => ({
  id: 'x', threadId: 't', messageId: '<x>', references: '', subject: 'S', from: { name: 'Sarah Jones', email: 's@x.example' }, replyTo: null,
  date: NOW - daysAgo * 86400000, body,
} as unknown as MailMessage);
const values = (body: string, kind: string, daysAgo = 0) => detailsIn(mail(body, daysAgo), NOW).filter((d) => d.kind === kind).map((d) => d.value);

describe('finding details', () => {
  it.each([
    ['Shall we say 4:30pm at the café?', ['4:30pm']], ['Meet at half seven then.', ['half seven']], ['Can we make it at four instead of at three?', ['four']],
    ['Kick-off is at 8.', ['8']], ['I have two dogs and 3 cats.', []], ['Lunch at noon?', ['noon']],
  ])('times in "%s"', (body, want) => expect(values(body, 'time')).toEqual(want));
  it.each([
    ['It will be £42.50 in all.', ['£42.50']], ['Total 42 dollars.', ['42 dollars']], ['It is $1,200, not $900.', ['$1,200']], ['See you at 4.', []],
  ])('amounts in "%s"', (body, want) => expect(values(body, 'amount')).toEqual(want));
  it.each([
    ['Come to 12 Elm Street.', '12 Elm Street'], ['We are in room 4B.', 'room 4B'], ['See you at the Oak Tavern.', 'the Oak Tavern'],
  ])('places in "%s"', (body, want) => expect(values(body, 'place')).toContain(want));
  it('does not call a day or a month a place', () => expect(values('See you in December, or on Friday. I will come to Monday club.', 'place')).toEqual([]));

  it('says a relative day as it is now, or not at all', () => {
    expect(values('See you tomorrow.', 'day')).toEqual(['tomorrow']);
    expect(values('See you tomorrow.', 'day', 1)).toEqual(['today']);
    expect(values('See you tomorrow.', 'day', 2)).toEqual(['9 June']);
    expect(values('See you Friday.', 'day', 1)).toEqual(['Friday']);
    expect(values('See you Friday.', 'day', 10)).toEqual(['5 June']);
    expect(values('See you next Friday.', 'day', 3)).toEqual([]);
  });
});

describe('filling blanks', () => {
  const m = mail('The train gets in at 4:30pm. Dinner is at 7pm. The boiler man is coming on Thursday.');
  it('uses the word they used to tell two apart, and otherwise leaves it open', () => {
    expect(fill('We arrive at [email time: train].', m, NOW).text).toBe('We arrive at 4:30pm.');
    const both = fill('See you at [email time].', m, NOW);
    expect(both.open?.options).toEqual(['4:30pm', '7pm']);
    expect(hasBlank(both.text)).toBe(false);
  });
  it('quotes the sender, never retells', () => {
    expect(fill('Sarah said: [email words: boiler]', m, NOW).text).toBe('Sarah said: “The boiler man is coming on Thursday.”');
    expect(fill('Sarah said: [email words: roof]', m, NOW).open?.options).toEqual([]);
  });
  it('goes back to a blank, even when only part of it is left', () => {
    const filled = [{ blank: '[email place]', value: '12 Elm Street' }];
    expect(blankOut('Come to 12 Elm Street.', filled, '')).toBe('Come to [email place].');
    expect(blankOut('Come to 14 Elm Street.', filled, 'make it 14')).not.toMatch(/Elm/);
  });
  it.each([['the second one', '7pm'], ['seven', '7pm'], ['four thirty', '4:30pm'], ['7pm', '7pm'], ['the last one', '7pm'], ['the blue one', null]])('"%s" picks %s', (said, want) => {
    expect(choose(['4:30pm', '7pm'], said)).toBe(want);
  });
});

describe('what the AI is told an email is like', () => {
  it('is only ever made of fixed words', () => {
    const allowed = /^(?:(?:It|mentions|no|one|two|three|several|times?|days?|amounts?|places?|phone|numbers?|links?|asks|when|how|many|or|much|where|who|offers|a|choice|an|open|question|yes-or-no|them|to|do|something|changes|cancels|plan|has|date|that|matters|looks|automated)[ ,.]*)+$/;
    for (const body of ['Can you come at 4pm or 5pm on Friday? It is £30.', 'Please pay €900 to Zorblax by 3 May. Call 020 7946 0000.', 'Hello.', 'See https://plim.example/x. The party has been cancelled.', 'What did Vexmoor say about the divorce?']) {
      expect(hintsFor(mail(body), NOW, true)).toMatch(allowed);
    }
  });
  it('gives no hint at all about illness or a death', () => {
    expect(hintsFor(mail('Dad passed away on Friday. Can you call me at 4pm?'), NOW, true)).toBe('');
  });
  it('is nothing at all unless it is switched on', () => {
    expect(hintsFor(mail('Can you come at 4pm? It is £30.'), NOW)).toBe('');
  });
});

// ─── All the way through ─────────────────────────────────────────────────────

const EMAILS: FakeEmail[] = [
  { id: 's', from: 'Sarah Vexmoor <sarah@vexmail.test>', subject: 'Zorblax plans', minutesAgo: 5,
    body: 'We could meet at 4:47pm on Saturday at the Plimsoll Tavern. The deposit is £83.20. The boiler is being replaced by Quillfeather. Does that suit?' },
  { id: 't', from: 'Tom Birch <tom@vexmail.test>', subject: 'Trains', minutesAgo: 9, body: 'I get in at 4:12pm. Dinner is at 7:51pm.' },
];
const SECRET = /4:47|4:12|7:51|saturday|plimsoll|tavern|83|boiler is|quillfeather|vexmoor|zorblax/i;

function setup(write: (dictation: string) => string, change?: (body: string, asked: string) => string) {
  const sent: string[] = [];
  const see = (...a: unknown[]) => { sent.push(JSON.stringify(a)); };
  const ai: Partial<AiClient> = {
    interpret: async (...a) => { see(...a); return null; },
    draftEmail: async (o) => { see(o); return { subject: 'Plans', body: write(o.dictation) }; },
    reviseEmail: async (...a) => { see(...a); return { subject: '', body: (change ?? ((b: string) => b))(a[0].body, a[1]) } as Draft; },
    decideOnDraft: async (...a) => { see(...a); return { kind: 'revise', instruction: a[0] }; },
    reviewDraft: async (...a) => { see(...a); return change ? { kind: 'revise', draft: { subject: a[1].subject, body: change(a[1].body, a[0]) } } : { kind: 'unclear' }; },
    canReview: () => true,
  };
  const made = makeDeps({ emails: EMAILS, ai, people: { bob: [{ name: 'Bob Hale', email: 'bob@vexmail.test', score: 9 }] } });
  const a = new Assistant(made.deps);
  const say = async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; };
  return { ...made, a, say, sent };
}

it('puts in a time the AI never sees, says where it came from, and sends it', async () => {
  const { say, mail: box, sent } = setup(() => "We'll be there at [email time] on [email day].");
  await say('read the one from sarah');
  const back = await say("reply saying we'll be there when she said");
  expect(back).toContain("We'll be there at 4:47pm on Saturday.");
  expect(back).toContain('from Sarah Vexmoor\'s email');
  expect(back).not.toMatch(/didn't hear you say/);
  expect(await say('send')).toMatch(/^Sent/);
  expect(box.sent[0].msg.body).toBe("We'll be there at 4:47pm on Saturday.");
  expect(sent.join('\n')).not.toMatch(SECRET);
  expect(sent.length).toBeGreaterThan(0);
});

it('blanks it out again whenever the draft goes back for a change', async () => {
  const { say, sent, mail: box } = setup(() => 'See you at [email time] at [email place].', (b) => `${b} Looking forward to it.`);
  await say('read the one from sarah');
  await say('reply saying see you then');
  const back = await say('could you make that a bit warmer');
  expect(back).toContain('See you at 4:47pm at the Plimsoll Tavern. Looking forward to it.');
  await say('add that i am bringing cake');
  expect(sent.join('\n')).toContain('[email time]');
  expect(sent.join('\n')).not.toMatch(SECRET);
  await say('send');
  expect(box.sent[0].msg.body).not.toMatch(/\[email/);
});

it('and still does after Tyto is closed and opened again', async () => {
  const { a, deps, sent } = setup(() => 'See you at [email time].', (b) => `${b} Thanks.`);
  const say = async (x: Assistant, line: string) => { const t = await x.handle(line); t.onSpoken?.('done'); return t.say; };
  await say(a, 'read the one from sarah');
  await say(a, 'reply saying see you then');
  const saved = JSON.parse(JSON.stringify(a.composer.save()));
  const b = new Assistant(deps);
  b.composer.load(saved);
  expect(await say(b, 'could you make that a bit warmer')).toContain('4:47pm');
  expect(sent.join('\n')).not.toMatch(SECRET);
});

it('asks which when there are two, and the answer goes straight in', async () => {
  const { say, mail: box, sent } = setup(() => 'See you at [email time].');
  await say('read the one from tom');
  expect(await say('reply saying see you then')).toBe('Which time: 4:12pm or 7:51pm?');
  await say('send');
  expect(box.sent).toHaveLength(0);
  await say('change it');
  expect(sent.join('\n')).not.toMatch(SECRET);
});

it('takes the second one when asked which', async () => {
  const { say, mail: box } = setup(() => 'See you at [email time].');
  await say('read the one from tom');
  await say('reply saying see you then');
  expect(await say('the second one')).toContain('See you at 7:51pm.');
  await say('send');
  expect(box.sent[0].msg.body).toBe('See you at 7:51pm.');
});

it('never reads out or sends a blank, whatever they say when it cannot be found', async () => {
  for (const line of ['never mind', 'send', 'read it back', 'half past nine', 'what did he say', 'the blue one please']) {
    const { say, mail: box } = setup(() => 'The number is [email number].');
    await say('read the one from tom');
    expect(await say('reply giving him the number')).toMatch(/can't find the number in Tom Birch's email\. What should I put\?/);
    expect(await say(line)).not.toMatch(/\[email/);
    await say('send');
    await say('send');
    for (const { msg } of box.sent) expect(msg.body).not.toMatch(/\[email/);
  }
});

it('tells someone else what the email said, in the sender\'s own words', async () => {
  const { say, sent, mail: box } = setup(() => 'Sarah said: [email words: boiler]');
  await say('read the one from sarah');
  expect(await say('email bob and tell him what she said about the boiler')).toContain('The boiler is being replaced by Quillfeather.');
  await say('send');
  expect(box.sent[0].msg.to).toBe('bob@vexmail.test');
  expect(sent.join('\n')).not.toMatch(/quillfeather|boiler is/i);
});

it('never keeps a detail from an email as a writing preference', async () => {
  const { say, a, sent, deps } = setup(() => 'See you at [email time].');
  deps.ai.reviewDraft = async (...x) => { sent.push(JSON.stringify(x)); return { kind: 'unclear', remember: 'Always meet at [email time].' }; };
  await say('read the one from sarah');
  await say('reply saying see you then');
  await say('i always like meeting then you know');
  await say('and it should sound like me really');
  expect(sent.join('\n')).not.toMatch(SECRET);
  expect(a.composer.active).toBe(true);
});

// ─── Found by ten conversations written by someone who hadn't seen the code ───

describe('details written the way people write them', () => {
  it.each([
    ['My first number of 2,850 assumed we could keep it. New total is 3,400 including removal, with an 850 deposit.', ['3,400', '850', '2,850']],
    ["It's 38 a head for two courses or 46 for three.", ['38', '46']], ['The two-bed is 925 a month, deposit 1,065.', ['925', '1,065']],
    ['Your quarterly rates of 412.60 are due 15 January.', ['412.60']], ['Early is 6 to 2, late is 2 to 10.', []], ['Total for 3 people at 6.30.', []],
  ])('amounts in "%s"', (body, want) => expect(values(body, 'amount').sort()).toEqual([...want].sort()));
  it.each([
    ['We could go to the Copper Kettle on Mill Row.', 'the Copper Kettle on Mill Row'], ['Your parcel is at Locker 7, Station Road. Code 5521.', 'Locker 7, Station Road'],
    ["Dinner is Friday at Rosetti's, 6:30.", "Rosetti's"], ['We are at 14 Carver Street, second floor.', '14 Carver Street'],
  ])('place in "%s"', (body, want) => expect(values(body, 'place')).toEqual([want]));
  it.each([['Your parcel is here. Code 5521.', ['5521']], ['We have opened reference BR-40817.', ['BR-40817']], ['The code is on the door.', []]])('number in "%s"', (body, want) => expect(values(body, 'number')).toEqual(want));
});

describe('which of two they mean', () => {
  const pick = (blank: string, body: string) => { const f = fill(`x ${blank}`, mail(body), NOW); return f.open ? null : f.text.slice(2); };
  it.each([
    ['[email time: later]', 'I could do half past twelve or quarter past one.', 'quarter past one'], ['[email time: afternoon]', 'I can show you at 11 or at 4:30.', '4:30'],
    ['[email day: second]', 'I can start Monday the 28th or Wednesday the 30th.', 'Wednesday the 30th'], ['[email amount: cheaper]', "It's 38 a head for two courses or 46 for three.", '38'],
    ['[email amount: deposit]', 'New total is 3,400 including removal, with an 850 deposit.', '850'], ['[email amount: deposit]', 'The two-bed is 925 a month, deposit 1,065.', '1,065'],
  ])('%s in "%s"', (blank, body, want) => expect(pick(blank, body)).toBe(want));
  it.each([
    ['[email time: later]', 'Shall we say at 6 or at 8?'], ['[email time: later]', 'Shall we say at 4pm?'], ['[email time: second]', 'Come at 1pm, 2pm or 3pm.'], ['[email amount: bigger]', 'It is £30.'],
  ])('asks rather than guess: %s in "%s"', (blank, body) => expect(pick(blank, body)).toBeNull());
});

it.each([
  ['day', 'yeah go'], ['day', "that's right send it honey"], ['amount', 'put the deposit in there too'], ['time', "aye that's grand send it"], ['number', 'yes good send'],
  ['place', 'yes go on'], ['words', "naw dinnae put the dug in, that's nane o their business"], ['words', 'aye fire it aff'], ['time', 'actually no sort him first'],
] as const)('a %s is never "%s"', (kind, said) => expect(couldBe(kind, said)).toBe(false));
it.each([['day', 'the third of May'], ['time', 'half nine'], ['amount', 'forty quid'], ['number', '5521'], ['place', 'the community hall'], ['words', 'the fence is down by the shed']] as const)('a %s can be "%s"', (kind, said) => expect(couldBe(kind, said)).toBe(true));

it('approving a draft with a gap in it asks again, and never fills the gap with the approval', async () => {
  const { say, mail: box } = setup(() => 'See you at [email time].');
  await say('read the one from tom');
  await say('reply saying see you then');
  expect(await say("that's right send it honey")).toBe('Not yet. Which time: 4:12pm or 7:51pm?');
  expect(await say('the later one')).toContain('See you at 7:51pm.');
  await say('send');
  expect(box.sent.map((x) => x.msg.body)).toEqual(['See you at 7:51pm.']);
});

it('a change asked for while a detail is missing is a change, not the detail', async () => {
  const { say, a } = setup(() => 'He wants [email amount] now.', (b) => `${b} The deposit is [email amount: deposit].`);
  await say('read the one from tom');
  await say('email bob and tell him what he wants now');
  const back = await say('put the deposit in there too');
  expect(back).not.toMatch(/deposit in there too/);
  expect(a.composer.view()?.body).not.toMatch(/you said|in there too/);
});

it('remembers which time they went for when they tell someone else', async () => {
  const { say } = setup((d) => (/bob|dinner/.test(d) ? "I'll be there at [email time]." : 'See you at [email time: later].'));
  await say('read the one from tom');
  await say('reply saying the later one suits me');
  await say('send');
  expect(await say('email bob and tell him what time i am having dinner')).toMatch(/I'll be there at 7:51pm\..*from Tom Birch's email/);
});

it('asks about each gap in turn, and sends only once both are settled', async () => {
  const { say, mail: box } = setup(() => 'Trains at [email time], and the fare is [email amount].');
  await say('read the one from tom');
  expect(await say('reply with the train time and the fare')).toBe('Which time: 4:12pm or 7:51pm?');
  expect(await say('the earlier one')).toBe("Okay. I can't find the amount in Tom Birch's email. What should I put?");
  await say('send');
  expect(box.sent).toHaveLength(0);
  expect(await say('twelve pounds')).toContain('Trains at 4:12pm, and the fare is twelve pounds.');
  await say('send');
  expect(box.sent).toHaveLength(1);
});

it('an order about somebody else never settles a gap', async () => {
  const { say, a } = setup(() => 'See you at [email time].');
  await say('read the one from tom');
  await say('reply saying see you then');
  await say('now tell bob we are good lets do the second day he said');
  expect(a.composer.view()?.body ?? '').not.toContain('7:51');
});
