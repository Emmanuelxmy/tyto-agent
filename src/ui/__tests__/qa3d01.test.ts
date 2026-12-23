// iOS asks for speech recognition first and for the microphone only if that was
// allowed. Refuse the first, turn it on in Settings, and Settings still has no
// microphone switch for Tyto: only asking again can bring the question up.
import React from 'react';
import TestRenderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { AppState, Linking } from 'react-native';

const mockPerm = { speech: 'denied', mic: 'undetermined' };
const granted = () => mockPerm.speech === 'authorized' && mockPerm.mic === 'granted';

jest.mock('../Dust', () => () => null);
jest.mock('../useAccessibility', () => ({ useScreenReader: () => false, useReduceMotion: () => false }));
jest.mock('../../auth/google', () => ({ signIn: async () => 'ok' }));
jest.mock('../../lib/onboarding', () => ({ markOnboarded: async () => {} }));
jest.mock('../../voice/cues', () => ({ cues: { tap: () => {}, success: () => {}, home: () => {} } }));
jest.mock('../../voice/listener', () => ({
  listener: {
    hasPermission: async () => granted(),
    requestPermission: async () => {
      if (mockPerm.speech === 'authorized' && mockPerm.mic === 'undetermined') mockPerm.mic = 'granted';
      return granted();
    },
  },
}));
jest.mock('../../voice/speaker', () => ({ speaker: { speak: async () => 'done', stop: () => {} } }));
jest.mock('../../voice/voiceover', () => ({
  STARTS_AUDIO: 'button', focusForVoiceOver: () => {}, isVoiceOverEnabled: async () => false, letVoiceOverFinish: async () => {},
}));

import Onboarding from '../Onboarding';

it('gets the microphone question asked after speech recognition is turned on in Settings', async () => {
  let change: (s: string) => unknown = () => {};
  let clock = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => (clock += 1000));
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, f: any) => { change = f; return { remove() {} }; }) as any);
  jest.spyOn(Linking, 'openSettings').mockImplementation(async () => {});
  (AppState as any).currentState = 'active';

  let r!: ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(React.createElement(Onboarding, { reconnect: false, onDone: () => {} })); });
  const tap = () => act(async () => { await r.root.findAll((n) => !!n.props.onPress && n.props.accessibilityLabel !== 'Home')[0].props.onPress(); });
  const title = () => r.root.findAll((n) => (n.type as any) === 'Text')[0].props.children;
  await tap();
  await tap();
  expect(title()).toBe('Microphone is off.');

  mockPerm.speech = 'authorized';
  await act(async () => { await change('active'); });
  await tap();
  expect(title()).toBe('Connect your Gmail.');
  expect(Linking.openSettings).not.toHaveBeenCalled();
  act(() => r.unmount());
});
