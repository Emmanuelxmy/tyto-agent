import { Assistant } from '../assistant';
import { matchCommand } from '../commands';
import { parseSavedDraft } from '../draftStore';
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

const oneShot = async () => {
  const rig = setup();
  await rig.say('send an email to Emmanuel subject Old topic');
  await rig.say('see you at noon');
  return rig;
};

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

describe('remarks about the subject', () => {
  for (const words of ['make the subject shorter', 'make the subject line more formal', 'fix the subject, it has a typo', 'change the subject to be shorter']) {
    it(`"${words}" is an edit for the AI`, async () => {
      const { say, subject, revised, mail } = await oneShot();
      expect(await say(words)).toMatch(/Reworked/);
      expect(subject()).toBe('Reworked');
      expect(revised).toHaveLength(1);
      expect(mail.sent).toHaveLength(0);
    });
  }

  for (const words of [
    "change the subject line, it's too long", 'the subject is wrong, send it', 'the subject is too long', 'the subject should be different',
    'make the subject Dinner', 'change the subject to Friday and send it',
  ]) {
    it(`"${words}" asks for the new subject`, async () => {
      const { say, subject, composer, mail } = await oneShot();
      expect(await say(words)).toBe('Current subject is Old topic. Say the new subject.');
      expect(subject()).toBe('Old topic');
      expect(composer().stage).not.toBe('review');
      expect(mail.sent).toHaveLength(0);
    });
  }

  for (const words of ['the subject is fine', 'the subject line is good as it is', 'the subject is fine, send it']) {
    it(`"${words}" changes nothing and sends nothing`, async () => {
      const { say, subject, mail } = await oneShot();
      expect(await say(words)).toMatch(/subject.*Old topic/i);
      expect(subject()).toBe('Old topic');
      expect(mail.sent).toHaveLength(0);
    });
  }

  it.each([
    ['update the subject to say Friday', 'Friday'],
    ['change the subject to be Friday plans', 'Friday plans'],
    ['change the subject line to Good Friday', 'Good Friday'],
    ['set the subject to More news', 'More news'],
    ['the subject should be Dinner plans', 'Dinner plans'],
    ['the subject is Dinner plans', 'Dinner plans'],
    ['the subject is Good Friday dinner', 'Good Friday dinner'],
    ['new subject: Dinner plans', 'Dinner plans'],
  ])('"%s" is dictated', async (words, wanted) => {
    const { say, subject, mail } = await oneShot();
    await say(words);
    expect(subject()).toBe(wanted);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('one-shot subject', () => {
  it.each([
    ['email alex saying the subject of my talk is bees', 'alex', 'the subject of my talk is bees'],
    ['write to sam about the subject of the meeting', 'sam', 'the subject of the meeting'],
    ['send a message to sam saying the subject line is wrong', 'sam', 'the subject line is wrong'],
  ])('"%s" is a message', (words, to, body) => {
    expect(matchCommand(words)).toEqual({ kind: 'compose', to, body });
  });

  it.each([
    ['send an email to Emmanuel, subject Dr. Smith appointment. See you there.', 'Dr. Smith appointment', 'See you there.'],
    ['email Emmanuel subject St. Patrick\'s party', 'St. Patrick\'s party', undefined],
    ['email Emmanuel subject Mr. and Mrs. Roy visit. See you.', 'Mr. and Mrs. Roy visit', 'See you.'],
    ['email Emmanuel subject Plan B. See you there.', 'Plan B', 'See you there.'],
    ['email Emmanuel subject flat No. 5 vs. flat 6, which one', 'flat No. 5 vs. flat 6', 'which one'],
    ['email Emmanuel subject the 5 p.m. call, running late', 'the 5 p.m. call', 'running late'],
    ['email Emmanuel subject testing. It works', 'testing', 'It works'],
  ])('"%s"', (words, subject, body) => {
    expect(matchCommand(words)).toEqual({ kind: 'compose', to: 'emmanuel', subject, ...(body ? { body } : {}) });
  });
});

describe('a one-breath subject is kept', () => {
  it('is saved, survives a restart and is used', async () => {
    const { say, composer } = setup();
    await say('send an email to Emmanuel subject quarterly invoice');
    expect(composer().hasUnsavedContent()).toBe(true);
    const saved = parseSavedDraft(JSON.stringify({ accountId: 'a', saved: composer().save() }), 'a')!;
    const next = setup();
    next.composer().load(saved);
    await next.say('my draft');
    await next.say('here it is');
    expect(next.subject()).toBe('Quarterly invoice');
  });

  it('survives Home', async () => {
    const { a, say, subject } = setup();
    await say('send an email to Emmanuel subject quarterly invoice');
    expect((await a.goHome()).draftSaved).toBe(true);
    await say('my draft');
    await say('here it is');
    expect(subject()).toBe('Quarterly invoice');
  });

  it('loads a draft saved before this', () => {
    const old = { step: 'message', draft: { to: 'a@example.com', toName: 'A', subject: '', body: '', reply: null }, original: '', held: '', replyNote: '' };
    expect(parseSavedDraft(JSON.stringify({ accountId: 'a', saved: old }), 'a')).toMatchObject({ step: 'message' });
  });
});

describe('the "say the new subject" step', () => {
  for (const words of ['send it', 'no', 'never mind', 'keep it as it is', 'leave it as it is', 'actually leave it as it is', 'cancel']) {
    it(`"${words}" keeps the old subject and sends nothing`, async () => {
      const { say, subject, composer, mail } = await oneShot();
      await say('change the subject');
      expect(await say(words)).toMatch(/Subject: Old topic\. see you at noon/);
      expect(subject()).toBe('Old topic');
      expect(composer().stage).toBe('review');
      expect(mail.sent).toHaveLength(0);
    });
  }

  it.each(['No parking on Friday', 'Cancel my booking', 'Sending the files', 'Keep it simple'])('"%s" is a subject', async (words) => {
    const { say, subject, mail } = await oneShot();
    await say('change the subject');
    await say(words);
    expect(subject()).toBe(words);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('start over', () => {
  it('start over does not bring back a replaced subject', async () => {
    for (const change of [['change the subject to New one'], ['change the subject', 'New one']]) {
      const { say, subject } = await oneShot();
      for (const words of change) await say(words);
      await say('start over');
      await say('see you at one');
      expect(subject()).toBe('New one');
    }
  });
});

const NOT_DONE = "I haven't done that. Ask me again if you still want to.";

describe('a question about one email, or signing out, left behind', () => {
  it.each([
    ['trash', ['open the first one'], 'delete it'],
    ['signing out with a draft', ['email emmanuel saying see you at noon', 'leave the draft'], 'sign me out'],
    ['erasing everything', [], 'delete my data'],
  ])('%s: a settings remark, then "yes", is answered and does nothing', async (_name, first, ask) => {
    const { a, say, mail } = setup();
    const account = (a as any).deps.account;
    const signOut = jest.spyOn(account, 'signOut');
    const erase = jest.spyOn(account, 'deleteEverything');
    for (const words of first) await say(words);
    expect(await say(ask)).toMatch(/\?/);
    await say('turn on processing sound');
    expect(await say('yes')).toBe(NOT_DONE);
    expect(mail.actions.filter((x) => x.startsWith('trash'))).toHaveLength(0);
    expect(signOut).not.toHaveBeenCalled();
    expect(erase).not.toHaveBeenCalled();
    // Said once: it isn't about every "yes" from then on.
    await say('open the first one');
    expect(await say('yes')).not.toBe(NOT_DONE);
  });

  it('"no" is answered too', async () => {
    const { say, mail } = setup();
    await say('open the first one');
    await say('delete it');
    await say('turn on processing sound');
    expect(await say('no')).toBe('Okay.');
    expect(mail.actions.filter((x) => x.startsWith('trash'))).toHaveLength(0);
  });
});

describe('a batch question left behind', () => {
  for (const remark of ['what can i change', 'turn on processing sound']) {
    it(`"yes" after "${remark}" says it wasn't done`, async () => {
      const { say, mail } = setup();
      await say('list my emails');
      await say('delete all of them');
      await say(remark);
      expect(await say('yes')).toBe(NOT_DONE);
      expect(mail.actions.filter((x) => x.startsWith('trash'))).toHaveLength(0);
    });
  }

  it('says it after two remarks too', async () => {
    const { say, mail } = setup();
    await say('list my emails');
    await say('delete all of them');
    await say('what can i change');
    await say('turn on processing sound');
    expect(await say('yes')).toBe(NOT_DONE);
    expect(mail.actions.filter((x) => x.startsWith('trash'))).toHaveLength(0);
  });

  it('a plain yes still works', async () => {
    const { say, mail } = setup();
    await say('list my emails');
    await say('delete all of them');
    await say('yes');
    expect(mail.actions.filter((x) => x.startsWith('trash')).length).toBeGreaterThan(0);
  });
});
