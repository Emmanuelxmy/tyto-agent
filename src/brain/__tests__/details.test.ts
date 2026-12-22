import type { AiClient, Draft } from '../../ai/client';
import type { MailMessage } from '../../gmail/api';
import { Assistant } from '../assistant';
import { blankOut, choose, detailsIn, fill, hasBlank, hintsFor } from '../details';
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
    expect(await say('reply giving him the number')).toMatch(/can't find the phone number in Tom Birch's email\. What should I put\?/);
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
