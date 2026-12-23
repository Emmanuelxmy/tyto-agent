import { cleanBody } from '../text';

describe('answers written among quoted lines are heard', () => {
  it('inline', () => {
    const said = cleanBody('Answers below.\n\n> Can you do Monday?\n> Or Tuesday?\n\nMonday works.\n\n> Budget fine?\n> The new one?\n\nNo, too high.');
    expect(said).toContain('Monday works.');
    expect(said).toContain('No, too high.');
    expect(said).not.toContain('Budget fine');
  });
  it('underneath the quote', () => {
    const said = cleanBody('Hi,\n\nOn Mon, 12 Oct 2026 Me wrote:\n> Are you coming?\n> Let me know.\n\nYes, at six.');
    expect(said).toContain('Yes, at six.');
    expect(said).not.toMatch(/wrote|Are you coming/);
  });
  it('a signature or list footer under the quote is not an answer', () => {
    expect(cleanBody('Fine.\n\nOn Mon Me wrote:\n> a\n> b\n\n-- \nBob Smith')).toBe('Fine.');
    expect(cleanBody('Fine.\n\nOn Mon Me wrote:\n> a\n> b\n\n_______________________________________________\nList footer')).toBe('Fine.');
  });
  it('a long quoted line wrapped without its mark is not an answer', () => {
    expect(cleanBody('Fine.\n\nOn Mon Me wrote:\n> a very long line that\nwrapped\n> b')).toBe('Fine.');
  });
});
