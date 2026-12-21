// Signing out or erasing from the screen must leave nothing for the next person.
jest.mock('../auth/google', () => ({
  authStore: { get: () => ({ status: 'signed_in' }), set() {}, subscribe: () => () => {} },
  getAccountId: async () => 'one', signOut: jest.fn(async () => {}),
}));
jest.mock('../brain/assistant', () => ({
  made: { deps: [] as any[], all: [] as any[] },
  Assistant: class {
    inFull: boolean | null = null;
    forgetReadingChoice() { this.inFull = null; }
    constructor(deps: unknown) { const m = jest.requireMock('../brain/assistant').made; m.deps.push(deps); m.all.push(this); }
    async loadPendingSend() {} onSessionEnd() {} view() { return { kind: 'none', unresolvedSend: false }; }
  },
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
import { onboardedStore } from '../lib/onboarding';
import { deleteMyData, readInFullStore, setReadInFull, signOutOfGmail } from '../session';

const made = () => jest.requireMock('../brain/assistant').made;
const latest = () => made().deps[made().deps.length - 1];
const draft = { step: 'confirm', draft: { to: 'a@example.com', toName: 'A', subject: 's', body: 'private', reply: null }, original: '', held: '', replyNote: '', duplicateRisk: false, attempt: null };

it.each([['sign out', signOutOfGmail], ['delete my data', deleteMyData]])('%s starts over, and the old assistant cannot write back', async (_name, leave) => {
  const old = latest();
  await leave();
  expect(jest.requireMock('../auth/google').signOut).toHaveBeenCalled();
  expect(latest()).not.toBe(old);
  await expect(old.drafts.set('one', draft)).rejects.toThrow();
});

it('delete my data starts setup over before signing out brings that screen up', async () => {
  onboardedStore.set(true);
  const erasing = deleteMyData();
  expect(onboardedStore.get()).toBe(false);
  await erasing;
});

it('delete my data erases the stored draft and settings, and routes to setup', async () => {
  mockKeychain.set(KEYS.draft, 'x');
  await setReadInFull(true);
  await deleteMyData();
  expect([...mockKeychain.keys()]).toEqual([]);
  expect(readInFullStore.get()).toBe(false);
  expect(onboardedStore.get()).toBe(false);
});

it('the choice on screen beats one said earlier, and voice sees it', async () => {
  const assistant = made().all[made().all.length - 1];
  assistant.inFull = false;
  await setReadInFull(true);
  expect(assistant.inFull).toBeNull();
  expect(latest().reading.inFull()).toBe(true);
  expect(mockKeychain.get(KEYS.readInFull)).toBe('yes');
});

it('the real assistant forgets a spoken choice when one is made on screen', async () => {
  const { Assistant } = jest.requireActual('../brain/assistant');
  const { makeDeps } = jest.requireActual('../brain/__tests__/fakes');
  const real = new Assistant(makeDeps().deps);
  await real.handle('always read them in full');
  expect(real.inFull).toBe(true);
  real.forgetReadingChoice();
  expect(real.inFull).toBeNull();
});
