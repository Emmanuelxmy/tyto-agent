// Ways people got stuck in conversations written by somebody who hadn't seen
// the code (set "aware2"): waiting for a name, half a sentence, a kept draft.
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

const sarah = { name: 'Sarah Jones', email: 'sarah@work.com', score: 1 };
const rig = (emails = INBOX, answers: Record<string, any> = {}) => {
  const made = makeDeps({ emails, people: { sarah: [sarah] } });
  const interpret = made.deps.ai.interpret.bind(made.deps.ai);
  made.deps.ai.interpret = (async (text: string, ...rest: any[]) => answers[text] ?? (interpret as any)(text, ...rest)) as any;
  const a = new Assistant(made.deps);
  const say = async (text: string) => {
    const turn = await a.handle(text);
    turn.onSpoken?.('done');
    a.onSpoken('done');
    return turn.say;
  };
  return { ...made, a, say };
};
const ELLIE = { id: 'e1', from: 'Ellie Thackray <ellie@home.com>', subject: 'Concert', body: 'My concert is Thursday at half six. Will you come?', minutesAgo: 20 };

describe('waiting for a name', () => {
  it('follows what they asked for instead of looking the sentence up', async () => {
    const { a, say } = rig(INBOX, { 'can you tell me what is new in there': { command: { kind: 'check_inbox' } } });
    await say('email zebedee');
    expect(a.view().draft?.stage).toBe('recipient');
    expect(await say('can you tell me what is new in there')).not.toMatch(/can't find|spell/i);
  });
  it('lets them leave', async () => {
    const { a, say } = rig();
    await say('email zebedee');
    expect(await say("actually leave it i'll deal with that after the holidays don't send")).toBe('Okay.');
    expect(a.view().draft ?? null).toBeNull();
  });
  it('never spells back a long remark as a name, even offline', async () => {
    const { say } = rig();
    await say('email zebedee');
    expect(await say('the cooler goes on the porch next to the big chairs')).not.toMatch(/can't find/);
  });
});

describe('who a reply is to', () => {
  it('"write back to her then" is the email just read', async () => {
    const { a, say } = rig([ELLIE]);
    await say("what's new");
    await say('read it');
    await say('write back to her then');
    expect(a.view().draft?.toName).toBe('Ellie Thackray');
  });
  it('offers the only person there is, and keeps the words', async () => {
    const { a, say } = rig([ELLIE]);
    expect(await say("reply saying i'll be there at six")).toBe('Reply to Ellie Thackray?');
    expect(await say('yes')).toMatch(/Your reply to Ellie Thackray\..*there at six/i);
    expect(a.view().draft?.body).toMatch(/there at six/i);
  });
});

describe('said again while Tyto asks who it is for', () => {
  it('takes the second version, not both', async () => {
    const { say } = rig([ELLIE]);
    await say("reply saying i'm gonna make it");
    await say('no reply saying not gonna make it');
    const read = await say('yes');
    expect(read).toMatch(/not gonna make it/i);
    expect(read).not.toMatch(/i'm gonna make it/i);
  });
});

describe('where things stand, when only the AI recognised the question', () => {
  const ask = 'is it in the post yet or what';
  const known = { [ask]: { command: { kind: 'orient', ask: 'sent' } } };
  it('keeps the choice and the words while Tyto asks who it is for', async () => {
    const { a, say } = rig(INBOX, known);
    await say("reply saying i'll bring the cake");
    expect(await say(ask)).not.toMatch(/Nothing's open|sent just now/);
    expect(await say('sarah')).toMatch(/bring the cake/i);
    expect(a.view().draft?.toName).toBe('Sarah Jones');
  });
  it('never sends by being asked', async () => {
    const { mail, say } = rig(INBOX, known);
    await say('email sarah');
    await say('see you at noon');
    await say(ask);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('half a sentence', () => {
  it('asks for the rest, and a bare date finishes it', async () => {
    const { mail, say } = rig();
    await say('email sarah');
    expect(await say("i'm planning to be back on the")).toMatch(/What comes next\?$/);
    expect(await say('the eighteenth')).toMatch(/back on the eighteenth\./i);
    expect(mail.sent).toHaveLength(0);
    await say('send');
    expect(mail.sent).toHaveLength(1);
  });
});

describe('a draft put aside or thrown away', () => {
  it('"bin it" is the draft they were just told about, and it can come back', async () => {
    const { mail, say } = rig();
    await say('reply to sarah');
    await say('thursday works');
    expect(await say('leave the draft')).toMatch(/kept|draft/i);
    expect(await say('did that go')).toMatch(/^No/);
    expect(await say('bin it')).toMatch(/^Okay, your draft to Sarah Jones is gone\. Undo/);
    expect(mail.actions).toHaveLength(0);
    expect(await say('undo')).toMatch(/thursday works/i);
  });
  it('a question about drafts brings nothing back', async () => {
    const { a, say } = rig(INBOX, { 'have i left anything half done in there': { command: { kind: 'resume_draft' } } });
    await say('email sarah');
    await say('see you at noon');
    await say('scrap it');
    expect(await say('have i left anything half done in there')).toMatch(/^No\. You threw away the one to Sarah Jones/);
    expect(a.view().draft ?? null).toBeNull();
  });
});
