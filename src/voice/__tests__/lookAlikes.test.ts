// A second guess from the recognizer may fix a command word, never quietly
// change a number, day, or name.
import { selectBestHypothesis } from '../hypotheses';

const pick = (top: string, alt: string, context: 'review' | 'general' | 'reading' = 'review') =>
  selectBestHypothesis(
    [{ transcript: top, confidence: 0.55 }, { transcript: alt, confidence: 0.5 }],
    'command',
    context,
  ).text;

describe('look-alikes', () => {
  it.each([
    ['chew it to fifteen', 'change it to fifty'],
    ['chew it to 15', 'change it to 50'],
    ['chew it to Tuesday', 'change it to Thursday'],
    ['chew it to June', 'change it to July'],
    ['chew it to Sara', 'change it to Sarah'],
    ['chew the time', 'change it to five'],
  ])('leaves "%s" as heard rather than guessing "%s"', (top, alt) => {
    expect(pick(top, alt)).toBe(top);
  });

  it.each([
    ['chew that to Friday', 'change that to Friday'],
    ['chew it to 15', 'change it to fifteen'],
    ['chew it to Sarah', 'change it to Sarah'],
  ])('still fixes the command word in "%s"', (top, alt) => {
    expect(pick(top, alt)).toBe(alt);
  });

  it('still hears "number two" when the first guess is not a command', () => {
    expect(pick('numb her to', 'number two', 'general')).toBe('number two');
  });
});
