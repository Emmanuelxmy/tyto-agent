import type { DustPhase } from './renderer';

// Drawing costs battery, so only draw as often as the eye can tell.
const LEFT_ALONE_S = 30;

export function framesPerSecond(s: { phase: DustPhase; moving: boolean; calm: boolean; idleFor: number; struggling?: boolean }): number {
  const idle = s.phase === 'idle';
  if (idle && !s.moving && s.idleFor > LEFT_ALONE_S) return 0;
  if (s.calm) return 10;
  if (idle && !s.moving) return 20;
  return s.struggling ? 30 : 60;
}

const BUDGET_MS = 10; // of the 16.7 each frame has at 60 a second
const FEWEST_GRAINS = 12000;

// Watches how long drawing really takes. A phone that can't keep up gets
// thinner dust, then fewer frames, so the voice never has to wait for it.
export class Load {
  struggling = false;
  private late = 0;

  constructor(public grains: number) {}

  drew(ms: number) {
    this.late = ms > BUDGET_MS ? this.late + 1 : Math.max(0, this.late - 1);
    if (this.late < 8) return;
    this.late = 0;
    if (this.grains * 0.7 >= FEWEST_GRAINS) this.grains = Math.round(this.grains * 0.7);
    else this.struggling = true;
  }
}
