import { Assistant } from '../assistant';
import {
  closestWord, findDoubt, lettersFrom, memorySpellings, replaceWord, settleDoubt, spelledCorrection, spellOut,
} from '../spelling';
import type { InputMeta } from '../types';
import { makeDeps } from './fakes';

const SARAH = { name: 'Sarah Jones', email: 'sarah@example.com', score: 9 };
const ai = {
  draftEmail: async ({ dictation }: { dictation: string }) => ({ subject: 'Hello', body: dictation }),
  reviseEmail: async (draft: { subject: string; body: string }, instruction: string) => ({ subject: draft.subject, body: `${draft.body} [${instruction}]` }),
};
const DOUBT = { heard: 'Tito', options: ['Tito', 'Typo', 'Tyto'] };
const dictation = (doubt = DOUBT): InputMeta => ({ mode: 'dictation', doubt });

async function draftWith(a: Assistant, body: string, meta?: InputMeta) {
  (await a.handle('email sarah')).onSpoken?.('done');
  return a.handle(body, meta);
}

describe('letters', () => {
  it.each([
    ['T Y T O', 'tyto'],
    ['t-y-t-o', 'tyto'],
    ['T, Y, T, O.', 'tyto'],
    ['tango yankee tango oscar', 'tyto'],
    ['capital B r e g e r', 'breger'],
    ['A s h l e y', 'ashley'],
    ['m a double t', 'matt'],
  ])('%s → %s', (said, word) => expect(lettersFrom(said)).toBe(word));

  it.each(['tito', 'see you tomorrow', 'a', 'I am here'])('%s is not spelling', (said) => expect(lettersFrom(said)).toBeNull());

  it('says letters one by one', () => expect(spellOut('Tyto')).toBe('T, Y, T, O'));

  it.each([
    ["it's spelled T Y T O", { word: 'tyto' }],
    ['spell it T Y T O', { word: 'tyto' }],
    ['no, spelled B R E G E R', { word: 'breger' }],
    ['Tyto is spelled T Y T O', { word: 'tyto', target: 'Tyto' }],
  ])('%s', (said, out) => expect(spelledCorrection(said)).toEqual(out));

  it('finds the word meant', () => {
    expect(closestWord('Thanks for Tito, see you then', 'tyto')).toBe('Tito');
    expect(replaceWord('Tito is great. I love tito.', 'Tito', 'tyto')).toBe('Tyto is great. I love tyto.');
  });
});

describe('when the recognizer is unsure of a name', () => {
  it('notices alternatives that spell a name differently', () => {
    expect(findDoubt([
      { transcript: 'I love using Tito every morning', confidence: 0.6 },
      { transcript: 'I love using Tyto every morning', confidence: 0.55 },
    ])).toEqual({ heard: 'Tito', options: ['Tito', 'Tyto'] });
  });

  it('ignores ordinary words, sure names, and different sentences', () => {
    expect(findDoubt([
      { transcript: 'I will be there at six', confidence: 0.6 },
      { transcript: 'I will be their at six', confidence: 0.58 },
    ])).toBeNull();
    expect(findDoubt([
      { transcript: 'Say hi to Ashley', confidence: 0.9, segments: [{ segment: 'Ashley', confidence: 0.95 }] },
      { transcript: 'Say hi to Ashlee', confidence: 0.7 },
    ])).toBeNull();
    expect(findDoubt([
      { transcript: 'Meet Tito at noon', confidence: 0.8 },
      { transcript: 'Meat to go at new', confidence: 0.4 },
    ])).toBeNull();
  });

  it('asks about a lone name only when the recognizer scored it low', () => {
    expect(findDoubt([{ transcript: 'Tell Breger hello', confidence: 0.5, segments: [{ segment: 'Breger', confidence: 0.3 }] }]))
      .toEqual({ heard: 'Breger', options: ['Breger'] });
    expect(findDoubt([{ transcript: 'Tell Breger hello', confidence: 0.5, segments: [{ segment: 'Breger', confidence: 0.7 }] }])).toBeNull();
  });

  it('uses the name of someone they know, or a spelling they gave, without asking', () => {
    const memory = memorySpellings();
    expect(settleDoubt({ heard: 'Ashlee', options: ['Ashlee', 'Ashley'] }, ['Ashley Breger'], memory)).toEqual({ use: 'Ashley' });
    memory.set('Tito', 'Tyto');
    expect(settleDoubt(DOUBT, [], memory)).toEqual({ use: 'Tyto' });
    expect(settleDoubt({ heard: 'Zed', options: ['Zed'] }, [], memory)).toEqual({ ask: { heard: 'Zed', options: ['Zed'] } });
  });
});

describe('spelling in a draft', () => {
  it('asks once, takes the letters, fixes the draft and remembers', async () => {
    const spellings = memorySpellings();
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant({ ...deps, spellings });
    const ask = await draftWith(a, 'I have been using Tito every morning', dictation());
    expect(ask.say).toBe('Before I read it back: Tito. Is that spelled T, I, T, O?');
    const fixed = await a.handle('T Y T O');
    expect(fixed.say).toMatch(/^Got it, Tyto\. To Sarah Jones\. Subject: Hello\. I have been using Tyto every morning/);
    expect(spellings.get('tito')).toBe('Tyto');
    expect(a.hints()).toContain('Tyto');
  });

  it('never asks twice about a name already spelled', async () => {
    const spellings = memorySpellings({ tito: 'Tyto' });
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant({ ...deps, spellings });
    const turn = await draftWith(a, 'I have been using Tito every morning', dictation());
    expect(turn.say).toMatch(/^To Sarah Jones\. .*I have been using Tyto every morning/);
  });

  it('"yes" keeps the name and reads it back', async () => {
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant(deps);
    await draftWith(a, 'Lunch with Tito today', dictation());
    expect((await a.handle('yes')).say).toMatch(/^Good\. To Sarah Jones\. .*Lunch with Tito today/);
  });

  it('a plain "no" asks for the letters', async () => {
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant(deps);
    await draftWith(a, 'Lunch with Tito today', dictation());
    expect((await a.handle('no')).say).toBe('How is it spelled? Letter by letter is fine.');
    expect((await a.handle('t y t o')).say).toMatch(/^Got it, Tyto\. .*Lunch with Tyto today/);
  });

  it('a "send" while asking reads the draft out and sends nothing', async () => {
    const { deps, mail } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant(deps);
    await draftWith(a, 'Lunch with Tito today', dictation());
    const turn = await a.handle('send');
    expect(mail.sent).toHaveLength(0);
    expect(turn.say).toMatch(/Lunch with Tito today/);
  });

  it('they can spell any word in the draft at review', async () => {
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant(deps);
    (await draftWith(a, 'Say hello to Ashlee for me')).onSpoken?.('done');
    expect((await a.handle('how do you spell ashlee')).say).toBe("Ashlee: A, S, H, L, E, E. If that's wrong, spell it for me.");
    const fixed = await a.handle("it's spelled A S H L E Y");
    expect(fixed.say).toMatch(/^Changed Ashlee to Ashley, A, S, H, L, E, Y\. .*Say hello to Ashley for me/);
  });

  it('does not ask without a doubt from the recognizer', async () => {
    const { deps } = makeDeps({ people: { sarah: [SARAH] }, ai });
    const a = new Assistant(deps);
    expect((await draftWith(a, 'Lunch with Tito today')).say).toMatch(/^To Sarah Jones\./);
  });
});

describe('the ways people really spell', () => {
  it.each([
    ['t for tommy o m', 'tom'],
    ['b as in bravo, o, b', 'bob'],
    ['m a treble l', 'malll'],
    ['haitch a l', 'hal'],
  ])('%s → %s', (said, word) => expect(lettersFrom(said)).toBe(word));

  it('does not read a sentence as letters', () => expect(lettersFrom('a for effort')).toBeNull());

  it.each([
    ["it's spelled T O M, not D O N", { word: 'tom', target: 'don' }],
    ["it's spelled T O M not Don", { word: 'tom', target: 'Don' }],
    ['no no its spelled T O M', { word: 'tom' }],
  ])('%s', (said, out) => expect(spelledCorrection(said)).toEqual(out));

  it('fixes a possessive and leaves "don\'t"', () => expect(replaceWord("Don's car. Don't ask Don.", 'Don', 'tom')).toBe("Tom's car. Don't ask Tom."));
});
