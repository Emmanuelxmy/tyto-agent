import { Assistant } from '../assistant';
import { parseSavedDraft } from '../draftStore';
import { detailsIn } from '../details';
import { soundsLikeSender } from '../references';
import { GmailError } from '../../gmail/api';
import type { MailMessage, MailSummary } from '../../gmail/api';
import { makeDeps, type FakeEmail } from './fakes';

const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };

// Bugs an independent reader proved in the finished journey, each as they
// played it.
const EMAILS: FakeEmail[] = [
  { id: 'o', from: 'Owen Brack <owen@x.com>', subject: 'Invoice', minutesAgo: 90, body: 'Is the invoice ready?' },
  { id: 'p', from: 'Priya Quill <priya@y.com>', subject: 'Rehearsal', minutesAgo: 30, body: 'Can you come at 3:45pm on Thursday?' },
];
const PEOPLE = {
  owen: [{ name: 'Owen Brack', email: 'owen@x.com', score: 9 }],
  priya: [{ name: 'Priya Quill', email: 'priya@y.com', score: 9 }],
  sam: [{ name: 'Sam Abbot', email: 'sam.a@z.com', score: 5 }, { name: 'Sam Birch', email: 'sam.b@z.com', score: 5 }],
};
function world(ai: object = {}) {
  const w = makeDeps({ emails: EMAILS, people: PEOPLE, ai });
  let draft: string | null = null;
  let pend: any = null;
  w.deps.account = { ...w.deps.account!, id: async () => 'acct' } as any;
  w.deps.drafts = {
    get: async (id) => parseSavedDraft(draft, id),
    set: async (accountId, saved) => { draft = JSON.stringify({ accountId, saved }); },
    clear: async () => { draft = null; },
  };
  w.deps.pendingSend = { get: async () => pend, set: async (r) => { pend = r; }, clear: async () => { pend = null; } };
  let a: Assistant;
  const boot = async () => { a = new Assistant(w.deps); await a.loadPendingSend(); };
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
  const lost = async () => {
    await boot();
    w.mail.onSend(async (m, t) => { w.mail.recordServerAccepted(m, t); throw new GmailError('network', 0); });
    await say('email owen saying the kettle is fine', 'send');
    w.mail.onSend(null);
    expect(w.mail.sent).toHaveLength(1);
  };
  return { ...w, boot, say, lost, stored: () => draft };
}

describe('a draft changed since an unconfirmed send, through two restarts', () => {
  it.each([['send it to priya instead'], ['add that the walrus is blue']])('after "%s"', async (change) => {
    const w = world();
    await w.lost();
    await w.say(change);
    await w.boot();
    await w.say('my draft', 'add that the banjo is here');
    await w.boot();
    const said = await w.say('my draft', 'did it send');
    expect(said).toMatch(/changed since/);
    expect(said).not.toMatch(/it did go/);
    expect(w.stored()).toContain('banjo');
  });

  it('unchanged, one restart later, it is still recognised', async () => {
    const w = world();
    await w.lost();
    await w.boot();
    expect(await w.say('my draft', 'did it send')).toMatch(/it did go/);
  });

  it('closed by iOS while it was going: this wording is the one that may have gone', async () => {
    const w = world();
    await w.boot();
    w.mail.onSend((m, t) => { w.mail.recordServerAccepted(m, t); return new Promise(() => {}); });
    await w.say('email owen saying the kettle is fine');
    void w.say('send');
    await flush();
    await flush();
    w.mail.onSend(null);
    await w.boot();
    expect(await w.say('did it send')).toMatch(/it did go/);
  });
});

it('sent to Owen, unconfirmed, then pointed at Priya: "did it go" is looked up, not denied', async () => {
  const w = world();
  await w.lost();
  await w.say('send it to priya instead');
  expect(await w.say('did it go')).toMatch(/earlier email is in your Sent folder/);
});

it("a time from someone's email stays out of the AI's reach after a restart", async () => {
  const toAi: string[] = [];
  const w = world({
    draftEmail: async () => ({ subject: 'S', body: 'See you at [email time].' }),
    reviseEmail: async (...a: unknown[]) => { toAi.push(JSON.stringify(a)); return { subject: 'S', body: 'See you.' }; },
  });
  await w.boot();
  await w.say('read the one from priya', 'reply saying see you then', 'send it to sam instead');
  expect(w.stored()).toContain('3:45');
  await w.boot();
  await w.say('sam', 'the first one', 'make it friendlier');
  expect(toAi.length).toBeGreaterThan(0);
  expect(toAi.join(' ')).not.toMatch(/3:45/);
});

it('"no wait don\'t reply yet" after "start over" keeps what they had written', async () => {
  const w = world();
  await w.boot();
  await w.say('read the one from owen', 'reply saying the walrus invoice is ready', 'start over', "no wait don't reply yet");
  expect(await w.say('my draft')).toMatch(/walrus/);
});

it('"my draft" is not somebody\'s name', async () => {
  const w = world();
  await w.boot();
  await w.say('email sam saying the kettle is fine');
  await w.boot();
  expect(await w.say('my draft')).toMatch(/Who should it go to\?/);
  expect(await w.say('sam', 'the first one')).toMatch(/kettle/);
});

describe('who a name sounds like', () => {
  const from = (name: string) => ({ from: { name, email: 'q@gmail.com' }, subject: '' }) as MailSummary;
  it.each([
    ['June', 'jane'], ['Jan', 'joan'], ['Jan', 'jean'], ['Dan', 'dean'], ['Dan', 'don'], ['Sean', 'sonia'], ['Brian', 'bruno'], ['Carl', 'carla'],
    ['Martin', 'morton'], ['Robert', 'roberta'], ['Mary', 'maria'], ['Ian', 'ann'], ['Kate', 'kit'], ['Lee', 'leo'], ['Christina', 'christine'],
    ['Eric', 'erica'], ['Rick', 'rich'], ['Mick', 'mike'], ['Tim', 'tom'], ['Bianca', 'bank'], ['Skyla', 'school'], ['Carl', 'call'], ['Carrie', 'care'],
  ])('%s is not "%s"', (name, said) => expect(soundsLikeSender(from(name), said)).toBe(false));
  it.each([['Caz', 'kaz'], ['Siân', 'shan'], ['Siân', 'sharn'], ['Zuzanna', 'susana'], ['Sarah', 'sara'], ['Jon', 'john'], ['Ann', 'anne'], ['Mark', 'marc']])(
    '%s may be "%s"', (name, said) => expect(soundsLikeSender(from(name), said)).toBe(true));
});

it('a price range is not a time', () => {
  const m = { body: 'Lunch is £4.00 to 6.00 a head. Doors 4.30 to 7pm.', subject: '', date: 0 } as unknown as MailMessage;
  const times = detailsIn(m, 0).filter((d) => d.kind === 'time').map((d) => d.value);
  expect(times).not.toContain('4.00');
  expect(times).toContain('4.30');
});

it('writing the same thing again to somebody who may already have it says so', async () => {
  const w = world();
  await w.lost();
  await w.say('read the one from priya');
  expect(await w.say('email owen saying the kettle is fine')).toMatch(/may already have sent/);
  await w.say('send');
  expect(w.mail.sent).toHaveLength(1);
});

it('going back to the wording that was found in Sent brings the warning back', async () => {
  const w = world();
  await w.lost();
  await w.say('add that the walrus is blue');
  expect(await w.say('did it go')).toMatch(/earlier email is in your Sent folder/);
  expect(await w.say('the first version')).toMatch(/may already have sent/);
  await w.say('send');
  expect(w.mail.sent).toHaveLength(1);
});
