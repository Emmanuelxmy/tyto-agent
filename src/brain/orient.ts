import type { Moment, OrientAsk, OrientKind } from './moment';

// Which orientation question this is, if it is one and nothing else is.
export function orientAsked(_said: string, _doing: Moment['doing']): OrientAsk | null {
  return null;
}

// The answer: what is true, then at most the one word that moves them on.
export function orient(_kind: OrientKind, _m: Moment): string {
  return '';
}
