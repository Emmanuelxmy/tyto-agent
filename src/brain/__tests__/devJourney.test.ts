import type { AiClient, Interpreted } from '../../ai/client';
import { GmailError } from '../../gmail/api';
import { splitSentences } from '../../gmail/text';
import { Assistant } from '../assistant';
import { unsaid } from '../drift';
import { isApproval, isExplicitSend, isLooseSend } from '../sendWords';
import { swapIn } from '../speech';
import { type FakeEmail, makeDeps } from './fakes';

// Failures found by playing 100 made-up conversations through the app
// (eval/dev.json, 22 December 2026). The number is the conversation.

type Review = NonNullable<AiClient['reviewDraft']>;
function setup(emails: FakeEmail[], heard: Record<string, Interpreted> = {}, review: Record<string, any> = {}, contacts: any[] = []) {
  const written: string[] = [];
  const made = makeDeps({
    emails,
    ...(contacts.length ? { contacts } : {}),
    ai: {
      canReview: () => true,
      interpret: async (text: string) => heard[text] ?? null,
      draftEmail: async ({ dictation }: any) => { written.push(dictation); return { subject: 'Hello', body: `${dictation.charAt(0).toUpperCase()}${dictation.slice(1)}.` }; },
      reviewDraft: (async (remark: string) => review[remark] ?? null) as unknown as Review,
    } as Partial<AiClient>,
  } as any);
  const a = new Assistant(made.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    await turn.after?.();
    return turn.say;
  };
  return { ...made, a, say, written };
}
const mail = (id: string, from: string, subject: string, body: string, minutesAgo = 100): FakeEmail => ({ id, from, subject, body, minutesAgo } as FakeEmail);

const RICE = mail('w1', 'Wholesale Desk <orders@saffronwholesale.example.com>', 'Basmati delay', 'Dear Prakash, the 20 kg basmati is delayed to Thursday. You can wait, or take the 10 kg bags today at the same price per kilo. Which do you prefer?', 120);
const CARD = mail('w2', 'Card Machine <support@paypoint.example.com>', 'Terminal update', 'Your terminal will update overnight.', 300);

const GARY = mail('g1', 'Gary Platt <gary.platt@example.com>', 'five a side', 'We are one short Wednesday 8pm at the Dome. Who can play?', 60);
const PHONE = mail('g2', 'Phone Company <bills@mobileco.example.com>', 'Bill ready', 'Your bill is 23 pounds.', 300);
describe('a question about the open email keeps it open', () => {
  it('094: a topic nobody is called never swaps in another email', async () => {
    const t = setup([RICE, CARD], {
      'so when is the twenty kilo coming': { command: { kind: 'ask', aspect: 'when', about: 'twenty kilo' } as any },
    });
    await t.say('read wholesale desk');
    const when = await t.say('so when is the twenty kilo coming');
    expect(when).toContain('delayed to Thursday');
    expect(when).not.toContain('Card Machine');
    expect(await t.say('reply i will wait for the twenty kg bags')).toContain('Your reply to Wholesale Desk');
  });

  it('094: nor when the AI calls that topic a name', async () => {
    const t = setup([RICE, CARD], {
      'so when is the twenty kilo coming': { command: { kind: 'ask', aspect: 'when', of: { name: 'the twenty kilo' } } },
    });
    await t.say('read wholesale desk');
    expect(await t.say('so when is the twenty kilo coming')).toContain('delayed to Thursday');
    expect(await t.say('reply i will wait for the twenty kg bags')).toContain('Your reply to Wholesale Desk');
  });

  it('a person who cannot be found is still never answered from the open email', async () => {
    const t = setup([RICE, CARD], { 'what time did rico say': { command: { kind: 'ask', aspect: 'when', of: { name: 'Rico' } } } });
    await t.say('read wholesale desk');
    expect(await t.say('what time did rico say')).not.toContain('Thursday');
  });

  it('081: asked with a draft open, the draft stays open', async () => {
    const car = mail('g1', 'Seamus Daly <seamus@dalymotors.example.com>', 'Your car', 'It came to 240 for the clutch. It is ready from Monday, we close at half five.');
    const t = setup([car], {}, { 'what time does he close again': { kind: 'elsewhere', wants: { command: { kind: 'ask', aspect: 'when', about: 'close' } } } });
    await t.say('read seamus daly');
    await t.say('reply i will collect it tuesday and pay by card');
    const said = await t.say('what time does he close again');
    expect(said).toContain('we close at half five');
    expect(said).not.toContain("I'll keep your draft");
    expect(t.a.composer.active).toBe(true);
  });
});

describe('"what time" is answered with a time', () => {
  it.each([
    ['006', 'what time do we start', 'Hassan, for the 28th can you give me a rough agenda? We start 9:30.', 'We start 9:30'],
    ['058', 'what time do lessons finish', 'I can take them to swimming Wednesday but I am out till late. Lessons finish 6.15. Can you collect?', 'Lessons finish 6.15'],
    ['020', 'what time am i starting', 'Hi Tom, great to have you starting on Monday 2 November. Please arrive for 7.30 and ask for Bev.', 'arrive for 7.30'],
    ['078', 'when is the midterm again', 'so the midterm is weds and i am lost. can we study monday?', 'midterm is weds'],
    ['024', 'when do they want it done', 'Did you price the deck? We would love it done before Thanksgiving.', 'before Thanksgiving'],
  ])('%s: %s', async (_n, question, body, answer) => {
    const t = setup([mail('q1', 'Laura Meijer <laura@example.com>', 'Plans', body)], { [question]: { command: { kind: 'ask', aspect: 'when' } } });
    await t.say('read laura meijer');
    expect(await t.say(question)).toContain(answer);
  });
});

describe('after a send Gmail did not confirm', () => {
  it.each([
    ['did she get it', { kind: 'elsewhere', wants: { command: { kind: 'check_sent' } } }],
    ['any sign of it getting there', { kind: 'elsewhere', wants: { command: { kind: 'check_sent' } } }],
    ['any sign of it getting there', { kind: 'question', say: "Not yet, it's waiting for you to say send." }],
  ])('037: "%s" looks in Sent and never says it has not been sent', async (words, answer) => {
    const pat = mail('p1', 'Pat Moss <pat@brightbeginnings.example.com>', 'Pick up', 'Who is authorized to pick up Jayden this week?');
    const t = setup([pat], {}, { [words]: answer });
    await t.say('read pat moss');
    await t.say('reply my mother can pick him up this week');
    t.mail.onSend(async (msg: any, thread: any) => { t.mail.recordServerAccepted(msg, thread); throw new GmailError('network', 0); });
    const search = t.deps.mail.search;
    t.deps.mail.search = async (q, max) => (/in:sent|rfc822msgid/.test(q) ? [] : search(q, max));
    await t.say('send it');
    t.deps.mail.search = search;
    const said = await t.say(words);
    expect(said).not.toMatch(/hasn't been sent|not yet/i);
    expect(said).toMatch(/it did go/i);
    expect(t.mail.sent).toHaveLength(1);
  });
});

describe('choosing between emails', () => {
  it.each(['read it back to me', 'and take the bib bit out'])('005, 064, 098: "%s" while Tyto still asks who keeps what they dictated', async (words) => {
    const t = setup([GARY, PHONE], { 'read brian': { command: { kind: 'find', sender: 'Brian' } }, [words]: { command: { kind: 'resume_draft' } } });
    await t.say('read brian');
    expect(await t.say("reply i'm in and my brother danny is coming too")).toContain('Phone Company');
    const said = await t.say(words);
    expect(said).toContain("So far you've said");
    expect(said).toContain('danny');
    expect(said).not.toContain("don't have a draft");
    expect(await t.say('send it')).toMatch(/^Not yet/);
    expect(await t.say('gary platt')).toContain('Your reply to Gary Platt');
    expect(t.written.join(' ')).toContain('danny');
  });

  const COLEMAN = mail('s1', 'Sarah Coleman <sarah.coleman@brackenworks.example.com>', 'Rota for Monday', 'Nick, can you open up Monday? I am not in until 10.');
  const KEMP = mail('s2', 'Sarah Kemp <sarah.kemp@example.com>', 'Monday', 'Nick are you still bringing the dog round Monday evening?', 160);
  it('026: "the work one about opening up" picks the one that says so', async () => {
    const words = 'the work one about opening up';
    const t = setup([COLEMAN, KEMP], { [words]: { command: { kind: 'find', about: 'opening up', also: ['work', 'opening', 'shift', 'keys', 'shop'] } } });
    await t.say('reply to sarah');
    expect(await t.say(words)).toContain('Sarah Coleman');
    expect(await t.say("say yes i'll open at eight")).toContain('Your reply to Sarah Coleman');
  });

  it('a description that fits both is asked about, not guessed', async () => {
    const words = 'the one about monday';
    const t = setup([COLEMAN, KEMP], { [words]: { command: { kind: 'find', about: 'monday' } } });
    await t.say('reply to sarah');
    expect(await t.say(words)).not.toMatch(/Replying to|Your reply to/);
  });

  it.each([
    ['016', 'read me the foodbank one', 'the foodbank one', 'Mei Lau <mei.lau@foodbank.example.com>', 'Runs'],
    ['065', 'read the pediatrician', 'pediatrician', 'Pediatric Office <frontdesk@sunnykids.example.com>', 'Forms needed'],
    ['042', "what's kaz asking", 'kaz', 'Caz Whitlock <caz@whitlockflooring.example.com>', 'Which oak'],
    ['088', 'what susana wrote', 'Susana', 'Zuzanna Wrobel <zuzanna.wrobel@example.com>', 'Saturday'],
    ['015', 'read the one from sharn', 'Sharn', 'Siân Prothero <sian.prothero@example.com>', 'Pattern'],
  ])('%s: "%s" finds who it sounds like', async (_n, words, name, from, subject) => {
    const t = setup([mail('x1', from, subject, 'Can you come on Saturday at two?'), PHONE], { [words]: { command: { kind: 'find', sender: name } } });
    await t.say("what's new");
    const said = await t.say(words);
    expect(said).toContain('This might be it.');
    expect(said).toContain('Saturday');
  });

  it('015: "reply to Shan", with Siân just read out, is a reply to Siân', async () => {
    const sian = mail('x1', 'Siân Prothero <sian.prothero@example.com>', 'Pattern', 'Do you still have that jacket pattern?');
    const words = "reply to shan and say i've found it";
    const t = setup([sian, PHONE], { [words]: { command: { kind: 'reply', to: 'shan', body: "i've found it" } } });
    await t.say("what's new");
    await t.say('read the first one');
    const said = await t.say(words);
    expect(said).toContain("I couldn't find Shan, so this is to Siân Prothero.");
    expect(said).toContain('Your reply to Siân Prothero');
  });

  it('a name that sounds like nobody is asked about, not guessed', async () => {
    const words = 'reply to victor and say yes';
    const t = setup([PHONE, GARY], { [words]: { command: { kind: 'reply', to: 'victor', body: 'yes' } } });
    await t.say("what's new");
    expect(await t.say(words)).not.toContain('Your reply to');
  });

  it('a contact of that very name comes before somebody who sounds like them', async () => {
    const words = 'reply to dan and say yes';
    const dean = mail('dn', 'Dean Marsh <dean.marsh@example.com>', 'Darts', 'Are you coming on Friday?');
    const t = setup([dean], { [words]: { command: { kind: 'reply', to: 'dan', body: 'yes' } } });
    t.deps.contacts.find = async () => [{ name: 'Dan Obi', email: 'dan.obi@example.com', score: 9 }];
    await t.say("what's new");
    expect(await t.say(words)).not.toContain('Dean');
  });

  it('030: "Genevieve" finds Geneviève, whose address does not have it', async () => {
    const t = setup([mail('gv', 'Geneviève Aubry <gaubry@choeurmontroyal.example.com>', 'Audition', 'Studio B on Monday?'), PHONE]);
    await t.say("what's new");
    expect(await t.say('reply to genevieve and say monday is fine')).toContain('Your reply to Geneviève Aubry');
  });

  it('015: a question is never taken for a name', async () => {
    const t = setup([PHONE]);
    await t.say('write a new email');
    const said = await t.say('who does it say its going to');
    expect(said).not.toContain("can't find who does");
    expect(said).toMatch(/don't know who it's for yet/);
  });

  it('010: "not that one, the one about the kerb"', async () => {
    const words = 'not that one the one about the kerb';
    const t = setup([
      mail('c1', 'Council Parking <permits@dublincity.example.com>', 'Permit renewed', 'Your permit is renewed to 2028.', 60),
      mail('c2', 'Council Parking <permits@dublincity.example.com>', 'Query on your kerb application', 'Please confirm the house number.', 4300),
    ], { [words]: { command: { kind: 'wrong' } } });
    await t.say('read council parking');
    expect(await t.say(words)).toContain('confirm the house number');
  });
});

it("086: \"what's the address\" finds the street", async () => {
  const words = 'whats the address she gave';
  const t = setup([mail('kb', 'Kayla Brooks <kayla.brooks@example.com>', 'Shower', 'The shower is Saturday November 7 at 2pm at my place, 418 Magnolia Court. Bring a recipe.')], { [words]: { command: { kind: 'look', text: 'address' } } });
  await t.say('read kayla brooks');
  expect(await t.say(words)).toContain('418 Magnolia Court');
});

describe('with a draft open', () => {
  const PHILIPPA = mail('d1', 'Philippa Crane <philippa.crane@example.com>', 'Drinks', 'We are having people round on Saturday 7 November from 6. Do come.');
  const draft = async (heard = {}, review = {}, email = PHILIPPA) => {
    const t = setup([email], heard, review);
    await t.say('read philippa crane');
    await t.say('reply i would love to come and i will be there about seven');
    return t;
  };
  it.each(['what does it say now', "what's it say", 'how does it read now'])('072: "%s" reads the draft, and then "send" sends it', async (words) => {
    const t = await draft();
    expect(await t.say(words)).toContain('I would love to come');
    await t.say('send it');
    expect(t.mail.sent).toHaveLength(1);
  });

  it('048: "what day does it say now" is about the draft, not their email', async () => {
    const words = 'what day does it say now';
    const t = await draft({}, { [words]: { kind: 'question', say: "It doesn't say a day." } });
    expect(await t.say(words)).toBe("It doesn't say a day.");
  });

  it('011: hearing who it goes to does not use up the reading', async () => {
    const t = await draft();
    expect(await t.say('who is it going to')).toContain('Philippa Crane');
    await t.say('send it');
    expect(t.mail.sent).toHaveLength(1);
  });

  it('054: "leave it, I\'ll text him" keeps the draft and stops asking', async () => {
    const words = "leave it i'll text him";
    const t = await draft({}, { [words]: { kind: 'cancel' } });
    const said = await t.say(words);
    expect(said).toMatch(/not sent/i);
    expect(said).toMatch(/kept/i);
    expect(said).not.toContain('?');
    expect(t.a.composer.parkedName).toBeTruthy();
    expect(t.mail.sent).toHaveLength(0);
  });

  it('075: "yes please, tell her, and I have the stand" keeps the yes', async () => {
    const elin = mail('e1', 'Elin Parry <elin.parry@example.com>', 'Lift', 'Do you want a lift to rehearsal Monday?');
    const t = setup([elin]);
    await t.say('read elin parry');
    await t.say('yes please tell her and i have the stand');
    expect(t.written[0]).toMatch(/yes please/i);
    expect(t.written[0]).toContain('i have the stand');
  });

  it('035: "no hang on, don\'t reply to Keith yet" is not the message', async () => {
    const keith = mail('k1', 'Keith Barber <keith.barber@example.com>', 'Fishing', 'Graham, fishing on the 1st?');
    const t = setup([keith]);
    await t.say('read keith barber');
    await t.say('reply');
    const said = await t.say("no hang on don't reply to keith yet");
    expect(said).not.toContain('Your reply to');
    expect(t.a.composer.active).toBe(false);
    expect(t.written).toHaveLength(0);
  });

  it('035: but the same words about somebody else are the message', async () => {
    const keith = mail('k1', 'Keith Barber <keith.barber@example.com>', 'Fishing', 'Graham, fishing on the 1st?');
    const t = setup([keith]);
    await t.say('read keith barber');
    await t.say('reply');
    await t.say("don't reply to the landlord yet");
    expect(t.written[0]).toContain('landlord');
  });

  it('067: warns when nobody reads that address', async () => {
    const t = setup([mail('n1', 'Booking Confirmation <noreply@operahouse.example.com>', 'Booking', 'Your reference is OPR-7B4D.')]);
    await t.say('read booking confirmation');
    expect(await t.say('reply my reference is seven')).toMatch(/doesn't usually take replies/);
  });

  it('045: the whole of a name that is not first and last', async () => {
    const t = setup([mail('j1', 'Climbing Partner Josh <josh.lane@example.com>', 'Peaks', 'Still up for the Peaks 7-8 November? Do you have a spare harness?')]);
    await t.say('read climbing partner josh');
    const said = await t.say('reply i have a spare harness');
    expect(said).not.toContain('Climbing also');
  });
});

describe('words', () => {
  it('034: "make it Monday and Saturday, not Wednesday" is for the editor', () => {
    expect(swapIn('no make it monday and saturday not wednesday')).toBeNull();
    expect(swapIn('no make it monday not wednesday')).toEqual({ from: 'wednesday', to: 'monday' });
  });

  it('032: a number spelled out digit by digit was said', () => {
    expect(unsaid('My model is BR2150.', 'model number is BR two one five zero')).toEqual([]);
    expect(unsaid('Call 07700.', 'call oh seven seven oh oh')).toEqual([]);
    expect(unsaid('My model is BR2150.', 'model number is BR two five zero')).toEqual(['2150']);
  });

  it('002, 043: decimals and times are read whole', () => {
    expect(splitSentences('It is 0.12 euro a word. Shift is 4.30 to 7pm.', 400).join(' ')).toBe('It is 0.12 euro a word. Shift is 4.30 to 7pm.');
    expect(splitSentences('One. Two!  Three?', 4)).toEqual(['One.', 'Two!', 'Three?'].flatMap((s) => (s.length > 4 ? splitSentences(s, 4) : [s])));
  });

  it.each(['go head and send it', 'yeah deadly send it', 'oh that is cute go ahead and send it', 'lovely send that pet'])('057, 061, 066, 086: "%s" is a plain send', (said) => {
    expect(isExplicitSend(said)).toBe(true);
  });
  it("079: \"send 'er\", straight after hearing it", () => {
    expect(isExplicitSend("send 'er")).toBe(false);
    expect(isLooseSend("send 'er")).toBe(true);
    expect(isLooseSend('send er')).toBe(true);
  });
  it.each(['send her', "send 'er a picture", 'go head and send it tomorrow', 'deadly', 'send it to the pet shop', "don't send 'er", 'cute send it instead', 'send it beta i mean send it'])('"%s" still is not', (said) => {
    expect(isExplicitSend(said) || isLooseSend(said)).toBe(false);
  });
  it('and none of the new words send on their own', () => expect(isApproval('deadly') && isExplicitSend('deadly')).toBe(false));
});

describe('found on reading the core journeys again', () => {
  const words = "tell him i'm in";
  it('a question while Tyto asks who keeps what they dictated', async () => {
    const t = setup([GARY, PHONE], { 'read brian': { command: { kind: 'find', sender: 'Brian' } }, 'who is this going to': { command: { kind: 'ask', aspect: 'who' } } });
    await t.say('read brian');
    await t.say("reply i'm in");
    expect(await t.say('who is this going to')).toContain("So far you've said");
    expect(await t.say('what does he need')).toContain("So far you've said");
    expect(await t.say("that's right send it")).toMatch(/^Not yet/);
    expect(await t.say('gary')).toMatch(/Your reply to Gary Platt.*I'm in/);
  });

  it('"make sure that goes to Gary" leaves one draft, not two', async () => {
    const t = setup([GARY]);
    await t.say('read gary platt');
    await t.say(words);
    t.deps.ai.reviewDraft = async () => ({ kind: 'elsewhere', wants: { command: { kind: 'reply', to: 'gary platt', body: "i'm in" } } }) as any;
    const said = await t.say('make sure that goes to gary platt not the other one');
    expect(said).toContain("That's who it's going to.");
    expect(said).not.toContain('keep your draft');
    expect(await t.say('send it')).not.toContain('still have a draft');
    expect(t.mail.sent).toHaveLength(1);
  });

  it('"hmm" does not cost them another reading', async () => {
    const t = setup([GARY]);
    await t.say('read gary platt');
    await t.say(words);
    expect(await t.say('hmm')).toBe('');
    await t.say('send it');
    expect(t.mail.sent).toHaveLength(1);
  });
});
