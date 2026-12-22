import { Assistant } from '../assistant';
import { makeDeps, type FakeEmail } from './fakes';

const MAIL: FakeEmail[] = [
  { id: 'e', from: 'Elle Vance <elle@example.com>', subject: 'Wednesday', body: 'Can you do my shift on Wednesday? It starts at 2:15pm.', minutesAgo: 5 },
  { id: 'p', from: 'Streamly Plus <hey@streamly.example>', subject: 'Your plan', body: 'Your plan renews soon. The price is £9.99 a month.', minutesAgo: 9 },
  { id: 'l', from: 'Linda Kowalski <linda@example.com>', subject: 'Casserole', body: 'Heat the oven to 350 and leave it for forty minutes.', minutesAgo: 20 },
];
const setup = (emails: FakeEmail[]) => {
  const made = makeDeps({ emails, ai: { interpret: async (text) => (/girl/.test(text) ? { command: { kind: 'gist', sender: 'that girl' } } : /oven/.test(text) ? { command: { kind: 'look', text: 'oven' } } : /cost|price/.test(text) ? { command: { kind: 'look', text: 'monthly charge' } } : null) } });
  const a = new Assistant(made.deps);
  return { ...made, a, say: async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; } };
};

it('offers the one person, not a company, when they describe a person', async () => {
  const { say } = setup(MAIL.slice(0, 2));
  await say("what's new");
  const said = await say('oh and that girl wanted something the same day yeah');
  expect(said).toContain('Elle Vance');
  expect(said).not.toContain('Streamly');
});

it('answers from the other email they have heard when only that one mentions it, and says whose', async () => {
  const { say } = setup(MAIL);
  await say('read the one from linda');
  await say('read the one from elle');
  expect(await say('and how hot does the oven need to be then')).toBe('Linda Kowalski wrote: “Heat the oven to 350 and leave it for forty minutes.”');
});

it('never picks between two emails that both mention it', async () => {
  const { say } = setup([...MAIL, { id: 'o', from: 'Olga Reed <olga@example.com>', subject: 'Repair', body: 'The oven man comes at noon.', minutesAgo: 30 }]);
  for (const who of ['linda', 'olga', 'elle']) await say(`read the one from ${who}`);
  expect(await say('and how hot does the oven need to be then')).toMatch(/I don't see .* in Elle Vance's email/);
});

it('finds the figure when they ask how much in other words', async () => {
  const { say } = setup(MAIL);
  await say('read the one from streamly');
  expect(await say('so how much does that one cost me really')).toContain('£9.99');
});

describe('"my daughter"', () => {
  const FAMILY: FakeEmail[] = [
    { id: 'm', from: 'Savings Mart <ads@savingsmart.example>', subject: 'Weekly ad', body: 'Chicken 1.99 a pound.', minutesAgo: 400 },
    { id: 'l', from: 'Lucia Herrera <lucia@example.com>', subject: 'Mateo school', body: 'Mateo has a concert the 17th at 6. I pick you up at 5:15.', minutesAgo: 1000 },
  ];
  const ai = { interpret: async (text: string) => (/daughter/.test(text) ? { command: { kind: 'gist' as const, sender: 'my daughter' } } : null) };
  const open = (emails: FakeEmail[]) => {
    const made = makeDeps({ emails, ai });
    const a = new Assistant(made.deps);
    return { ...made, a, say: async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; } };
  };
  it('is someone they have already heard from, not a shop', async () => {
    const { say, a } = open(FAMILY);
    await say('read the one from lucia');
    const said = await say('okay and my daughter she write me');
    expect(said).toContain('Lucia Herrera');
    expect(said).not.toContain('Savings');
    await say('tell her yes i will be ready');
    expect(a.composer.view()?.toName ?? 'Lucia Herrera').toBe('Lucia Herrera');
  });
  it('is never a reply to a shop when there is nobody else', async () => {
    const { say, a } = open(FAMILY.slice(0, 1));
    expect(await say('okay and my daughter she write me')).toMatch(/What's their name\?$/);
    await say('tell her yes i will be ready');
    expect(a.composer.view()?.address ?? '').not.toContain('savings');
  });
});

it('works out what "tomorrow" means in an older email', async () => {
  const { say } = setup([{ id: 'j', from: 'Jean Alcott <jean@example.com>', subject: 'Lunch', body: 'Are you free tomorrow?', minutesAgo: 1500 }]);
  await say('read the one from jean');
  expect(await say('when is it')).toContain('So that means today.');
});

it('does not pass off a time as a price', async () => {
  const { say } = setup([{ id: 'g', from: 'Gemma Frost <gemma@example.com>', subject: 'Cover', body: 'Can you cover? Early is 6 to 2, late is 2 to 10.', minutesAgo: 50 }]);
  await say('read the one from gemma');
  expect(await say('so how much does that one cost me really')).toMatch(/I don't see/);
});

it('"the eye people" are the Larkfield Eye Clinic', async () => {
  const made = makeDeps({ ai: { interpret: async (text: string) => (/eye people/.test(text) ? { command: { kind: 'gist' as const, sender: 'the eye people' } } : null) }, emails: [
    { id: 'c', from: 'Larkfield Eye Clinic <bookings@larkfield.example>', subject: 'Your appointment', body: 'We can offer 11:20 on 7 January.', minutesAgo: 30 },
    { id: 'd', from: 'Pastor Daniel <daniel@example.com>', subject: 'Harvest', body: 'Can you bring the rice?', minutesAgo: 60 },
  ] });
  const a = new Assistant(made.deps);
  const say = async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; };
  await say("what's new");
  expect(await say('the eye people what are they saying')).toMatch(/^This might be it\. .*Larkfield Eye Clinic/);
});

it('"the property guy" stays the same person when they reply to him', async () => {
  const also = ['property', 'landlord', 'rent', 'flat'];
  const made = makeDeps({ ai: { interpret: async (text: string) => (/reply/.test(text) ? { command: { kind: 'reply' as const, to: 'the property guy', body: 'we will come', also } }
    : /property/.test(text) ? { command: { kind: 'gist' as const, sender: 'the property guy', also } } : null) }, emails: [
    { id: 'n', from: 'Nisha <nisha@example.com>', subject: 'flat??', body: 'any news from the landlord guy?', minutesAgo: 45 },
    { id: 'o', from: 'Owen Price <owen@example.com>', subject: 'Flat on Sable Road', body: 'The two-bed is 925 a month. I can show you at 11 or at 4:30.', minutesAgo: 90 },
  ] });
  const a = new Assistant(made.deps);
  const say = async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; };
  await say('read the one from nisha');
  expect(await say('yeah has he has the property guy replied')).toContain('Owen Price');
  expect(await say('sort him first please reply to the property guy that we will come')).toContain('Owen Price');
  expect(a.composer.view()?.address).toBe('owen@example.com');
});

describe('two people on the go', () => {
  const also = ['property', 'landlord', 'rent', 'flat'];
  const open = () => {
    const made = makeDeps({ ai: { interpret: async (text: string) => (/draft to nisha/.test(text) ? { command: { kind: 'resume_draft' as const, to: 'Nisha' } }
      : /tell (?:her|him) the/.test(text) ? { command: { kind: 'reply' as const, body: 'we can go and see it' } }
        : /property/.test(text) ? { command: { kind: 'gist' as const, sender: 'the property guy', also } } : null) }, emails: [
      { id: 'n', from: 'Nisha <nisha@example.com>', subject: 'flat??', body: 'any news from the landlord guy?', minutesAgo: 45 },
      { id: 'o', from: 'Owen Price <owen@example.com>', subject: 'Flat on Sable Road', body: 'The two-bed is 925 a month.', minutesAgo: 90 },
    ] });
    const a = new Assistant(made.deps);
    return { ...made, a, say: async (line: string) => { const t = await a.handle(line); t.onSpoken?.('done'); return t.say; } };
  };
  it('never hands over one person\'s draft when asked for another\'s', async () => {
    const { say, mail } = open();
    await say('read the one from owen');
    await say('tell him the flat looks good');
    await say('leave it for now');
    expect(await say('right go back to that draft to nisha again')).toMatch(/don't have a draft to Nisha.*Owen Price/);
    await say('send');
    expect(mail.sent).toHaveLength(0);
  });
  it('asks who "her" is when the open email is from "the property guy"', async () => {
    const { say, a } = open();
    await say('read the one from nisha');
    await say('yeah has he has the property guy replied');
    expect(await say('tell her the flat is fine and that we can go see it')).toMatch(/Nisha.*Owen Price/);
    await say('nisha');
    expect(a.composer.view()).toMatchObject({ address: 'nisha@example.com', body: expect.stringMatching(/flat is fine/i) });
  });
});
