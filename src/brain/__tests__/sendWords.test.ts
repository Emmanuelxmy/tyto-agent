import { isExplicitSend, isLooseSend, sendsTo } from '../sendWords';

describe('a whole "send" with approval or courtesy round it', () => {
  it.each(['send', 'beauty send it', 'yes you can send', 'yes good send', 'si send', 'it is fine send it', "that's all good send it", 'send it mate', 'ok send that message', 'go ahead and send it please', 'send the damn thing'])(
    '"%s" is one', (said) => expect(isExplicitSend(said)).toBe(true));

  it.each([
    'yes', 'yeah go', 'go ahead', 'fire it off', 'send love', 'send cheers', 'send my love', 'ok send love', 'send it tomorrow', 'send it later', 'send it to alex instead', "don't send it",
    'do not send it', 'no send it', 'wait send it', 'actually send it', 'send it if it is fine', 'not good send it', "it's not fine send it", 'never send it', 'send her', 'send it again',
    'should i send it', 'can you send it', 'would you send it', 'i would send it', 'i will send it', "i'll send it", 'did you send it', 'when i send it', 'tell him to send it', 'send it when i say', 'send the photos', 'before you send it',
  ])('"%s" is not', (said) => {
    expect(isExplicitSend(said)).toBe(false);
    expect(isLooseSend(said)).toBe(false);
  });
});

it.each(["no that's fine send it", 'no changes send it', 'nothing to change send it', "don't change it send it"])('"%s" counts only as a looser send', (said) => {
  expect(isExplicitSend(said)).toBe(false);
  expect(isLooseSend(said)).toBe(true);
});

it('names the very person it goes to, or it is not a send', () => {
  expect(sendsTo('right send the yvonne one', 'Yvonne Baptiste')).toBe(true);
  expect(sendsTo('send the marcus one', 'Yvonne Baptiste')).toBe(false);
  expect(sendsTo("don't send the yvonne one", 'Yvonne Baptiste')).toBe(false);
  expect(sendsTo('send the yvonne one tomorrow', 'Yvonne Baptiste')).toBe(false);
});

// One word that changes the meaning, put anywhere in any way of saying it.
describe('nothing that changes the meaning gets through', () => {
  const WAYS = ['send', 'send it', 'yes send it', 'beauty send it', "that's all good send it", 'yes you can send', 'ok send that message', "no that's fine send it", 'no changes send it', 'go ahead and send it please', 'send it to her', 'get it sent', 'send it off now'];
  const CHANGES = ['not', "don't", 'never', 'tomorrow', 'later', 'tonight', 'monday', 'if', 'unless', 'until', 'before', 'after', 'maybe', 'instead', 'should', 'might', 'would', 'did', "haven't", 'wait', 'almost', 'nearly', 'copy', 'alex', 'everyone', 'again', 'first', 'without', 'draft', 'why', 'who'];
  it('is read again, never sent', () => {
    const through: string[] = [];
    for (const way of WAYS) {
      const words = way.split(' ');
      for (const change of CHANGES) for (let i = 0; i <= words.length; i += 1) {
        const said = [...words.slice(0, i), change, ...words.slice(i)].join(' ');
        if (isExplicitSend(said) || isLooseSend(said) || sendsTo(said, 'Sam Ortiz')) through.push(said);
      }
    }
    expect(through).toEqual([]);
  });
});
