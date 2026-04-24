export const COLORS = {
  canvas: '#0A0A0F',
  canvasMid: '#12121A',
  canvasHigh: '#1C1C28',

  cyan: '#00F5FF',
  violet: '#7B2FFF',
  emerald: '#00FF88',
  amber: '#FFB340',
  error: '#FF3B6B',

  cyanDim: '#00C8D4',
  violetDim: '#5A1FCC',
  emeraldDim: '#00CC6A',
  amberDim: '#CC8E30',

  textPrimary: '#F0F0FF',
  textSecondary: '#6B6B8A',
  textDim: '#3A3A52',
} as const;

export const STATE_COLORS: Record<AppState, string> = {
  idle:       '#6B6B8A',
  listening:  '#00F5FF',
  processing: '#FFB340',
  speaking:   '#00FF88',
  settings:   '#FFB340',
  error:      '#FF3B6B',
};

export const STATE_LABELS: Record<AppState, string> = {
  idle:       'hold to speak',
  listening:  'listening…',
  processing: 'thinking…',
  speaking:   'iris',
  settings:   'settings',
  error:      "didn't catch that",
};

export const TYPOGRAPHY = {
  regular:  'Outfit_400Regular',
  semibold: 'Outfit_600SemiBold',
  xl:  34,
  lg:  22,
  md:  17,
  sm:  15,
  xs:  13,
} as const;

export const SPACING = {
  xs:  8,
  sm:  16,
  md:  24,
  lg:  40,
  xl:  64,
} as const;

export const MOTION = {
  fast:   200,
  normal: 600,
  slow:  1200,
} as const;

export type AppState = 'idle' | 'listening' | 'processing' | 'speaking' | 'settings' | 'error';
