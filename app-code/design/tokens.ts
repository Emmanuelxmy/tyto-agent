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
// Warm earth-tone palette — matte, not neon.
export const COLORS = {
  canvas:     '#14110C',   // warm near-black (brown undertone)
  canvasMid:  '#1A1612',   // surface
  canvasHigh: '#2A231C',   // raised

  // Earth tones — warm analogue of the original neon set
  listening:    '#E8AF73',   // saturated terracotta-tan
  listeningDim: '#B88A55',
  processing:   '#6E9BD2',   // dusty cornflower (matte blue)
  processingDim:'#5580B0',
  speaking:     '#E18264',   // saturated rust
  speakingDim:  '#C06A50',
  idle:         '#D4A574',   // warm honey-tan
  idleDim:      '#8B7650',
  settings:     '#D4A574',   // same warm honey
  error:        '#C46050',   // muted brick red

  textPrimary:   '#E8DCC7',  // warm off-white (parchment)
  textSecondary: '#6B5D44',  // warm muted
  textDim:       '#4A3F2F',  // barely-there warm

  // Primary accent (used for buttons, links, auth screen accents)
  accent:      '#D4A574',   // warm honey — primary brand accent
  accentDim:   '#8B7650',
} as const;

// Per-state accent — drives orb glow, status label color
export const STATE_COLORS: Record<AppState, string> = {
  idle:       COLORS.textDim,
  listening:  COLORS.listening,
  processing: COLORS.processing,
  speaking:   COLORS.speaking,
  settings:   COLORS.settings,
  error:      COLORS.error,
  onboarding: COLORS.listening,
  auth:       '#5540CC',
};

// Status label copy — idle is intentionally empty (silent per design system)
export const STATE_LABELS: Record<AppState, string> = {
  idle:       '',
  listening:  'listening…',
  processing: 'thinking…',
  speaking:   'tyto',
  settings:   'settings',
  error:      "didn't catch that",
  onboarding: 'tyto',
  auth:       'tyto',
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
  listening: {
    shadowColor:   COLORS.listening,
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius:  12,
    elevation: 8,
  },
  processing: {
    shadowColor:   COLORS.processing,
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius:  12,
    elevation: 8,
  },
  speaking: {
    shadowColor:   COLORS.speaking,
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius:  12,
    elevation: 8,
  },
} as const;
