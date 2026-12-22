import { Assistant } from '../assistant';
import { isLooseSend } from '../compose';
import type { SpeakOutcome } from '../../voice/speaker';
import { makeDeps, type FakeEmail } from './fakes';

// Owner's decision, December 2026: "send it to her" and "get it sent" are a
// send, but only straight after the whole draft, and who it's to, was read out.
const MAIL: FakeEmail[] = [
  { id: 's', from: 'Sam Ortiz <sam@example.com>', subject: 'Rent', body: 'Can you pay on Friday?', minutesAgo: 5 },
  { id: 'm', from: 'Mel Tanaka <mel@example.com>', subject: 'Leave', body: 'Can I take Monday off?', minutesAgo: 9 },
];

function setup() {
  const d = makeDeps({ emails: MAIL });
  const a = new Assistant(d.deps);
  const say = async (line: string, outcome: SpeakOutcome = 'done', words?: number) => {
    const turn = await a.handle(line);
    turn.onSpoken?.(outcome, words);
    return turn.say;
  };
  return { a, d, say };
}

const COUNTS = ['send it to her', 'yes send that to him', 'send her that', 'yeah send him that', 'lovely send it to her', "aye that'll do get it sent",
  'get that sent off', 'get it sent to her', "yes that's lovely you can send that on to her", 'send it over', 'send the reply to them please', 'send the damn thing to him'];
const DOES_NOT = ["don't send it to her", 'send it to her tomorrow', 'send it to her instead', "i'll get it sent", 'did you get it sent', 'not sure about send it to her',
  'send her', 'send them the photos', 'send it to her and him', 'send it to alex', 'get it sent tomorrow', 'wait send it to her', 'no send it to him', 'i think i will send it to her',
  'when i send it to her', 'yeah go ahead', 'fire it off', 'get her sent', 'tell her to send it to him'];

describe('what counts', () => {
  it.each(COUNTS)('"%s"', (s) => { expect(isLooseSend(s)).toBe(true); });
  it.each(DOES_NOT)('not "%s"', (s) => { expect(isLooseSend(s)).toBe(false); });
});

describe('when it counts', () => {
  it.each(COUNTS)('"%s" sends to the person just read out', async (line) => {
    const { say, d } = setup();
    await say("what's new");
    expect(await say('reply to Sam saying ok')).toContain('Your reply to Sam Ortiz');
    expect(await say(line)).toBe('Sent your reply to Sam Ortiz.');
    expect(d.mail.sent.map((x) => x.msg.to)).toEqual(['sam@example.com']);
  });

  it.each(DOES_NOT)('"%s" sends nothing', async (line) => {
    const { say, d } = setup();
    await say("what's new");
    await say('reply to Sam saying ok');
    await say(line);
    expect(d.mail.sent).toEqual([]);
  });

  it.each<[SpeakOutcome, number | undefined]>([['interrupted', 9], ['stopped', 9], ['timeout', undefined], ['uncertain', undefined], ['failed', undefined]])(
    'not after a readback that ended "%s": it is read again, and then it counts', async (outcome, words) => {
      const { say, d } = setup();
      await say("what's new");
      await say('reply to Sam saying ok', outcome, words);
      expect(await say('send it to him')).toContain('Your reply to Sam Ortiz');
      expect(d.mail.sent).toEqual([]);
      expect(await say('send it to him')).toBe('Sent your reply to Sam Ortiz.');
    });

  it('not once something else has been said since', async () => {
    const { say, d } = setup();
    await say("what's new");
    await say('reply to Sam saying ok');
    await say('who is it going to');
    expect(await say('send it to him')).toContain('Your reply to Sam Ortiz');
    expect(d.mail.sent).toEqual([]);
  });

  it('not when it is asked as a question', async () => {
    const { say, d } = setup();
    await say("what's new");
    await say('reply to Sam saying ok');
    await say('Send it to him?');
    expect(d.mail.sent).toEqual([]);
  });

  it('not for a draft that was set aside to look at someone else', async () => {
    const { say, d } = setup();
    await say("what's new");
    await say('reply to Sam saying ok');
    await say('what did Mel say');
    await say('send it to her');
    expect(d.mail.sent).toEqual([]);
  });

  it('not again when the first one may already have gone', async () => {
    const { a, say, d } = setup();
    await say("what's new");
    await say('reply to Sam saying ok');
    a.composer.markSendFailed({ ambiguous: true });
    await say('send it to him');
    expect(d.mail.sent).toEqual([]);
  });
});
