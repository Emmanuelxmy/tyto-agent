// The haptics choice: kept between launches, never guessed from a keychain that
// wouldn't answer, and erased with everything else.
jest.mock('../auth/google', () => ({
  authStore: { get: () => ({ status: 'signed_in' }), set() {}, subscribe: () => () => {} },
  getAccountId: async () => 'one', signOut: async () => {},
}));
jest.mock('../brain/assistant', () => ({
  made: { deps: [] as any[] },
  Assistant: class {
    constructor(deps: unknown) { jest.requireMock('../brain/assistant').made.deps.push(deps); }
    async loadPendingSend() {} onSessionEnd() {} view() { return { kind: 'none', unresolvedSend: false }; }
  },
}));
const mockKeychain = new Map<string, string>();
const mockLocked = { read: false, write: false };
let mockHold: Promise<void> | null = null;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => {
    if (mockLocked.read) throw new Error('locked');
    const value = mockKeychain.get(k) ?? null;
    if (mockHold) await mockHold;
    return value;
  },
  setItemAsync: async (k: string, v: string) => {
    if (mockLocked.write) throw new Error('locked');
    mockKeychain.set(k, v);
  },
  deleteItemAsync: async (k: string) => { mockKeychain.delete(k); },
}));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
jest.mock('expo-audio', () => ({ createAudioPlayer: () => ({}), setAudioModeAsync: async () => {} }));
jest.mock('expo-haptics', () => ({ ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-speech', () => ({ stop: async () => {}, getAvailableVoicesAsync: async () => [] }));

import { AppState } from 'react-native';
import { KEYS } from '../lib/secure';
import { deleteMyData, hapticsStore, loadHaptics, setHaptics } from '../session';
import { cueSettingsStore } from '../voice/cues';

const listeners = new Set<(s: string) => void>();
jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, f: any) => {
  listeners.add(f);
  return { remove: () => { listeners.delete(f); } };
}) as any);
const comeBack = async () => {
  [...listeners].forEach((f) => f('active'));
  await new Promise((r) => setTimeout(r, 0));
};
const felt = () => [hapticsStore.get(), cueSettingsStore.get().haptics];

beforeEach(async () => {
  mockLocked.read = false;
  mockLocked.write = false;
  mockHold = null;
  await setHaptics(true);
  mockKeychain.clear();
});

it('is on until they say otherwise', async () => {
  await loadHaptics();
  expect(felt()).toEqual([true, true]);
});

it('off is saved, and is still off at the next launch', async () => {
  await setHaptics(false);
  expect(mockKeychain.get(KEYS.haptics)).toBe('no');
  expect(felt()).toEqual([false, false]);
  let next: any;
  let cues: any;
  jest.isolateModules(() => {
    next = require('../session');
    cues = require('../voice/cues');
  });
  await next.loadHaptics();
  expect(next.hapticsStore.get()).toBe(false);
  expect(cues.cueSettingsStore.get().haptics).toBe(false);
});

it('a locked keychain is not a choice: off is picked up once it can be read', async () => {
  mockKeychain.set(KEYS.haptics, 'no');
  mockLocked.read = true;
  await loadHaptics();
  expect(mockKeychain.get(KEYS.haptics)).toBe('no');
  await comeBack();
  mockLocked.read = false;
  await comeBack();
  expect(felt()).toEqual([false, false]);
  expect(listeners.size).toBe(0);
});

it('a slow read never overwrites a choice just made', async () => {
  mockKeychain.set(KEYS.haptics, 'no');
  let release!: () => void;
  mockHold = new Promise<void>((r) => { release = r; });
  const loading = loadHaptics();
  await setHaptics(true);
  release();
  await loading;
  expect(felt()).toEqual([true, true]);
});

it('a retry after a locked keychain does not undo a choice made meanwhile', async () => {
  mockKeychain.set(KEYS.haptics, 'no');
  mockLocked.read = true;
  await loadHaptics();
  mockLocked.read = false;
  await setHaptics(true);
  mockKeychain.set(KEYS.haptics, 'no');
  await comeBack();
  expect(felt()).toEqual([true, true]);
});

it('a save that fails still holds for now', async () => {
  mockLocked.write = true;
  await setHaptics(false);
  expect(felt()).toEqual([false, false]);
});

it('delete my data erases the choice and turns haptics back on', async () => {
  await setHaptics(false);
  await deleteMyData();
  expect(mockKeychain.has(KEYS.haptics)).toBe(false);
  expect(felt()).toEqual([true, true]);
});

it('voice sees and changes the same choice as the screen', async () => {
  const { made } = jest.requireMock('../brain/assistant');
  const deps = made.deps[made.deps.length - 1];
  await deps.haptics.setEnabled(false);
  expect(felt()).toEqual([false, false]);
  expect(deps.haptics.enabled()).toBe(false);
});
