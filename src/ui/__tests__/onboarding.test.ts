// First launch, sign-in trouble, and coming back after a call.
import React from 'react';
import TestRenderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';

const mockSaid: string[] = [];
const mockState = { mic: false, grant: true, signIn: 'ok' as string, reader: false };
jest.mock('../Dust', () => () => null);
jest.mock('../useAccessibility', () => ({ useScreenReader: () => mockState.reader }));
jest.mock('../../auth/google', () => ({ signIn: async () => mockState.signIn }));
jest.mock('../../lib/onboarding', () => ({ markOnboarded: async () => {} }));
jest.mock('../../voice/cues', () => ({ cues: { tap() {}, success() {} } }));
jest.mock('../../voice/listener', () => ({ listener: { hasPermission: async () => mockState.mic, requestPermission: async () => mockState.grant } }));
jest.mock('../../voice/speaker', () => ({ speaker: { speak: async (t: string) => { mockSaid.push(t); return 'stopped'; }, stop() {} } }));
jest.mock('../../voice/voiceover', () => ({ STARTS_AUDIO: 'button', focusForVoiceOver() {}, letVoiceOverFinish: async () => {} }));

import Onboarding from '../Onboarding';

let change: (s: string) => void = () => {};
const done = jest.fn();
let r: ReactTestRenderer;
const go = (s: string) => { (AppState as any).currentState = s; };
async function mount(reconnect = false) {
  await act(async () => { r = TestRenderer.create(React.createElement(Onboarding, { reconnect, onDone: done })); });
}
const tap = () => act(async () => { await r.root.findAll((n) => !!n.props.onPress)[0].props.onPress(); });
const words = () => r.root.findAll((n) => (n.type as any) === 'Text').map((n) => [].concat(n.props.children).join('')).join(' | ');

beforeEach(() => {
  mockSaid.length = 0; done.mockClear();
  Object.assign(mockState, { mic: false, grant: true, signIn: 'ok', reader: false });
  go('active');
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, f: any) => { change = f; return { remove() {} }; }) as any);
});
afterEach(() => { act(() => r.unmount()); jest.restoreAllMocks(); });

it('goes from welcome to ready, and teaches pausing', async () => {
  await mount(); await tap(); await tap(); await tap();
  expect(words()).toMatch(/You’re all set/);
  expect(mockSaid).toHaveLength(4);
  expect(mockSaid[3]).toMatch(/wait for you after each email.*press and hold/);
  await tap();
  expect(done).toHaveBeenCalledTimes(1);
});

it('teaches the VoiceOver gesture when VoiceOver is on', async () => {
  mockState.reader = true;
  await mount(); await tap(); await tap(); await tap();
  expect(mockSaid[3]).toMatch(/double-tap with two fingers/);
});

it('explains a refused microphone and moves on by itself once it is allowed', async () => {
  mockState.grant = false;
  await mount(); await tap(); await tap();
  expect(words()).toMatch(/Microphone is off/);
  mockState.mic = true;
  await act(async () => { await change('active'); });
  expect(words()).toMatch(/Connect Gmail/);
});

it.each([['cancelled', /Sign-in didn’t finish/], ['no_permission', /Gmail access is off/]])('a %s sign-in can be tried again', async (result, shown) => {
  mockState.signIn = result;
  await mount(true); await tap();
  expect(words()).toMatch(shown);
  mockState.signIn = 'ok';
  await tap();
  expect(words()).toMatch(/You’re all set/);
});

it('says the step after a call if it could not be heard, and does not repeat one that was', async () => {
  go('inactive');
  await mount();
  expect(mockSaid).toHaveLength(0);
  go('active');
  await act(async () => { await change('active'); });
  expect(mockSaid).toHaveLength(1);
  await act(async () => { await change('active'); });
  expect(mockSaid).toHaveLength(1);
});
