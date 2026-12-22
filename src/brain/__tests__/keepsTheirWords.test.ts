import { Assistant } from '../assistant';
import { makeDeps } from './fakes';

// Courtesy at the end of a command is only that. At the end of a message it's
// part of what they want to say.
describe('the end of a message is never tidied away', () => {
  it.each([
    ['oh yes tell her six is fine and thank you', 'six is fine and thank you'],
    ['yeah tell her to call me now', 'to call me now'],
    ['please tell her i am leaving now', 'i am leaving now'],
    ['tell her six is fine thanks', 'six is fine thanks'],
    ["okay reply saying i'll see you then", "i'll see you then"],
    ['right answer winnie tell her bring it round then please', 'bring it round then please'],
  ])('"%s"', async (said, words) => {
    const d = makeDeps({ emails: [{ id: 'w', from: 'Winnie Marsh <winnie@example.com>', subject: 'Parcel', body: 'Shall I bring it round at six?', minutesAgo: 15 }] });
    const draftEmail = jest.fn(async (o: { dictation: string }) => ({ subject: 'x', body: o.dictation }));
    d.deps.ai = { ...d.deps.ai, draftEmail } as never;
    const a = new Assistant(d.deps);
    (await a.handle('anything from winnie')).onSpoken?.('done');
    await a.handle(said);
    expect(draftEmail.mock.calls[0]?.[0].dictation.toLowerCase()).toBe(words);
  });

  it.each(["oh what's new please", 'yeah read it now', 'okay archive that thanks'])('courtesy round a command still goes: "%s"', async (said) => {
    const interpret = jest.fn(async () => null);
    const d = makeDeps({ emails: [{ id: 'w', from: 'Winnie Marsh <winnie@example.com>', subject: 'Parcel', body: 'Shall I bring it round at six?', minutesAgo: 15 }] });
    d.deps.ai = { ...d.deps.ai, interpret } as never;
    const a = new Assistant(d.deps);
    await a.handle('anything from winnie');
    await a.handle(said);
    expect(interpret).not.toHaveBeenCalled();
  });
});
