// What the screen is allowed to know. The brain fills these in from its own
// state; the UI never works them out by reading what Tyto said.

export type DraftStage =
  | 'recipient' // asking who it's for
  | 'dictating' // waiting for the message
  | 'review'     // draft exists, readback not yet completed
  | 'ready'      // readback finished: "send" would be accepted
  | 'sending';   // handed to Gmail

export interface DraftView {
  stage: DraftStage;
  toName: string;
  address: string;
  subject: string;
  body: string;
  isReply: boolean;
  // An earlier attempt may already have gone out.
  duplicateRisk: boolean;
  // Home would keep it: something is written, not only who it's for.
  keeps?: boolean;
}

export interface TaskView {
  kind: 'none' | 'message' | 'draft';
  // An open message (kind 'message').
  from?: string;
  subject?: string;
  draft?: DraftView;
  // A send with no confirmed result, from this session or an earlier one.
  unresolvedSend: boolean;
}

export const NO_TASK: TaskView = { kind: 'none', unresolvedSend: false };

export type SendStatus = 'pending' | 'accepted' | 'rejected' | 'unknown';

// One authoritative fact about one send attempt, raised by the assistant at
// the point it learns it. 'accepted' means Gmail took it, not that anyone
// received it.
export interface SendEvent {
  status: SendStatus;
  attempt: string;
  recipient: string;
  // After a failure: the draft is still there to review or change.
  draftKept: boolean;
}
