import type { Remark, Temper } from './moment';

export function temperOf(_recent: Remark[], _now: number): Temper {
  return { mood: 'calm', owed: false };
}
