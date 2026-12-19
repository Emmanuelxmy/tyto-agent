import { Assistant } from '../assistant';
import { makeDeps } from './fakes';

const roy = { name: 'Emmanuel Roy', email: 'emmanuel.roy@gmail.com', score: 6 };
const tremblay = { name: 'Emmanuel Tremblay', email: 'et@mail.mcgill.ca', score: 5 };
const people = { emmanuel: [roy, tremblay] };
const talk = async (a: Assistant, ...lines: string[]) => {
  let say = '';
  for (const l of lines) {
    const turn = await a.handle(l);
    turn.onSpoken?.('done');
    say = turn.say;
  }
  return say;
};

describe('saying who an email is for', () => {
  it.each(['email emmanuel from mcgill', 'email emmanuel at mcgill', 'send an email to emmanuel who works at mcgill', 'email emmanuel at work'])('"%s" goes straight to the right one', async (said) => {
    const { deps } = makeDeps({ people });
    expect(await talk(new Assistant(deps), said)).toBe('An email to Emmanuel Tremblay. What should it say?');
  });

  it('lists everyone by that name when the description fits nobody', async () => {
    const { deps } = makeDeps({ people });
    expect(await talk(new Assistant(deps), 'email emmanuel from toronto')).toMatch(/^I found 2 people called emmanuel\. 1, Emmanuel Roy, at gmail\. 2, Emmanuel Tremblay, at mcgill\./);
  });

  it('understands a description when asked which one', async () => {
    for (const said of ['the mcgill one', 'tremblay', 'his work email', 'the second one']) {
      const { deps } = makeDeps({ people });
      expect(await talk(new Assistant(deps), 'email emmanuel', said)).toBe('An email to Emmanuel Tremblay. What should it say?');
    }
  });

  it('switches to the other person when it picked wrong', async () => {
    for (const said of ['no the other one', 'the other emmanuel', 'wrong emmanuel', 'not him', 'no i meant tremblay', 'no the mcgill one']) {
      const { deps } = makeDeps({ people: { emmanuel: [{ ...roy, score: 30 }, tremblay] } });
      expect(await talk(new Assistant(deps), 'email emmanuel', said)).toBe('An email to Emmanuel Tremblay. What should it say?');
    }
  });

  it('keeps the message when the person changes', async () => {
    const { deps, mail } = makeDeps({ people: { emmanuel: [{ ...roy, score: 30 }, tremblay] } });
    const a = new Assistant(deps);
    await talk(a, 'email emmanuel saying lunch is at noon');
    expect(await talk(a, 'no the other emmanuel')).toBe('To Emmanuel Tremblay. Subject: Drafted subject. Polished: lunch is at noon Send it, change it, or cancel?');
    expect(mail.sent).toHaveLength(0);
    await a.handle('send');
    expect(mail.sent[0].msg.to).toBe('et@mail.mcgill.ca');
  });

  it('says so when there is no other person, and keeps the message', async () => {
    const { deps } = makeDeps({ people: { emmanuel: [roy], alex: [tremblay] } });
    const a = new Assistant(deps);
    await talk(a, 'email emmanuel saying hi');
    expect(await talk(a, 'wrong person')).toMatch(/^I don't know another emmanuel/);
    expect(await talk(a, 'alex')).toMatch(/^To Emmanuel Tremblay\..*Polished: hi/);
  });

  it('still takes an ordinary message that starts with "no"', async () => {
    const { deps } = makeDeps({ people });
    const a = new Assistant(deps);
    await talk(a, 'email emmanuel', 'the first one');
    expect(await talk(a, "no i can't make it on friday")).toMatch(/Polished: no i can't make it on friday/);
  });

  it('tells two addresses of the same person apart', async () => {
    const twin = { name: 'Emmanuel Roy', email: 'manu@gmail.com', score: 5 };
    const { deps } = makeDeps({ people: { emmanuel: [roy, twin] } });
    expect(await talk(new Assistant(deps), 'email emmanuel')).toMatch(/1, Emmanuel Roy, emmanuel dot roy at gmail\. 2, Emmanuel Roy, manu at gmail\./);
  });

  it('never mistakes the message itself for a correction', async () => {
    for (const said of ['the other one is broken', 'another person at the desk said hello', 'the wrong one arrived', 'no the report is late', 'not him again', 'a different one would be better']) {
      const { deps } = makeDeps({ people: { emmanuel: [{ ...roy, score: 30 }, tremblay] } });
      expect(await talk(new Assistant(deps), 'email emmanuel', said)).toBe(`To Emmanuel Roy. Subject: Drafted subject. Polished: ${said} Send it, change it, or cancel?`);
    }
  });

  it('starts fresh after "start over", even when the person changes', async () => {
    const { deps } = makeDeps({ people: { emmanuel: [{ ...roy, score: 30 }, tremblay] } });
    expect(await talk(new Assistant(deps), 'email emmanuel', 'old words', 'start over', 'no the other one')).toBe('An email to Emmanuel Tremblay. What should it say?');
  });
});
