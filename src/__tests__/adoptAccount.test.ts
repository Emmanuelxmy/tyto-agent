// Signing in again: the same person keeps their work, anyone else starts clean.
let mockId: string | null = 'one';
const mockDeleted: string[] = [];
jest.mock('../auth/google', () => ({
  authStore: { get: () => ({ status: 'signed_in' }), set() {}, subscribe: () => () => {} },
  getAccountId: async () => { await null; return mockId; }, signOut: async () => {},
}));
jest.mock('../lib/secure', () => ({ ...jest.requireActual('../lib/secure'), deleteKey: async (k: string) => { mockDeleted.push(k); } }));
jest.mock('../brain/assistant', () => ({
  made: { n: 0 },
  Assistant: class { constructor() { jest.requireMock('../brain/assistant').made.n += 1; } async loadPendingSend() {} onSessionEnd() {} view() { return { kind: 'none', unresolvedSend: false }; } },
}));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
jest.mock('expo-audio', () => ({ createAudioPlayer: () => ({}), setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-speech', () => ({ stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
jest.mock('expo-iap', () => ({}));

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
  expect(mockDeleted).toEqual([KEYS.contacts]);
});
