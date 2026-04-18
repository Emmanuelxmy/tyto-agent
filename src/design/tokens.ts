export const COLORS = {
  canvas: '#0A0A0F',
  canvasMid: '#12121A',
  canvasHigh: '#1C1C28',

  cyan: '#00F5FF',
  violet: '#7B2FFF',
  emerald: '#00FF88',
  amber: '#F59E0B',
  error: '#FF3B6B',

  cyanDim: '#00C8D4',
  violetDim: '#5A1FCC',
  emeraldDim: '#00CC6A',

  textPrimary: '#F0F0FF',
  textSecondary: '#6B6B8A',
  textDim: '#3A3A52',
} as const;

export const STATE_COLORS: Record<AppState, string> = {
  idle: '#6B6B8A',
  listening: '#00F5FF',
  processing: '#7B2FFF',
  speaking: '#00FF88',
  settings: '#F59E0B',
  error: '#FF3B6B',
};

export const STATE_LABELS: Record<AppState, string> = {
  idle: 'say something',
  listening: 'listening…',
  processing: 'thinking…',
  speaking: 'iris',
  settings: 'settings',
  error: "didn't catch that",
};

// Color group indices used in particle system
export const CG_CYAN = 0;
export const CG_VIOLET = 1;
export const CG_EMERALD = 2;
export const CG_AMBER = 3;
export const CG_ERROR = 4;

export const COLOR_MAP = [
  '#00F5FF', // 0 cyan
  '#7B2FFF', // 1 violet
  '#00FF88', // 2 emerald
  '#F59E0B', // 3 amber
  '#FF3B6B', // 4 error
] as const;

export const TYPOGRAPHY = {
  regular: 'Outfit_400Regular',
  semibold: 'Outfit_600SemiBold',
  xl: 34,
  lg: 22,
  md: 17,
  sm: 15,
  xs: 13,
} as const;

export const SPACING = {
  xs: 8,
  sm: 16,
  md: 24,
  lg: 40,
  xl: 64,
} as const;

export const MOTION = {
  fast: 200,
  normal: 600,
  slow: 1200,
} as const;

export type AppState = 'idle' | 'listening' | 'processing' | 'speaking' | 'settings' | 'error';
