import type { TextStyle } from 'react-native';

// White paper and graphite. State is carried by words and by how the dust
// moves, never by hue. Every colour that carries words is at least 7:1
// against the surface it actually sits on (see theme.test.ts).
export const colors = {
  paper: '#FFFFFF',
  ink: '#111113',        // text on paper, and the receipt field (18.9:1)
  inkSoft: '#3D3D42',    // secondary text on paper (10.8:1)
  paperSoft: '#D9D9DE',  // secondary text on ink (13.4:1)
  rule: '#111113',       // edges that separate two controls
  // Older names, kept for screens outside this pass.
  background: '#FFFFFF',
  text: '#111113',
  dim: '#3D3D42',
  faint: '#8A8A90',      // non-text only (borders), 3.4:1
};

// System font, scaled by Dynamic Type (React Native applies the user's text
// size to fontSize and lineHeight). Never capped, never shrunk to fit.
export const type: Record<'title' | 'caption' | 'action' | 'state' | 'button', TextStyle> = {
  title: { fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: 0.37 },
  caption: { fontSize: 22, lineHeight: 28, fontWeight: '400', letterSpacing: -0.26 },
  action: { fontSize: 20, lineHeight: 25, fontWeight: '600', letterSpacing: -0.45 },
  state: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.41 },
  button: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: 0.36 },
};

export const space = {
  edge: 24,       // from the sides, and below the safe area
  textGap: 8,
  horizonGap: 20, // clear paper between the last line and the dust
};

// WCAG relative-luminance contrast between two #RRGGBB colours.
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
