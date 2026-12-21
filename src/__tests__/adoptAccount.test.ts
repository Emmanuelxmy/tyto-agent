// Signing in again: the same person keeps their work, anyone else starts clean.
let mockId: string | null = 'one';
const mockDeleted: string[] = [];
jest.mock('../auth/google', () => ({
  authStore: { get: () => ({ status: 'signed_in' }), set() {}, subscribe: () => () => {} },
  getAccountId: async () => { await null; return mockId; }, signOut: async () => {},
}));
jest.mock('../lib/secure', () => ({ ...jest.requireActual('../lib/secure'), deleteKey: async (k: string) => { mockDeleted.push(k); } }));
jest.mock('../brain/assistant', () => ({
  made: { n: 0, deps: [] as any[] },
  Assistant: class { constructor(deps: unknown) { jest.requireMock('../brain/assistant').made.deps.push(deps); jest.requireMock('../brain/assistant').made.n += 1; } async loadPendingSend() {} onSessionEnd() {} view() { return { kind: 'none', unresolvedSend: false }; } },
}));
const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockKeychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeychain.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
jest.mock('expo-audio', () => ({ createAudioPlayer: () => ({}), setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-speech', () => ({ stop: async () => {}, getAvailableVoicesAsync: async () => [] }));

import { KEYS } from '../lib/secure';
import { adoptAccount } from '../session';

it('keeps an open draft for the same person, and nothing at all for another', async () => {
  const { made } = jest.requireMock('../brain/assistant');
  const start = made.n;
  await adoptAccount();
  expect(made.n).toBe(start);
  expect(mockDeleted).toEqual([]);
  mockId = 'two';
  await adoptAccount();
  expect(made.n).toBe(start + 1);
  expect(mockDeleted.sort()).toEqual([KEYS.contacts, KEYS.spellings, KEYS.writingStyle].sort());
});

it('a late write from the last account cannot reach the next one', async () => {
  const { made } = jest.requireMock('../brain/assistant');
  mockId = 'three';
  await adoptAccount();
  const old = made.deps[made.deps.length - 1];
  const draft = { step: 'confirm', draft: { to: 'a@example.com', toName: 'A', subject: 's', body: 'private', reply: null }, original: '', held: '', replyNote: '', duplicateRisk: false, attempt: null };
  await old.drafts.set('three', draft);
  mockId = 'four';
  await adoptAccount();
  const now = made.deps[made.deps.length - 1];
  await expect(old.drafts.set('four', draft)).rejects.toThrow();
  expect(await now.drafts.get('four')).toBeNull();
  const record = { accountId: 'four', startedAt: 1, state: 'in_flight', isReply: false };
  await now.pendingSend.set(record);
  await old.pendingSend.clear('four');
  expect(await now.pendingSend.get('four')).toEqual(record);
});
