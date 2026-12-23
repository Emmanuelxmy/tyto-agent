// A second guess from the recognizer must never turn "don't" into "do".
import { selectBestHypothesis } from '../hypotheses';

const pick = (top: string, alt: string, context: 'review' | 'general' | 'reading' = 'reading') =>
  selectBestHypothesis([{ transcript: top, confidence: 0.55 }, { transcript: alt, confidence: 0.5 }], 'command', context).text;

it.each([
  ["don't archive it", 'archive it'],
  ["don't star it", 'star it'],
  ['do not mark it unread', 'mark it unread'],
  ["I won't reply", 'reply'],
  ['never archive that', 'archive that'],
  ['no archive', 'archive'],
])('keeps "%s" as heard rather than taking "%s"', (top, alt) => {
  expect(pick(top, alt)).toBe(top);
});

it("keeps \"don't start over\" while a draft is under review", () => {
  expect(pick("don't start over", 'start over', 'review')).toBe("don't start over");
});

it('still takes a second guess when nothing was negated', () => {
  expect(pick('our kive', 'archive')).toBe('archive');
});
