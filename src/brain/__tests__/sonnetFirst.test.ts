// The draft conversation the Sonnet-first design is for: one draft kept and
// refined across loose, short remarks, a question in the middle, and a send
// that only the person's own word can make. The AI is scripted; what is
// tested is the phone's side: what it sends, what it keeps, what it says.
import type { AiClient, Review } from '../../ai/client';
import { Assistant } from '../assistant';
import { makeDeps, type FakeEmail } from './fakes';

const ALEX = { name: 'Alex Chen', email: 'alex.chen@work.example', score: 5 };
const INVITE: FakeEmail[] = [
  { id: 'inv', from: 'Alex Chen <alex.chen@work.example>', subject: 'Dinner Saturday', body: 'Would you like to come to dinner at ours on Saturday?', minutesAgo: 30 },
];

function scripted(reviews: Record<string, Review | null>) {
  const sent: string[] = [];
  const log = (...args: unknown[]) => sent.push(JSON.stringify(args));
  const ai: Partial<AiClient> = {
    interpret: async (...args) => { log('interpret', ...args); return null; },
    decideOnDraft: async (...args) => { log('decide', ...args); return null; },
    draftEmail: async (opts) => {
      log('draft', opts);
      return { subject: 'Saturday', body: `${opts.greet ? 'Hey [name], ' : ''}I'm really sorry, but I won't be able to make it. Thanks so much for inviting me.` };
    },
    // Plain edits ("make it warmer") take the direct edit call; same script.
    reviseEmail: async (draft, instruction, ...rest) => {
      log('revise', draft, instruction, ...rest);
      const r = reviews[instruction];
      return r?.kind === 'revise' ? r.draft : r?.kind === 'missing' ? { ...draft, missing: r.missing } : null;
    },
    reviewDraft: async (text, ...rest) => {
      log('review', text, ...rest);
      return text in reviews ? reviews[text] : { kind: 'unclear' };
    },
  };
  return { ai, sent };
}

async function say(a: Assistant, line: string): Promise<string> {
  const t = await a.handle(line);
  t.onSpoken?.('done');
  return t.say;
}

const CONVERSATION: Record<string, Review> = {
  "That's a little dramatic.": { kind: 'revise', draft: { subject: '', body: "Hey [name], thanks for the invite. Unfortunately, I won't be able to make it." } },
  'Actually, ask if we can do next week instead.': { kind: 'revise', draft: { subject: '', body: 'Hey [name], thanks for the invite. Could we do next week instead?' } },
  'make it a bit warmer.': { kind: 'revise', draft: { subject: '', body: "Hey [name], thanks so much for inviting me. I'd love to catch up. Would next week work for you?" } },
};

describe('one draft through loose revisions', () => {
  it('keeps the draft, answers who it is for, and sends only on their word', async () => {
    const { ai, sent } = scripted(CONVERSATION);
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);

    expect(await say(a, "Tell Alex I'm not coming, but be nice about it.")).toMatch(/Alex Chen\. Hey Alex, I'm really sorry, but I won't be able to make it\./);
    expect(await say(a, "That's a little dramatic.")).toMatch(/Hey Alex, thanks for the invite\. Unfortunately, I won't be able to make it\./);
    expect(await say(a, 'Actually, ask if we can do next week instead.')).toMatch(/Could we do next week instead\?/);

    const before = sent.length;
    expect(await say(a, 'Wait, who am I replying to again?')).toBe('Alex Chen.');
    expect(sent.length).toBe(before); // answered on the phone, no model call

    expect(await say(a, 'Okay, make it a bit warmer.')).toMatch(/I'd love to catch up\. Would next week work for you\?/);
    expect(made.mail.sent).toHaveLength(0);
    expect(await say(a, 'Perfect, send it.')).toMatch(/^Sent/);
    expect(made.mail.sent).toHaveLength(1);
    expect(made.mail.sent[0].msg.body).toBe("Hey Alex, thanks so much for inviting me. I'd love to catch up. Would next week work for you?");
    expect(made.mail.sent[0].msg.to).toBe('alex.chen@work.example');

    // Nothing about Alex, the address or the email itself reached the AI.
    for (const entry of sent) expect({ entry, leaked: /alex|chen|work\.example|dinner|ours on saturday/i.test(entry) }).toEqual({ entry, leaked: false });
    // The review saw the whole thread of requests, oldest first.
    expect(sent.filter((e) => e.startsWith('["review"')).pop()).toContain("That's a little dramatic.");
  });

  it('a question about the draft keeps it ready to send', async () => {
    const { ai } = scripted({ 'how long is my reply?': { kind: 'question', say: 'Two short sentences.' } });
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);
    await say(a, "Tell Alex I'm not coming, but be nice about it.");
    expect(await say(a, 'how long is my reply?')).toBe('Two short sentences.');
    expect(await say(a, 'send it')).toMatch(/^Sent/);
  });

  it("the AI calling it a send never sends", async () => {
    const { ai } = scripted({ 'yeah that works': { kind: 'send' } });
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);
    await say(a, "Tell Alex I'm not coming, but be nice about it.");
    expect(await say(a, 'yeah that works')).toMatch(/Not sent/);
    expect(made.mail.sent).toHaveLength(0);
  });

  it('a change needing a detail they never gave asks for it rather than inventing it', async () => {
    const { ai } = scripted({ 'add my phone number': { kind: 'missing', missing: 'your phone number' } });
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);
    await say(a, "Tell Alex I'm not coming, but be nice about it.");
    expect(await say(a, 'add my phone number')).toBe("I don't know your phone number. What should I put?");
    expect(made.mail.sent).toHaveLength(0);
  });

  it('falls back to the older path when the server has no review task', async () => {
    const { ai, sent } = scripted({ "That's a little dramatic.": null });
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);
    await say(a, "Tell Alex I'm not coming, but be nice about it.");
    await say(a, "That's a little dramatic.");
    expect(sent.some((e) => e.startsWith('["decide"'))).toBe(true);
    expect(made.mail.sent).toHaveLength(0);
  });

  it('with no name spoken, no placeholder greeting survives', async () => {
    const { ai } = scripted({});
    ai.draftEmail = async () => ({ subject: 'Saturday', body: "Hey [name], I can't make it." });
    const made = makeDeps({ emails: INVITE, ai, people: { alex: [ALEX] } });
    const a = new Assistant(made.deps);
    await say(a, 'read it');
    const t = await say(a, "reply saying I can't make it");
    expect(t).toMatch(/I can't make it\./);
    expect(t).not.toMatch(/\[name\]|Hey ,/);
  });
});
