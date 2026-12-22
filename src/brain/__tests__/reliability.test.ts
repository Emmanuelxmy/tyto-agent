// Goals that failed in the first recorded walkthrough and in the simulated
// conversations: the wrong person, a lost question, a lost message, a dead end.
import type { AiClient, Interpreted, Review } from '../../ai/client';
import { toCommand } from '../../ai/client';
import { Assistant } from '../assistant';
import { Conversation, type ConversationDeps } from '../conversation';
import { makeDeps, type FakeEmail } from './fakes';

type Raw = Partial<Parameters<typeof toCommand>[0] & object>;
const full = (raw: Raw) => toCommand({ kind: 'unknown', number: null, name: null, text: null, say: null, ...raw } as never) as Interpreted;

const MAIL: FakeEmail[] = [
  { id: 'rico', from: 'Rico Alvarez <rico@home.example>', subject: 'Match', minutesAgo: 20, body: 'You still coming to watch the match at mine? Kick-off is at 8.' },
  { id: 'phone', from: 'Phone Co <bills@phone.example>', subject: 'Your bill', minutesAgo: 90, body: 'Your bill of 27.50 will be taken on the 28th.' },
  { id: 'rota', from: 'Ward Rota <rota@ward.example>', subject: 'Swap approved', minutesAgo: 200, body: 'Your swap is approved. You are now on the 24th.' },
];

function rig(answers: Record<string, Raw> = {}, emails = MAIL, review: Record<string, Review> = {}) {
  const ai: Partial<AiClient> = {
    canReview: () => true,
    interpret: async (text) => (answers[text] ? full(answers[text]) : null),
    reviewDraft: async (text) => review[text] ?? null,
    decideOnDraft: async () => null,
  };
  const made = makeDeps({ emails, ai });
  const a = new Assistant(made.deps);
  const say = async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; };
  return { ...made, a, say };
}

describe('the person they named, never the one before', () => {
  it('answers about Rico when they say Rico, even if the AI leaves him out', async () => {
    const r = rig({ 'rico rico what time': { kind: 'when' } });
    await r.say("what's new");
    await r.say('read the one from phone co');
    expect(await r.say('rico rico what time')).toMatch(/^Rico Alvarez/);
    await r.say("tell him i'll bring crisps");
    expect(r.a.composer.view()?.address).toBe('rico@home.example');
  });

  it('stays on the open email when somebody else is only mentioned', async () => {
    const r = rig({ 'what did they say about rico': { kind: 'look', text: 'rico' } });
    await r.say("what's new");
    await r.say('read the one from phone co');
    expect(await r.say('what did they say about rico')).toMatch(/Phone Co/);
  });

  it('"what did Rico want again" during a reply to somebody else is about Rico', async () => {
    const r = rig();
    for (const l of ["what's new", 'what did phone co say', 'tell them that is fine']) await r.say(l);
    expect(r.a.composer.view()?.address).toBe('bills@phone.example');
    expect(await r.say('wait what did rico want again')).toMatch(/Rico Alvarez/);
    expect(r.a.composer.parkedName).toBe('Phone Co');
  });

  it('an email known by its topic is found, not asked about', async () => {
    const r = rig({ 'the rota one did they say yes': { kind: 'gist', text: 'rota' } });
    await r.say("what's new");
    expect(await r.say('the rota one did they say yes')).toMatch(/Ward Rota/);
  });
});

describe('a message is never lost while Tyto asks who it is for', () => {
  it('keeps everything said, through a correction, until they name someone', async () => {
    const r = rig({ 'no i said six a m': { kind: 'reply', text: 'no i said six a m' } });
    const asked = await r.say('reply saying the early one starts at sex');
    expect(asked).toMatch(/^Reply to whose email\?.*Rico Alvarez.*Phone Co/);
    await r.say('no i said six a m');
    await r.say('rico');
    const draft = r.a.composer.view()!;
    expect(draft.address).toBe('rico@home.example');
    expect(draft.body).toMatch(/early one starts/i);
    expect(draft.body).toMatch(/six a m/i);
  });

  it('keeps it when Tyto was already asking which email', async () => {
    const r = rig({ 'has my lad written': { kind: 'gist', name: 'my lad' } });
    await r.say("what's new");
    expect(await r.say('has my lad written')).toMatch(/Rico Alvarez\. That one\?$/); // not Phone Co
    await r.say('tell him four is grand');
    expect(r.a.composer.view()).toMatchObject({ address: 'rico@home.example', body: expect.stringMatching(/four is grand/i) });
  });

  it('asking what somebody said does not carry out the waiting request on them', async () => {
    const r = rig({ 'what did rico say though': { kind: 'gist', name: 'rico' } });
    await r.say("what's new");
    await r.say('archive it');
    await r.say('what did rico say though');
    expect(r.mail.actions.filter((x) => x.startsWith('archive'))).toEqual([]);
  });
});

describe('"email from Friday" (WALK-005)', () => {
  // The test clock says Sunday 18 October 2026, 3 pm.
  const FRIDAY_SUBJECT: FakeEmail = { id: 'fs', from: 'Dana Cole <dana@x.example>', subject: 'Friday', minutesAgo: 24 * 60, body: 'Could we meet at ten?' };
  const ON_FRIDAY: FakeEmail = { id: 'fd', from: 'Omar Haddad <omar@x.example>', subject: 'Boxes', minutesAgo: 2 * 24 * 60, body: 'The boxes are in the hall.' };
  const OLDER: FakeEmail = { id: 'old', from: 'Lee Park <lee@x.example>', subject: 'Paint', minutesAgo: 6 * 24 * 60, body: 'Blue or green?' };

  it.each(['find my email from friday', 'find the email from friday', 'read the email from friday'])('"%s" finds the one called Friday', async (line) => {
    expect(await rig({}, [FRIDAY_SUBJECT, OLDER]).say(line)).toMatch(/^From Dana Cole/);
  });
  it('finds the one that came on Friday', async () => {
    expect(await rig({}, [ON_FRIDAY, OLDER]).say('find my email from friday')).toMatch(/^From Omar Haddad/);
  });
  it('offers both when both exist', async () => {
    const said = await rig({}, [FRIDAY_SUBJECT, ON_FRIDAY, OLDER]).say('find my email from friday');
    expect(said).toMatch(/Dana Cole/); expect(said).toMatch(/Omar Haddad/); expect(said).not.toMatch(/Lee Park/);
  });
  it('says plainly when there is neither', async () => {
    expect(await rig({}, [OLDER]).say('find my email from friday')).toBe("I couldn't find any email from Friday, or about it.");
  });
  it('still finds a person called Friday', async () => {
    const r = rig({}, [{ ...OLDER, from: 'Joe Friday <joe@x.example>' }]);
    expect(await r.say('find my email from friday')).toMatch(/^From Joe Friday/);
  });
});

describe('mark as read (WALK-006)', () => {
  it('works however it is asked', async () => {
    const r = rig({ 'i am done with that so make it read would you': { kind: 'mark_read' } });
    await r.say("what's new");
    (await r.a.handle('what did rico say')).onSpoken?.('stopped');
    await r.say('i am done with that so make it read would you');
    expect(r.mail.actions).toEqual(['read:rico']);
  });
  it('says so when it already is', async () => {
    const r = rig({}, [{ ...MAIL[1], unread: false }]);
    await r.say('read the email from phone co');
    expect(await r.say('mark it as read')).toBe("It's already marked as read.");
  });
});

describe('questions about Tyto', () => {
  const line = 'if i sign out does my draft get deleted';
  it.each(["Yes, signing out erases an unsent draft. Sent email isn't affected.", 'Binned email can be brought back for 30 days.'])('says "%s"', async (answer) => {
    expect(await rig({ [line]: { kind: 'answer', say: answer } }).say(line)).toBe(answer);
  });
  it.each(["I've sent it.", 'Sent.', 'It has been deleted.', 'Your email was archived.', 'Done, I archived that.', "That's sent now."])('never lets the AI claim "%s"', async (claim) => {
    expect(await rig({ [line]: { kind: 'chat', say: claim } }).say(line)).not.toContain(claim);
  });
});

describe('coming back after a pause (WALK-003, WALK-007)', () => {
  it('asks the trash question again, and still needs a fresh yes', async () => {
    const r = rig();
    await r.say("what's new");
    await r.say('read the one from phone co');
    expect(await r.say('delete it')).toMatch(/to the trash\?$/);
    r.a.onSessionEnd();
    expect(r.mail.actions.join()).not.toMatch(/trash/);
    expect(r.a.opener(true).say).toMatch(/^Move Phone Co's email.* to the trash\?$/);
    expect(r.mail.actions.join()).not.toMatch(/trash/);
    await r.say('yes please');
    expect(r.mail.actions).toContain('trash:t-phone');
  });

  it('does not bring the question back once they have moved on, or on a fresh start', async () => {
    const r = rig();
    await r.say("what's new");
    await r.say('read the one from phone co');
    await r.say('delete it');
    await r.say('no');
    r.a.onSessionEnd();
    expect(r.a.opener(true).say).not.toMatch(/trash/);
  });

  it('ends on one question, never on a bare position', async () => {
    const r = rig();
    await r.say("what's new");
    r.a.onSessionEnd();
    expect(r.a.opener(true).say).toMatch(/\?$/);
    await r.say('read the one from rico');
    r.a.onSessionEnd();
    expect(r.a.opener(true).say).toMatch(/^You're on Rico Alvarez's email.*\?$/);
  });
});

describe('"hang on, someone at the door" with a draft open', () => {
  it('goes quiet and keeps the draft', async () => {
    const line = "hang on there's someone at the door";
    const r = rig({}, MAIL, { [line]: { kind: 'elsewhere', wants: full({ kind: 'hold' }) } });
    for (const l of ["what's new", 'what did rico say', 'tell him i will be there']) await r.say(l);
    const t = await r.a.handle(line);
    expect(t.then).toBe('pause');
    expect(r.a.composer.view()?.address).toBe('rico@home.example');
  });
});

describe('a tap after speaking that was not recognised (WALK-002)', () => {
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
  function talk(results: { kind: 'silence'; sound?: boolean }[]) {
    const spoken: string[] = [];
    let end: ((r: any) => void) | null = null;
    const deps: ConversationDeps = {
      speaker: { speak: async (t) => { spoken.push(t); return 'done'; }, stop: () => {} },
      listener: { listen: () => new Promise((r) => { end = r; }), finish: () => end?.(results.shift()), cancel: () => end?.({ kind: 'cancelled' }) },
      cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
      brain: { opener: () => ({ say: '' }), handle: async () => ({ say: 'ok' }), onSilence: () => ({ say: 'Still there?' }), hints: () => [] },
      keepAwake: { on: () => {}, off: () => {} },
    };
    return { convo: new Conversation(deps), spoken };
  }

  it('says it missed that and keeps listening', async () => {
    const { convo, spoken } = talk([{ kind: 'silence', sound: true }]);
    convo.tap(); await flush();
    convo.tap(); await flush();
    expect(spoken.filter(Boolean)).toEqual(['I missed that. Say it again?']);
    expect(convo.state.get()).toMatchObject({ phase: 'listening', paused: false });
  });

  it('pauses on a second tap, so a noisy room never traps anyone', async () => {
    const { convo } = talk([{ kind: 'silence', sound: true }, { kind: 'silence', sound: true }]);
    convo.tap(); await flush();
    convo.tap(); await flush();
    convo.tap(); await flush();
    expect(convo.state.get().paused).toBe(true);
  });

  it('a tap with nothing said still means not now', async () => {
    const { convo, spoken } = talk([{ kind: 'silence' }]);
    convo.tap(); await flush();
    convo.tap(); await flush();
    expect(spoken.filter(Boolean)).toEqual([]);
    expect(convo.state.get().paused).toBe(true);
  });
});
