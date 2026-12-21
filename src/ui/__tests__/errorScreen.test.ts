// The last-resort screen: VoiceOver must be able to reach it, quiet it and
// get out of it.
import React from 'react';
import TestRenderer, { act, ReactTestRenderer } from 'react-test-renderer';

const mockStop = jest.fn();
let mockReload = jest.fn(async () => {});

jest.mock('expo-updates', () => ({ reloadAsync: () => mockReload() }));
jest.mock('../../voice/speaker', () => ({ speaker: { speak: async () => 'done', stop: () => mockStop() } }));
jest.mock('../../voice/voiceover', () => ({ focusForVoiceOver: jest.fn(), letVoiceOverFinish: async () => {} }));

import { ErrorBoundary } from '../ErrorScreen';

let broken = true;
function Screen() {
  if (broken) throw new Error('synthetic render failure');
  return React.createElement('Text' as any, null, 'working again');
}

let r: ReactTestRenderer;
beforeEach(async () => {
  broken = true;
  mockStop.mockClear();
  mockReload = jest.fn(async () => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => {
    r = TestRenderer.create(React.createElement(ErrorBoundary, null, React.createElement(Screen)));
  });
});
afterEach(() => { act(() => r.unmount()); jest.restoreAllMocks(); });

const button = () => r.root.find((n) => n.props.accessibilityRole === 'button' && !!n.props.onPress);

it('the two-finger scrub stops Tyto talking', () => {
  const node = r.root.findAll((n) => typeof n.type === 'string' && !!n.props.onAccessibilityEscape)[0];
  act(() => node.props.onAccessibilityEscape());
  expect(mockStop).toHaveBeenCalled();
});

it('rebuilds the screen if iOS cannot restart the app, so a tap never does nothing', async () => {
  mockReload = jest.fn(async () => { throw new Error('no updates'); });
  broken = false;
  await act(async () => { await button().props.onPress(); });
  expect(r.root.findAll((n) => (n.type as any) === 'Text' && n.props.children === 'working again')).toHaveLength(1);
});

it('scrolls at the largest text sizes instead of cutting words off', () => {
  expect(r.root.findAll((n) => (n.type as any) === 'RCTScrollView')).toHaveLength(1);
});
