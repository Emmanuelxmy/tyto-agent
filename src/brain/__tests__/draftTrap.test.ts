// Reproduces a tester trapped in a draft: with a draft open, "wipe my data"
// and "stop, stop" only ever got answers about the draft. Account, privacy,
// help, pause and leaving must work from every draft state, the draft is kept
// unless they throw it away, and nothing is erased without a separate yes.
import type { AiClient } from '../../ai/client';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

const SARAH = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };

type AiKind = 'none' | 'send-happy' | 'interprets';
function ai(kind: AiKind): Partial<AiClient> {
  const draft = { draftEmail: async ({ dictation }: { dictation: string }) => ({ subject: 'Plans', body: `Polished: ${dictation}` }) };
  if (kind === 'none') return draft;
  if (kind === 'send-happy') {
    return { ...draft, interpret: async () => ({ command: { kind: 'yes' } }), decideOnDraft: async () => ({ kind: 'send' }) };
  }
  // A capable AI that correctly reads the request as a data deletion.
  return { ...draft, interpret: async () => ({ command: { kind: 'delete_data' } }), decideOnDraft: async () => null };
}

// Where in a draft someone can be when they ask to get out.
type State = 'recipient' | 'dictating' | 'review' | 'review-unheard' | 'changing' | 'after-error';
const STATES: State[] = ['recipient', 'dictating', 'review', 'review-unheard', 'changing', 'after-error'];

async function into(state: State, kind: AiKind = 'none') {
  const env = makeDeps({ emails: INBOX, people: { sarah: [SARAH] }, ai: ai(kind) });
  const a = new Assistant(env.deps);
  if (state === 'recipient') {
    await a.handle('write an email');
  } else {
    (await a.handle('email sarah')).onSpoken?.('done');
    if (state !== 'dictating') {
      const readback = await a.handle('I will be there at six');
      // An interrupted readback: they spoke over it.
      readback.onSpoken?.(state === 'review-unheard' ? 'interrupted' : 'done');
      if (state === 'changing') await a.handle('change it');
      if (state === 'after-error') await a.handle('blorp flibber');
    }
  }
  return { a, ...env };
}

const DELETE_REQUESTS = [
  'Wipe my data.',
  'Can you wipe my data please?',
  'I want you to wipe all of my data.',
  'Wipe my account data please.',
  'Delete my account',
  'Erase everything Tyto knows about me',
];

describe("Emmanuel's exact experience", () => {
  it.each<AiKind>(['none', 'send-happy', 'interprets'])('never traps him in the draft (AI: %s)', async (kind) => {
    const { a, account, mail } = await into('review', kind);
    const said: string[] = [];
    for (const line of ['Wipe my data.', 'Can you wipe my data please?', 'I want you to wipe all of my data.', 'Wipe my account data please.', 'Stop, stop.']) {
      said.push((await a.handle(line)).say);
    }
    // The first request is answered as a deletion request, not a draft question.
    expect(said[0]).toMatch(/erase/i);
    expect(said[0]).not.toMatch(/not sent|didn't send|say send|read it back/i);
    // Nothing was erased or sent without a separate yes.
    expect(account.wiped).toBe(false);
    expect(mail.sent).toHaveLength(0);
    // No reply repeats the previous one.
    for (let i = 1; i < said.length; i++) if (said[i]) expect(said[i]).not.toBe(said[i - 1]);
  });
});

describe('deletion from every draft state', () => {
  for (const state of STATES) {
    it.each(DELETE_REQUESTS)(`${state}: "%s" asks before erasing, and erases only on a plain yes`, async (line) => {
      const { a, account } = await into(state);
      const ask = await a.handle(line);
      expect(ask.say).toMatch(/erase/i);
      expect(ask.say).toMatch(/yes|go ahead/i);
      expect(account.wiped).toBe(false);
      const done = await a.handle('yes');
      await done.after?.();
      expect(account.wiped).toBe(true);
    });

    it(`${state}: anything but a plain yes erases nothing and keeps the draft`, async () => {
      for (const answer of ['no', 'um maybe', 'I will be there at six', 'what', 'send it']) {
        const { a, account, mail } = await into(state);
        await a.handle('wipe my data');
        const res = await a.handle(answer);
        await res.after?.();
        expect(account.wiped).toBe(false);
        expect(mail.sent).toHaveLength(0);
        const back = await a.handle('go back to my draft');
        expect(back.say).toMatch(/Sarah|who should it go to|starting an email|email/i);
      }
    });
  }

  it('the AI alone can never confirm an erase', async () => {
    const { a, account } = await into('review', 'send-happy');
    await a.handle('wipe my data');
    const res = await a.handle('sure thing whatever you think');
    await res.after?.();
    expect(account.wiped).toBe(false);
  });
});

const ESCAPES = [
  'Get me out of here.',
  'Go back.',
  "I'm done with this.",
  'Leave this email.',
  'Go to my inbox.',
  'Forget about this for now.',
  'Exit the draft',
  'Leave the draft',
];

describe('universal escape', () => {
  for (const state of STATES) {
    it.each(ESCAPES)(`${state}: "%s" leaves the draft and keeps it`, async (line) => {
      const { a, mail } = await into(state);
      const res = await a.handle(line);
      expect(res.say).not.toMatch(/thrown|discard/i);
      if (state !== 'recipient') expect(res.say).toMatch(/kept|keep/i);
      expect(mail.sent).toHaveLength(0);
      // Out of the draft: an inbox command now works normally.
      const inbox = await a.handle('check my email');
      expect(inbox.say).not.toMatch(/Polished|draft/i);
      expect(inbox.say).toMatch(/Sarah|Alex|Mom|unread/i);
      // And the draft is still there to come back to (recipient stage has nothing worth keeping).
      if (state !== 'recipient') {
        const back = await a.handle('go back to my draft');
        expect(back.say).toMatch(/Sarah/);
      }
    });

    it(`${state}: "stop, stop" stops and keeps the draft`, async () => {
      const { a, mail } = await into(state);
      const res = await a.handle('Stop, stop.');
      expect(res.then).toBe('pause');
      expect(mail.sent).toHaveLength(0);
    });

    it(`${state}: sign out, privacy and help are answered`, async () => {
      const { a, account } = await into(state);
      expect((await a.handle('what do you do with my data')).say).toMatch(/Anthropic|phone/);
      const help = await a.handle('help');
      expect(help.say).toMatch(/leave/i);
      const out = await a.handle('sign me out');
      expect(out.say).toMatch(/sign/i);
      if (out.then !== 'end') await (await a.handle('yes')).after?.();
      else await out.after?.();
      expect(account.signedOut).toBe(true);
    });
  }

  it('discarding is still explicit and still works', async () => {
    const { a, mail } = await into('review');
    expect((await a.handle('cancel')).say).toMatch(/gone|thrown|away|deleted|discard/i);
    expect(mail.sent).toHaveLength(0);
  });

  it('while dictating, an email that only mentions these words is still the email', async () => {
    const { a } = await into('dictating');
    const res = await a.handle('Please go back to the inbox at the office and get me out of the meeting at four');
    expect(res.say).toMatch(/Polished/);
  });
});

describe('after leaving', () => {
  it('"go to my inbox" and "my draft" work from outside the draft', async () => {
    const { a } = await into('review');
    expect((await a.handle('leave the draft')).say).toMatch(/Say "my draft"/);
    expect((await a.handle('go to my inbox')).say).toMatch(/Sarah|Alex|Mom/);
    expect((await a.handle('my draft')).say).toMatch(/Sarah/);
  });
});

describe('loop detection', () => {
  it.each<AiKind>(['none', 'send-happy'])('offers a way out after two misses, and parks the draft after more (AI: %s)', async (kind) => {
    const { a, mail } = await into('review', kind);
    const said: string[] = [];
    for (const line of ['blorp flibber', 'zork quux', 'wibble wobble', 'flarp', 'snorg']) said.push((await a.handle(line)).say);
    expect(said.slice(0, 3).join(' ')).toMatch(/You're editing a draft\. Would you like to leave it\?/);
    // Never the same reply twice running.
    for (let i = 1; i < said.length; i++) if (said[i]) expect(said[i]).not.toBe(said[i - 1]);
    // In the end the draft is set aside and they're back in control.
    expect(said.join(' ')).toMatch(/kept your draft|saved your draft|set your draft aside/i);
    // The words Tyto offers for getting back really do get back.
    if (/Say "my draft"/.test(said.join(' '))) {
      expect((await a.handle('my draft')).say).toMatch(/Sarah/);
      await a.handle('go to my inbox');
    }
    expect((await a.handle('check my email')).say).not.toMatch(/Polished|Not sent/);
    expect(mail.sent).toHaveLength(0);
  });

  it('"yes" to the offer leaves the draft; "no" stays in it', async () => {
    const yes = await into('review');
    await yes.a.handle('blorp flibber');
    const offer = await yes.a.handle('zork quux');
    expect(offer.say).toMatch(/Would you like to leave it\?/);
    const left = await yes.a.handle('yes');
    expect(left.say).toMatch(/kept/i);
    expect(yes.mail.sent).toHaveLength(0);
    expect((await yes.a.handle('check my email')).say).toMatch(/Sarah|Alex|Mom/);

    const no = await into('review');
    await no.a.handle('blorp flibber');
    await no.a.handle('zork quux');
    const stay = await no.a.handle('no');
    expect(stay.say).toMatch(/Sarah|draft/i);
    expect(no.mail.sent).toHaveLength(0);
  });
});
