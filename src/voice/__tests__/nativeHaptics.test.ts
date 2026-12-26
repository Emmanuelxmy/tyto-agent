// The Core Haptics module is optional: an older build simply doesn't have it.
let mockRequire: (name: string) => unknown = () => null;
jest.mock('expo', () => ({ requireOptionalNativeModule: (name: string) => mockRequire(name) }));

import { getNativeHaptics } from '../nativeHaptics';

it('is nothing when the build has no module, or asking for it fails', () => {
  mockRequire = () => null;
  expect(getNativeHaptics()).toBeNull();
  mockRequire = () => { throw new Error('no native runtime'); };
  expect(getNativeHaptics()).toBeNull();
});

it('is the TytoHaptics module when the build has it', () => {
  const mod = {};
  mockRequire = (name) => (name === 'TytoHaptics' ? mod : null);
  expect(getNativeHaptics()).toBe(mod);
});
