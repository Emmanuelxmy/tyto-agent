import { colors, contrast, type } from '../theme';

// WCAG AAA for body text. Every pair of text and surface the screens use.
it.each([
  ['ink', 'paper'], ['inkSoft', 'paper'], ['paper', 'ink'], ['paperSoft', 'ink'],
  ['text', 'background'], ['dim', 'background'],
] as const)('%s on %s is at least 7:1', (text, surface) => {
  expect(contrast(colors[text], colors[surface])).toBeGreaterThanOrEqual(7);
});

it('keeps control edges visible and text large by default', () => {
  expect(contrast(colors.rule, colors.paper)).toBeGreaterThanOrEqual(3);
  expect(contrast(colors.faint, colors.paper)).toBeGreaterThanOrEqual(3);
  for (const t of Object.values(type)) expect(t.fontSize).toBeGreaterThanOrEqual(17);
});
