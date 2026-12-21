// The tester conversations: writing by intention, revising without losing
// earlier changes, a forgotten question pointed out, follow-up questions that
// keep the draft, suggestions taken only on a yes, and a stated writing
// preference remembered. The AI is a scripted stand-in; what's tested is the
// phone: what it sends, keeps, says, and never lets slip.
import type { AiClient, Interpreted, Review } from '../../ai/client';
import { Assistant } from '../assistant';
import { memoryStyle } from '../compose';
import { makeDeps, type FakeEmail } from './fakes';

const SARAH = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };
const DINNER: FakeEmail[] = [{
  id: 'sj', from: 'Sarah Jones <sarah@example.com>', to: 'Me <me@example.com>, Priya Natarajan <priya@example.com>', cc: 'Tom Lee <tom@example.com>',
  subject: 'Dinner and the proposal', minutesAgo: 20,
  body: 'Does Thursday at seven work for dinner? Also, have you had a chance to review the proposal?',
}];
const ONE_QUESTION: FakeEmail[] = [{ ...DINNER[0], body: 'Does Thursday at seven work for dinner?' }];
const OLDER: FakeEmail = { id: 'old', from: 'Lincoln School <office@lincoln.example>', subject: 'Field trip', minutesAgo: 300, body: 'The form is due Friday.' };

interface Script {
  drafts?: Record<string, string>;
  reviews?: Record<string, Review>;
  edits?: Record<string, string>;
  hears?: Record<string, Interpreted>;
}

function scripted(script: Script) {
  const log: string[] = [];
  const record = (...a: unknown[]) => log.push(JSON.stringify(a));
  const ai: Partial<AiClient> = {
    interpret: async (text, ...rest) => { record('interpret', text, ...rest); return script.hears?.[text] ?? null; },
    decideOnDraft: async (...a) => { record('decide', ...a); return null; },
    draftEmail: async (opts) => {
      record('draft', opts);
      const body = script.drafts?.[opts.dictation];
      return body ? { subject: 'Thursday', body } : { subject: 'Note', body: opts.dictation };
    },
    reviseEmail: async (draft, instruction, ...rest) => {
      record('revise', draft, instruction, ...rest);
      const body = script.edits?.[instruction] ?? Object.entries(script.edits ?? {}).find(([k]) => instruction.startsWith(k))?.[1];
      return body ? { subject: draft.subject, body } : null;
    },
    reviewDraft: async (text, ...rest) => { record('review', text, ...rest); return script.reviews?.[text] ?? { kind: 'unclear' }; },
  };
  return { ai, log };
}

async function say(a: Assistant, line: string): Promise<string> {
  const t = await a.handle(line);
  t.onSpoken?.('done');
  return t.say;
}

function setup(emails: FakeEmail[], script: Script, style = memoryStyle()) {
  const { ai, log } = scripted(script);
  const made = makeDeps({ emails, ai, people: { sarah: [SARAH] } });
  (made.deps.mail as { myAddress?: () => Promise<string> }).myAddress = async () => 'me@example.com';
  const a = new Assistant({ ...made.deps, style });
  return { a, log, mail: made.mail, style };
}

describe('writing by intention, revised as often as they like', () => {
  const SCRIPT: Script = {
    drafts: { "Thursday works and I'm looking forward to seeing her.": 'Hi [name], Thursday works perfectly for me. Looking forward to seeing you!' },
    edits: { 'make it a little less enthusiastic.': 'Hi [name], Thursday works for me. See you then.' },
    reviews: {
      'And ask whether I should bring anything.': { kind: 'revise', draft: { subject: '', body: 'Hi [name], Thursday works for me. Should I bring anything? See you then.' } },
    },
  };

  it('keeps every earlier change and sends exactly what was last read out', async () => {
    const { a, log, mail } = setup(DINNER, SCRIPT);
    expect(await say(a, "Tell Sarah Thursday works and I'm looking forward to seeing her.")).toMatch(/Hi Sarah, Thursday works perfectly for me\. Looking forward to seeing you/);
    expect(await say(a, 'Actually, make it a little less enthusiastic.')).toMatch(/Hi Sarah, Thursday works for me\. See you then\./);
    expect(await say(a, 'And ask whether I should bring anything.')).toMatch(/Should I bring anything\?/);

    // The last call saw the whole thread of what they asked for, in order.
    const last = log.filter((e) => e.startsWith('["review"')).pop()!;
    expect(last).toMatch(/Thursday works and I'm looking forward.*make it a little less enthusiastic/);

    expect(await say(a, 'Send it.')).toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].msg.body).toBe('Hi Sarah, Thursday works for me. Should I bring anything? See you then.');
    // Her name and address stayed on the phone.
    for (const e of log) expect({ e, leaked: /sarah|sarah@example\.com|proposal/i.test(e) }).toEqual({ e, leaked: false });
  });
});

describe('a question they forgot to answer', () => {
  const SCRIPT: Script = {
    drafts: { 'Thursday works': 'Thursday works for me.' },
    edits: { 'Add a sentence that says': "Thursday works for me. I'm halfway through the proposal and will send notes on Friday." },
  };

  it('is mentioned once, quoted from her email, and answered in their words', async () => {
    const { a, log } = setup(DINNER, SCRIPT);
    await say(a, 'read the email from Sarah');
    const first = await say(a, 'tell her Thursday works');
    expect(first).toMatch(/Thursday works for me\. Sarah also asked if you have had a chance to review the proposal\. Send it, or change it\?$/);
    expect(await say(a, 'yes')).toBe('What would you like to say about it?');
    const next = await say(a, "I'm halfway through it and will send notes on Friday");
    expect(next).toMatch(/halfway through the proposal/);
    expect(next).not.toMatch(/also asked/);
    // Only their own answer went to the AI, never her question.
    const edit = log.filter((e) => e.startsWith('["revise"')).pop()!;
    expect(edit).toContain("Add a sentence that says (I'm halfway through it and will send notes on Friday)");
    for (const e of log) expect({ e, leaked: /review the proposal|had a chance/i.test(e) }).toEqual({ e, leaked: false });
  });

  it('is not mentioned when the email asked only one thing', async () => {
    const { a } = setup(ONE_QUESTION, { drafts: { 'Thursday works': 'Thursday works for me.' } });
    await say(a, 'read the email from Sarah');
    expect(await say(a, 'tell her Thursday works')).not.toMatch(/also asked/);
  });

  it('is not mentioned when the reply already covers both', async () => {
    const { a } = setup(DINNER, { drafts: { 'Thursday works and I have reviewed the proposal': 'Thursday works, and I have reviewed the proposal.' } });
    await say(a, 'read the email from Sarah');
    expect(await say(a, 'tell her Thursday works and I have reviewed the proposal')).not.toMatch(/also asked/);
  });

  it('can be ignored: "send it" sends the reply as it is', async () => {
    const { a, mail } = setup(DINNER, SCRIPT);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    expect(await say(a, 'send it')).toMatch(/^Sent/);
    expect(mail.sent[0].msg.body).toBe('Thursday works for me.');
  });
});

describe('follow-up questions keep the draft', () => {
  const SCRIPT: Script = {
    drafts: { 'Thursday works': 'Thursday works for me.' },
    reviews: {
      'What was the original time?': { kind: 'elsewhere' },
      'Actually, go back to the previous email.': { kind: 'elsewhere' },
      'How does my reply sound?': { kind: 'question', say: 'Clear and friendly. It only answers the dinner, though.' },
      'Is that too formal?': { kind: 'question', say: "No, it's relaxed." },
      'What would you suggest?': { kind: 'suggest', say: "I'd add a quick line about the proposal. Want that?", draft: { subject: '', body: "Thursday works for me. I'll get back to you on the proposal." } },
    },
    hears: {
      'What was the original time?': { command: { kind: 'ask', aspect: 'when' } },
      'Actually, go back to the previous email.': { command: { kind: 'previous' } },
    },
  };

  it('answers about her email, opinions and suggestions without losing the reply', async () => {
    const { a, mail } = setup([...DINNER, OLDER], SCRIPT);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');

    expect(await say(a, 'Wait, what did she actually say?')).toMatch(/Does Thursday at seven work for dinner\?/);
    expect(await say(a, 'What was the original time?')).toMatch(/seven/i);
    expect(await say(a, 'Who else was included?')).toBe('It went to you and Priya Natarajan, with Tom Lee copied.');
    expect(await say(a, 'How does my reply sound?')).toBe('Clear and friendly. It only answers the dinner, though.');
    expect(await say(a, 'Is that too formal?')).toBe("No, it's relaxed.");
    expect(await say(a, 'What would you suggest?')).toBe("I'd add a quick line about the proposal. Want that?");
    expect(mail.sent).toHaveLength(0);
    expect(await say(a, 'yes please')).toMatch(/I'll get back to you on the proposal\./);
    expect(await say(a, 'send it')).toMatch(/^Sent/);
    expect(mail.sent[0].msg.body).toBe("Thursday works for me. I'll get back to you on the proposal.");
  });

  it('a suggestion they ignore is never applied, and "send" sends what they heard', async () => {
    const { a, mail } = setup(DINNER, SCRIPT);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    await say(a, 'What would you suggest?');
    expect(await say(a, 'send it')).toMatch(/^Sent/);
    expect(mail.sent[0].msg.body).toBe('Thursday works for me.');
  });

  it('a yes after something else is not taken as agreeing to an old suggestion', async () => {
    const { a, mail } = setup(DINNER, SCRIPT);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    await say(a, 'What would you suggest?');
    await say(a, 'Is that too formal?');
    expect(await say(a, 'yes')).toMatch(/Not sent/);
    expect(mail.sent).toHaveLength(0);
  });

  it('going back to the previous email sets the draft aside, not away', async () => {
    const { a } = setup([...DINNER, OLDER], SCRIPT);
    await say(a, 'check my email');
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    expect(await say(a, 'Actually, go back to the previous email.')).toMatch(/^I'll keep your draft to Sarah Jones\./);
    expect(await say(a, 'back to my draft')).toMatch(/Your reply to Sarah Jones\./);
  });

  it('"who else was on it" works while just reading too', async () => {
    const { a } = setup(DINNER, SCRIPT);
    await say(a, 'read the email from Sarah');
    expect(await say(a, 'was anyone copied')).toBe('It went to you and Priya Natarajan, with Tom Lee copied.');
  });
});

describe('how they like to write', () => {
  it('a stated preference is remembered and sent with later writing, as their words', async () => {
    const style = memoryStyle();
    const { a, log } = setup(DINNER, {
      drafts: { 'Thursday works': 'Thursday works for me!' },
      reviews: { "I never use exclamation marks": { kind: 'revise', draft: { subject: '', body: 'Thursday works for me.' }, remember: 'No exclamation marks.' } },
    }, style);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    expect(await say(a, 'I never use exclamation marks')).toMatch(/Thursday works for me\./);
    expect(style.notes()).toEqual(['No exclamation marks.']);
    await say(a, 'cancel');
    await say(a, 'tell her Thursday works');
    const draftCall = log.filter((e) => e.startsWith('["draft"')).pop()!;
    expect(draftCall).toContain('"style":["No exclamation marks."]');
  });
});

describe('when the AI fails mid-conversation', () => {
  it('the draft survives, nothing is sent, and "send" still works', async () => {
    const { a, mail } = setup(DINNER, { drafts: { 'Thursday works': 'Thursday works for me.' } });
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    // No review, no decision, no edit: everything returns nothing.
    expect(await say(a, 'hmm make it sound a bit more like me')).not.toMatch(/^Sent/);
    expect(mail.sent).toHaveLength(0);
    expect(await say(a, 'read it back')).toMatch(/Thursday works for me\./);
    expect(await say(a, 'send it')).toMatch(/^Sent/);
    expect(mail.sent[0].msg.body).toBe('Thursday works for me.');
  });

  it('an offered change can still be taken after the connection drops: it is already on the phone', async () => {
    const { ai } = scripted({
      drafts: { 'Thursday works': 'Thursday works for me.' },
      reviews: { 'What would you suggest?': { kind: 'suggest', say: "I'd mention the proposal. Want that?", draft: { subject: '', body: "Thursday works for me. More on the proposal soon." } } },
    });
    const made = makeDeps({ emails: DINNER, ai, people: { sarah: [SARAH] } });
    const a = new Assistant(made.deps);
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    await say(a, 'What would you suggest?');
    ai.reviewDraft = async () => null;
    ai.reviseEmail = async () => null;
    expect(await say(a, 'go on then')).toMatch(/More on the proposal soon\./);
  });

  it('"nah, leave it" lets an offer go without touching the draft', async () => {
    const { a, mail } = setup(DINNER, {
      drafts: { 'Thursday works': 'Thursday works for me.' },
      reviews: { 'What would you suggest?': { kind: 'suggest', say: "I'd mention the proposal. Want that?", draft: { subject: '', body: 'Changed.' } } },
    });
    await say(a, 'read the email from Sarah');
    await say(a, 'tell her Thursday works');
    await say(a, 'What would you suggest?');
    await say(a, 'nah leave it');
    expect(await say(a, 'read it back')).toMatch(/Thursday works for me\./);
    expect(mail.sent).toHaveLength(0);
  });
});
