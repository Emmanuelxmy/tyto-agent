import type { TaskView } from '../brain/view';
import { SCREEN } from '../voice/screenWords';

// What the Home button and the rotor action say. A draft is mentioned only
// when Home would really keep one.
export function homeWords(task: TaskView): { hint: string; action: string } {
  const draft = task.draft;
  const plain = { hint: SCREEN.homeHint.plain, action: SCREEN.homeLabel };
  if (!draft) return plain;
  if (draft.stage === 'sending') return { ...plain, hint: SCREEN.homeHint.sending };
  if (draft.keeps) return { hint: SCREEN.homeHint.draft, action: SCREEN.homeActionDraft };
  // Nothing to keep yet, but words still on their way in would be.
  if (draft.stage === 'dictating') return { ...plain, hint: SCREEN.homeHint.dictating };
  return plain;
}
