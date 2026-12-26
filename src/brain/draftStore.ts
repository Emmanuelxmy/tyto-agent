import { KEYS, deleteKey, readKey, writeKey } from '../lib/secure';
import type { SavedDraft } from './compose';

// The unfinished email, kept in the phone's keychain so iOS closing Tyto in the
// background doesn't lose what someone dictated. Tied to the account it was
// written in, removed once sent, cancelled, signed out or erased.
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
    if (data?.accountId !== accountId) return null;
    const main = parseOne(data.saved);
    const others = Array.isArray(data.saved?.others) ? data.saved.others.flatMap((o: unknown) => parseOne(o) ?? []) : [];
    return main && { ...main, ...(others.length ? { others } : {}) };
  } catch {
    return null;
  }
}

function parseOne(saved: any): SavedDraft | null {
  try {
    const d = saved?.draft;
    if (!d) return null;
    if (![d.to, d.toName, d.subject, d.body].every(isStr)) return null;
    const waiting = isStr(saved.waiting) ? saved.waiting : '';
    if (!d.to && !(saved.step === 'to' && (waiting || d.body))) return null;
    const r = d.reply;
    if (r && ![r.threadId, r.messageId, r.references, r.originalSubject].every(isStr)) return null;
    const { step, original, held, duplicateRisk, replyNote, attempt } = saved;
    const cc = Array.isArray(d.cc) ? d.cc.filter((c: any) => isStr(c?.name) && isStr(c?.email) && c.email).map((c: any) => ({ name: c.name, email: c.email })) : [];
    const filled = Array.isArray(saved.filled) ? saved.filled.filter((f: any) => isStr(f?.blank) && isStr(f?.value) && f.value).map((f: any) => ({ blank: f.blank, value: f.value })) : [];
    return {
      step: !d.to ? 'to' : step === 'message' || step === 'body' ? step : 'confirm',
      draft: { to: d.to, toName: d.toName, subject: d.subject, body: d.body, reply: r ? { ...r } : null, ...(cc.length ? { cc } : {}) },
      original: isStr(original) ? original : '',
      held: isStr(held) ? held : '',
      replyNote: isStr(replyNote) ? replyNote : '',
      ...(waiting ? { waiting } : {}),
      duplicateRisk: !!duplicateRisk,
      attempt: isStr(attempt?.clientMessageId) && isStr(attempt?.sendAttemptId)
        ? { clientMessageId: attempt.clientMessageId, sendAttemptId: attempt.sendAttemptId }
        : null,
      ...(isStr(saved.attemptOf) ? { attemptOf: saved.attemptOf } : {}),
      ...(filled.length ? { filled } : {}),
      ...(isStr(saved.givenSubject) && saved.givenSubject ? { givenSubject: saved.givenSubject } : {}),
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
