import type { Happening, Moment } from './moment';

// This sitting's happenings. In memory only.
export class Memory {
  private all: Happening[] = [];
  note(_h: Happening): void {}
  get history(): Happening[] { return this.all; }
  get last(): Happening | null { return null; }
  get send(): Happening | null { return null; }
  forget(): void { this.all = []; }
}

// One short line for someone coming back after `awayMs`, or '' when silence is
// kinder. Says only what they could have lost: where they were, not what Tyto can do.
export function welcomeBack(_m: Moment, _awayMs: number): string {
  return '';
}
