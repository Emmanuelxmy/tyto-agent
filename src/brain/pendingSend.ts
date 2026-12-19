import { KEYS, deleteKey, readKey, writeKey } from '../lib/secure';

// Minimal local record of an in-flight or uncertain send across app restarts.
// Scoped to the signed-in account and intentionally free of message content
// (no recipient, subject, or body). Carries only opaque correlation IDs so
// Sent-folder checks can verify the exact outgoing message. Cleared only on
// genuine resolution, explicit user dismissal, or account removal.
export interface PendingSendRecord {
  accountId: string;
  startedAt: number;
  state: 'in_flight' | 'uncertain';
  isReply: boolean;
  clientMessageId?: string;
  sendAttemptId?: string;
}

export interface PendingSendStore {
  get(accountId: string): Promise<PendingSendRecord | null>;
  set(record: PendingSendRecord): Promise<void>;
  clear(accountId?: string): Promise<void>;
}

function parse(raw: string | null): PendingSendRecord | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (
      data &&
      typeof data.accountId === 'string' &&
      data.accountId.length > 0 &&
      typeof data.startedAt === 'number' &&
      (data.state === 'in_flight' || data.state === 'uncertain') &&
      typeof data.isReply === 'boolean'
    ) {
      return {
        accountId: data.accountId,
        startedAt: data.startedAt,
        state: data.state,
        isReply: data.isReply,
        ...(typeof data.clientMessageId === 'string' && data.clientMessageId.trim()
          ? { clientMessageId: data.clientMessageId.trim() }
          : {}),
        ...(typeof data.sendAttemptId === 'string' && data.sendAttemptId.trim()
          ? { sendAttemptId: data.sendAttemptId.trim() }
          : {}),
      };
    }
  } catch {}
  return null;
}

export const securePendingSendStore: PendingSendStore = {
  async get(accountId: string): Promise<PendingSendRecord | null> {
    if (!accountId) return null;
    const record = parse(await readKey(KEYS.pendingSend));
    return record && record.accountId === accountId ? record : null;
  },

  async set(record: PendingSendRecord): Promise<void> {
    if (!record.accountId) return;
    // Persist strictly the minimal non-content fields.
    const minimal: PendingSendRecord = {
      accountId: record.accountId,
      startedAt: record.startedAt,
      state: record.state,
      isReply: record.isReply,
      ...(record.clientMessageId ? { clientMessageId: record.clientMessageId } : {}),
      ...(record.sendAttemptId ? { sendAttemptId: record.sendAttemptId } : {}),
    };
    await writeKey(KEYS.pendingSend, JSON.stringify(minimal));
  },

  async clear(accountId?: string): Promise<void> {
    if (accountId) {
      const existing = parse(await readKey(KEYS.pendingSend));
      if (existing && existing.accountId !== accountId) return;
    }
    await deleteKey(KEYS.pendingSend);
  },
};
