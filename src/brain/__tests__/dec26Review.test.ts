import { Assistant } from '../assistant';
import { INBOX, makeContacts, makeDeps, type FakeEmail } from './fakes';

const people = {
  emmanuel: [{ name: 'Emmanuel Roy', email: 'emmanuel@example.com', score: 1 }],
  alex: [{ name: 'Alex Lee', email: 'alex@example.com', score: 1 }],
  sam: [{ name: 'Sam Poe', email: 'sam@example.com', score: 1 }],
};

function setup(emails: FakeEmail[] = INBOX) {
  const revised: string[] = [];
  const d = makeDeps({
    emails,
    ai: {
      draftEmail: async ({ dictation }: any) => ({ subject: 'AI Subject', body: dictation.trim() }),
      reviseEmail: async (draft: any, instruction: string) => {
        revised.push(instruction);
        return { subject: 'Reworked', body: draft.body };
      },
    },
  });
  d.deps.contacts = makeContacts(people).deps;
  let sound = false;
  d.deps.cues = { processingSound: () => sound, setProcessingSound: async (on) => { sound = on; } };
  const a = new Assistant(d.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    a.onSpoken('done');
    if (turn.after) await turn.after();
    return turn.say;
  };
  const composer = () => (a as any).composer;
  const subject = () => composer().draft.subject as string;
  return { a, say, subject, composer, revised, mail: d.mail };
}

const DRAFT_MAIL: FakeEmail = { id: 'lease', from: 'Sarah Jones <sarah@example.com>', subject: 'Lease', body: "Here is the draft of the lease. I've kept it for you. Please look before Friday.", minutesAgo: 1 };

describe('"delete it" after a parked draft', () => {
  const parked = async (leave = 'leave the draft') => {
    const rig = setup([DRAFT_MAIL, ...INBOX]);
    await rig.say('email emmanuel saying see you at noon');
    await rig.say(leave);
    return rig;
  };

  for (const words of ['delete it', 'bin it', 'just delete it']) {
    it(`"${words}" after reading mail that says draft asks about that email`, async () => {
      const { say, composer, mail } = await parked();
      expect(await say('open the first one')).toMatch(/draft of the lease/);
      expect(await say(words)).toMatch(/^Move Sarah Jones's email.*to the trash\?$/);
      expect(composer().parkedName).toBe('Emmanuel Roy');
      expect(mail.actions.filter((x) => x.startsWith('trash'))).toHaveLength(0);
    });
  }

  it('still means the draft straight after Tyto says it kept it', async () => {
    for (const leave of ['leave the draft', 'leave it for now']) {
      const { say } = await parked(leave);
      expect(await say('bin it')).toMatch(/your draft to Emmanuel Roy is gone/);
    }
  });

  it('still means the draft after "did that go"', async () => {
    const { say } = await parked();
    expect(await say('did that go')).toMatch(/^No/);
    expect(await say('bin it')).toMatch(/your draft to Emmanuel Roy is gone/);
  });

  it('stops meaning the draft once something else is said', async () => {
    const { say, composer } = await parked();
    await say('what can i change');
    await say('delete it');
    expect(composer().parkedName).toBe('Emmanuel Roy');
  });
});
