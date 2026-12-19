// What the send looks like right now. `id` changes with each attempt;
// `animate` is false when the result must appear still (Reduce Motion, a
// remount after the event already played).
export interface DustSend {
  id: number;
  status: 'pending' | 'accepted' | 'rejected' | 'unknown' | 'cleared';
  animate: boolean;
}

export type SendStep = 'begin' | 'accept' | 'fail' | 'clear' | 'reset' | null;

// Which single motion a change in the send earns. Pure, so it is tested.
export function sendStep(prev: DustSend | null, next: DustSend | null, still: boolean): SendStep {
  if (!next || still) return prev ? 'reset' : null;
  const same = prev?.id === next.id;
  // The same moment re-rendered (even if it has since been marked as
  // played) is not a new motion.
  if (same && prev?.status === next.status) return null;
  if (!next.animate) return 'reset';
  switch (next.status) {
    case 'pending':
      return same && prev?.status === 'pending' ? null : 'begin';
    case 'accepted':
      // A fast answer can arrive before "pending" was ever drawn: release
      // from rest. `animate` is false for an event that already played.
      return same && prev?.status === 'accepted' ? null : 'accept';
    case 'rejected':
    case 'unknown':
      return same && prev?.status === 'pending' ? 'fail' : null;
    case 'cleared':
      return same && prev?.status === 'accepted' ? 'clear' : null;
  }
}

