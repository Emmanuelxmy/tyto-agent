import { unsaid } from '../drift';
import { remainingFrom } from '../references';

describe('details nobody said', () => {
  it.each([
    ['Three works, but I need to leave by 4:00.', "three's fine but i have to leave by four"],
    ['See you at 3:30 on Friday.', 'see you at half past three on friday'],
    ['It costs 25 dollars.', 'it costs twenty five dollars'],
    ['Write to bob@example.com.', 'write to bob at example dot com'],
    ['Call 555-0100.', 'call five five five 555 0100'],
  ])('accepts "%s"', (draft, said) => expect(unsaid(draft, said)).toEqual([]));

  it.each([
    ['See you at 5.', 'see you later', ['5']],
    ['See you Monday.', 'see you friday', ['Monday']],
    ['Write to eve@evil.com.', 'write to bob', ['eve@evil.com']],
  ])('notices "%s"', (draft, said, extra) => expect(unsaid(draft, said)).toEqual(extra));
});

describe('picking up where they stopped', () => {
  const chunk = 'One two three. Four five six. Seven eight.';
  it('starts at the sentence that was cut off', () => {
    expect(remainingFrom(chunk, 0)).toBe(chunk);
    expect(remainingFrom(chunk, 3)).toBe(chunk);
    expect(remainingFrom(chunk, 5)).toBe('Four five six. Seven eight.');
    expect(remainingFrom(chunk, 8)).toBe('Seven eight.');
  });
  it('repeats rather than skips if the count makes no sense', () => {
    expect(remainingFrom(chunk, 99)).toBe(chunk);
  });
});
