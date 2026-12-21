// What Tyto does with ordinary speech: what reaches the AI, what goes with it,
// and what the phone does with the answer. The AI here is scripted, so this
// tests the plumbing, not the model's judgement.
import type { AiClient, Interpreted, Review } from '../../ai/client';
import { toCommand } from '../../ai/client';
import { Assistant } from '../assistant';
import type { DraftStore } from '../draftStore';
import { makeDeps, type FakeEmail } from './fakes';

const MAIL: FakeEmail[] = [
  { id: 'dan', from: 'Daniel Price <daniel@pricetax.example>', subject: 'Your return', minutesAgo: 50, body: 'Hi,\n\nI need the March receipts before I can finish your return. Could you send them by Thursday? Also, did you want to claim the home office? There is a flat rate this year, and I can work out which way of claiming is better for you once I know how many days a week you work there.\n\nDaniel' },
  { id: 'sarah', from: 'Sarah Jones <sarah@work.example>', subject: 'Friday meeting', minutesAgo: 90, body: 'Could we move Friday to ten instead of nine?\n\nSarah' },
];

function rig(answers: { interpret?: Record<string, Partial<Parameters<typeof toCommand>[0]>>; review?: Record<string, Review | null> } = {}, emails = MAIL) {
  const calls: { task: string; text: string; log: string[]; situation: string }[] = [];
  const ai: Partial<AiClient> = {
    canReview: () => true,
    interpret: async (text, _asked, situation, _recent, log = []) => {
      calls.push({ task: 'interpret', text, log: [...log], situation });
      const raw = answers.interpret?.[text];
      return raw ? toCommand({ kind: 'unknown', number: null, name: null, text: null, say: null, ...raw }) : null;
    },
    reviewDraft: async (text, _draft, _said, _reply, _greet, _style, context) => {
      calls.push({ task: 'review', text, log: [...(context?.log ?? [])], situation: context?.situation ?? '' });
      return answers.review?.[text] ?? null;
    },
    decideOnDraft: async (text) => { calls.push({ task: 'confirm', text, log: [], situation: '' }); return null; },
  };
  const screen = { open: false };
  const made = makeDeps({ emails, ai });
  let voice = 'v1';
  let before: string | undefined;
  const a = new Assistant({
    ...made.deps,
    settings: { open: () => { screen.open = true; }, close: () => { screen.open = false; }, isOpen: () => screen.open },
    voice: {
      ...made.deps.voice,
      installed: () => [{ id: 'v1', name: 'Ava', quality: 'enhanced', accent: 'American' }, { id: 'v2', name: 'Nathan', quality: 'enhanced', accent: 'American' }] as never,
      current: () => voice, previous: () => before, preview: () => {},
      choose: async (id: string) => { if (id !== voice) before = voice; voice = id; },
    },
  });
  const say = async (line: string, outcome: 'done' | 'stopped' = 'done') => {
    const t = await a.handle(line);
    t.onSpoken?.(outcome);
    await t.after?.();
    return t.say;
  };
  return { ...made, a, say, calls, screen, voice: () => voice };
}

const draftToDaniel = async (r: ReturnType<typeof rig>) => { for (const l of ["what's new", 'what did daniel price say', "tell him i'll send them thursday"]) await r.say(l); r.calls.length = 0; };
const elsewhere = (raw: Partial<Parameters<typeof toCommand>[0]>): Review => ({ kind: 'elsewhere', wants: toCommand({ kind: 'unknown', number: null, name: null, text: null, say: null, ...raw } as never) as Interpreted });

describe('ordinary speech', () => {
  it('describes what has happened without saying whose email it was or what it said', async () => {
    const r = rig();
    await r.say("what's new");
    await r.say('what did daniel price say');
    await r.say('is he annoyed with me');
    const { log } = r.calls[r.calls.length - 1];
    expect(log.length).toBeGreaterThan(1);
    expect(JSON.stringify(log)).not.toMatch(/daniel|price|return|receipts|sarah|friday/i);
  });

  it.each(['anything i actually need to deal with', 'find that email where somebody asked about a room', 'what should i say'])(
    'lets the AI work out "%s"', async (line) => {
      const r = rig();
      await r.say(line);
      expect(r.calls.map((c) => c.task)).toEqual(['interpret']);
    });

  it('finds someone by what they do, and says it is a guess', async () => {
    const line = "hang on wasn't there something from my accountant";
    const r = rig({ interpret: { [line]: { kind: 'find', name: 'my accountant', also: ['accounting', 'tax', 'return', 'receipts'] } } });
    expect(await r.say(line)).toMatch(/^This might be it\. .*Daniel Price/);
  });

  it('says what else an email asked', async () => {
    const line = 'did he ask me anything else';
    const r = rig({ interpret: { [line]: { kind: 'else' } } });
    await r.say("what's new");
    await r.say('what did daniel price say');
    expect(await r.say(line)).toMatch(/home office/);
  });

  it('never blames them for its own trouble', async () => {
    const r = rig();
    expect(await r.say('is any of this junk')).toMatch(/^I heard you/);
  });
});

describe('talking about a draft', () => {
  it('takes one call to answer a question about the original and keeps the draft', async () => {
    const line = 'wait did he ask me anything else';
    const r = rig({ review: { [line]: elsewhere({ kind: 'else' }) } });
    await draftToDaniel(r);
    expect(await r.say(line)).toMatch(/home office/);
    expect(r.calls.map((c) => c.task)).toEqual(['review']);
    expect(r.a.composer.active).toBe(true);
  });

  it('does not ask three times when the AI is unreachable', async () => {
    const r = rig();
    await draftToDaniel(r);
    expect(await r.say("actually that's a little too corporate")).toMatch(/hasn't changed/);
    expect(r.calls).toHaveLength(1);
  });

  it('undoes the last change in any words, and does not throw the email away', async () => {
    const r = rig({ review: {
      'too stiff': { kind: 'revise', draft: { subject: '', body: 'Thursday it is.' } },
      'forget that last thing i said': { kind: 'undo' },
    } });
    await draftToDaniel(r);
    const first = r.a.composer.view()!.body;
    await r.say('too stiff');
    expect(r.a.composer.view()!.body).toBe('Thursday it is.');
    await r.say('forget that last thing i said');
    expect(r.a.composer.view()!.body).toBe(first);
  });

  it('asks before signing out, and says what would be lost', async () => {
    const r = rig({ review: { 'just log me out of this': elsewhere({ kind: 'sign_out' }) } });
    await draftToDaniel(r);
    expect(await r.say('just log me out of this')).toMatch(/\?/);
    expect(r.account.signedOut).toBe(false);
  });

  it('cannot be sent, binned or erased by what the AI proposes', async () => {
    const r = rig({ review: Object.fromEntries(['send', 'trash', 'delete_data', 'archive', 'yes'].map((kind) => [`mm ${kind.replace('_', ' ')} whatever`, elsewhere({ kind })])) });
    await draftToDaniel(r);
    for (const k of ['send', 'trash', 'delete data', 'yes']) await r.say(`mm ${k} whatever`);
    expect(r.mail.sent).toHaveLength(0);
    expect(r.account.wiped).toBe(false);
    expect(r.mail.actions.filter((x) => x.startsWith('trash'))).toEqual([]);
  });
});

describe('settings by voice', () => {
  it('opens over a draft without losing it, and leaving never approves it', async () => {
    const r = rig();
    await draftToDaniel(r);
    const before = r.a.composer.view()!.body;
    await r.say('where are your settings');
    expect(r.screen.open).toBe(true);
    // The draft was read out before they left; "send" has to hear it again.
    expect(await r.say('send')).toMatch(/read it back first/);
    expect(r.mail.sent).toHaveLength(0);
    await r.say('close settings');
    expect(r.screen.open).toBe(false);
    expect(r.a.composer.view()!.body).toBe(before);
  });

  it('stops listening when VoiceOver is about to read the screen', async () => {
    const r = rig();
    const t = await r.a.handle('open settings', { voiceOverRunning: true } as never);
    expect(t.then).toBe('pause');
    expect(r.screen.open).toBe(true);
  });

  it('explains signing out instead of doing it', async () => {
    const r = rig();
    expect(await r.say('how do i sign out')).toMatch(/sign me out/);
    expect(r.account.signedOut).toBe(false);
  });

  it('goes back to the voice they had', async () => {
    const r = rig();
    await r.say('change voice');
    await r.say('keep this voice');
    expect(r.voice()).toBe('v2');
    expect(await r.say('go back to the previous voice')).toMatch(/Ava/);
    expect(r.voice()).toBe('v1');
  });
});

describe('who and what is kept', () => {
  it('asks which Alex when two addresses only say "Alex"', async () => {
    const r = rig({}, [
      { id: '1', from: 'Alex <alex.r@home.example>', subject: 'Keys', body: 'Did you find my keys?', minutesAgo: 5 },
      { id: '2', from: 'Alex <achen@office.example>', subject: 'Report', body: 'Is the report done?', minutesAgo: 50 },
    ]);
    await r.say("what's new");
    expect(await r.say('reply to alex')).toMatch(/\?/);
    expect(r.a.composer.active).toBe(false);
  });

  it('stores words as they are heard and tries again after a failed write', async () => {
    let stored: unknown = null;
    let broken = true;
    const store: DraftStore = {
      get: async () => null,
      set: async (_id, d) => { if (broken) throw new Error('locked'); stored = d; },
      clear: async () => { stored = null; },
    };
    let answer!: (d: null) => void;
    const made = makeDeps({ emails: MAIL, ai: { draftEmail: () => new Promise((r) => { answer = r; }) } });
    made.deps.account.id = async () => 'acct';
    made.deps.drafts = store;
    const a = new Assistant(made.deps);
    for (const l of ["what's new", 'what did daniel price say', 'reply']) (await a.handle(l)).onSpoken?.('done');
    broken = false;
    void a.handle('i will send the receipts on thursday');
    await new Promise((r) => setTimeout(r, 5));
    // The AI has not answered and the app could be killed right now.
    expect(JSON.stringify(stored)).toContain('i will send the receipts on thursday');
    answer(null);
  });

  it('tells them on return that an email did not go, if they left while it was sending', async () => {
    const r = rig();
    await draftToDaniel(r);
    let fail!: (e: Error) => void;
    r.mail.onSend(() => new Promise((_res, rej) => { fail = rej; }));
    const sending = r.a.handle('send');
    await new Promise((res) => setTimeout(res, 5));
    r.a.onSessionEnd();
    fail(new Error('network down'));
    const missed = await sending;
    expect(r.a.opener().say).toBe(missed.say);
    expect(r.a.composer.active || r.a.composer.parkedName).toBeTruthy();
  });
});
