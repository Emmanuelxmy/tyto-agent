// ─── AppState ─────────────────────────────────────────────────────────────────
export type AppState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'settings'
  | 'error'
  | 'onboarding'
  | 'auth';

// ─── Colors ───────────────────────────────────────────────────────────────────
export const COLORS = {
  canvas:     '#0A0A0F',
  canvasMid:  '#12121A',
  canvasHigh: '#1C1C28',

  cyan:       '#00F5FF',
  cyanDim:    '#00C8D4',
  amber:      '#FFB340',   // processing / AI — design system
  amberDim:   '#CC8E30',
  emerald:    '#00FF88',
  emeraldDim: '#00CC6A',
  violet:     '#7B2FFF',   // settings rings / accent
  violetDim:  '#5A1FCC',
  error:      '#FF3B6B',

  textPrimary:   '#F0F0FF',
  textSecondary: '#6B6B8A',
  textDim:       '#3A3A52',
} as const;

// Per-state accent — drives orb glow, status label color
export const STATE_COLORS: Record<AppState, string> = {
  idle:       COLORS.textDim,       // silent / dim per design system
  listening:  COLORS.cyan,
  processing: COLORS.amber,
  speaking:   COLORS.emerald,
  settings:   COLORS.amber,
  error:      COLORS.error,
  onboarding: COLORS.cyan,
  auth:       '#5540CC',            // design system auth state
};

// Status label copy — idle is intentionally empty (silent per design system)
export const STATE_LABELS: Record<AppState, string> = {
  idle:       '',
  listening:  'listening…',
  processing: 'thinking…',
  speaking:   'iris',
  settings:   'settings',
  error:      "didn't catch that",
  onboarding: 'iris',
  auth:       'iris',
};

// ─── Typography ───────────────────────────────────────────────────────────────
export const TYPOGRAPHY = {
  regular:  'Outfit_400Regular',
  semibold: 'Outfit_600SemiBold',

  // Scale (px)
  xl:  34,
  lg:  22,
  md:  17,
  sm:  15,
  xs:  13,

  // Line heights
  displayLineHeight: 1.2,
  bodyLineHeight:    1.4,

  // Letter spacing (em — multiply by fontSize to get px value)
  trackingTight:  -0.01,
  trackingNormal:  0,
  trackingStatus:  0.07,
  trackingWide:    0.10,
} as const;

// Pre-built text style objects — spread into StyleSheet
export const TEXT_STYLES = {
  hero: {
    fontFamily:    'Outfit_600SemiBold',
    fontSize:      34,
    letterSpacing: 34 * -0.01,
    lineHeight:    34 * 1.2,
    color:         '#F0F0FF' as string,
  },
  spoken: {
    fontFamily:    'Outfit_600SemiBold',
    fontSize:      22,
    letterSpacing: 22 * -0.01,
    lineHeight:    22 * 1.4,
    color:         '#F0F0FF' as string,
  },
  status: {
    fontFamily:    'Outfit_400Regular',
    fontSize:      17,
    letterSpacing: 17 * 0.07,
    color:         '#6B6B8A' as string,
  },
  meta: {
    fontFamily:    'Outfit_400Regular',
    fontSize:      15,
    letterSpacing: 0,
    color:         '#6B6B8A' as string,
  },
  caption: {
    fontFamily:    'Outfit_400Regular',
    fontSize:      13,
    letterSpacing: 13 * 0.10,
    color:         '#3A3A52' as string,
  },
} as const;

// ─── Spacing ──────────────────────────────────────────────────────────────────
export const SPACING = {
  xs:   8,
  sm:  16,
  md:  24,
  lg:  40,
  xl:  64,
  xxl: 96,
} as const;

// ─── Motion ───────────────────────────────────────────────────────────────────
export const MOTION = {
  fast:   200,
  normal: 600,
  slow:  1200,
  drift: 3000,
} as const;

// ─── Glow (React Native shadow props) ─────────────────────────────────────────
export const GLOWS = {
  cyan: {
    shadowColor:   '#00F5FF',
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius:  12,
    elevation: 8,
  },
  amber: {
    shadowColor:   '#FFB340',
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius:  12,
    elevation: 8,
  },
  emerald: {
    shadowColor:   '#00FF88',
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius:  12,
    elevation: 8,
  },
} as const;
