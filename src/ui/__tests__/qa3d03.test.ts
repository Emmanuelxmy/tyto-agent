// Backing out at Google's warning, or being turned away by Google, is not an
// internet problem, and the person has to hear what might get them past it.
import React from 'react';
import TestRenderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';

const mockSaid: string[] = [];
jest.mock('../Dust', () => () => null);
jest.mock('../useAccessibility', () => ({ useScreenReader: () => false, useReduceMotion: () => false }));
jest.mock('../../auth/google', () => ({ signIn: async () => 'cancelled' }));
jest.mock('../../lib/onboarding', () => ({ markOnboarded: async () => {} }));
jest.mock('../../voice/cues', () => ({ cues: { tap: () => {}, success: () => {}, home: () => {} } }));
jest.mock('../../voice/listener', () => ({ listener: { hasPermission: async () => true, requestPermission: async () => true } }));
jest.mock('../../voice/speaker', () => ({ speaker: { speak: async (t: string) => { mockSaid.push(t); return 'done'; }, stop: () => {} } }));
jest.mock('../../voice/voiceover', () => ({
  STARTS_AUDIO: 'button', focusForVoiceOver: () => {}, isVoiceOverEnabled: async () => false, letVoiceOverFinish: async () => {},
}));

import Onboarding from '../Onboarding';

it('after Google\'s page is closed, explains the warning and a blocked account, and does not blame the connection', async () => {
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove() {} })) as any);
  (AppState as any).currentState = 'active';
  let r!: ReactTestRenderer;
  await act(async () => { r = TestRenderer.create(React.createElement(Onboarding, { reconnect: true, onDone: () => {} })); });
  await act(async () => { await r.root.findAll((n) => !!n.props.onPress && n.props.accessibilityLabel !== 'Home')[0].props.onPress(); });
  const line = mockSaid[mockSaid.length - 1];
  expect(line).not.toMatch(/online|internet/i);
  expect(line).toMatch(/verified.*Advanced/);
  expect(line).toMatch(/blocked.*different account/);
  act(() => r.unmount());
});
