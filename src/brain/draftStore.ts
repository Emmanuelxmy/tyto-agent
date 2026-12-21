import { KEYS, deleteKey, readKey, writeKey } from '../lib/secure';
import type { SavedDraft } from './compose';

// The unfinished email, kept in the phone's keychain so iOS closing Tyto in the
// background doesn't lose what someone dictated. One draft, tied to the account
// it was written in, removed once it is sent, cancelled, signed out or erased.
// A restored draft always has to be read back again before it can be sent.
export interface DraftStore {
  get(accountId: string): Promise<SavedDraft | null>;
  // Rejects if it could not be stored, so nobody is told it was.
  set(accountId: string, draft: SavedDraft): Promise<void>;
  clear(): Promise<void>;
}

const isStr = (v: unknown): v is string => typeof v === 'string';

export function parseSavedDraft(raw: string | null, accountId: string): SavedDraft | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    const d = data?.saved?.draft;
    if (data?.accountId !== accountId || !d) return null;
    if (![d.to, d.toName, d.subject, d.body].every(isStr) || !d.to) return null;
    const r = d.reply;
    if (r && ![r.threadId, r.messageId, r.references, r.originalSubject].every(isStr)) return null;
    const { step, original, held, duplicateRisk, replyNote, attempt } = data.saved;
    return {
      step: step === 'message' || step === 'body' ? step : 'confirm',
      draft: { to: d.to, toName: d.toName, subject: d.subject, body: d.body, reply: r ? { ...r } : null },
      original: isStr(original) ? original : '',
      held: isStr(held) ? held : '',
      replyNote: isStr(replyNote) ? replyNote : '',
      duplicateRisk: !!duplicateRisk,
      attempt: isStr(attempt?.clientMessageId) && isStr(attempt?.sendAttemptId)
        ? { clientMessageId: attempt.clientMessageId, sendAttemptId: attempt.sendAttemptId }
        : null,
    };
  } catch {
    return null;
  }
}

export const secureDraftStore: DraftStore = {
  get: async (accountId) => parseSavedDraft(await readKey(KEYS.draft), accountId),
  set: async (accountId, saved) => {
    if (!(await writeKey(KEYS.draft, JSON.stringify({ accountId, saved })))) throw new Error('draft not stored');
  },
  clear: () => deleteKey(KEYS.draft),
};
