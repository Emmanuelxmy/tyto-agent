let mockState = 'active';
const mockListeners = new Set<(s: string) => void>();
jest.mock('react-native', () => ({
  AppState: {
    get currentState() { return mockState; },
    addEventListener: (_: string, l: (s: string) => void) => { mockListeners.add(l); return { remove: () => mockListeners.delete(l) }; },
  },
}));

import { keepTrying } from '../launchRetry';

const become = (state: string) => { mockState = state; mockListeners.forEach((l) => l(state)); };

beforeEach(() => { jest.useFakeTimers(); mockState = 'active'; mockListeners.clear(); });
afterEach(() => jest.useRealTimers());

it('tries again although the app was already open, so no wake-up is coming', () => {
  const load = jest.fn();
  const stop = keepTrying(load);
  expect(load).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(3000);
  expect(load).toHaveBeenCalledTimes(3);
  stop();
});

it('leaves a locked phone alone until the app is opened', () => {
  mockState = 'background';
  const load = jest.fn();
  const stop = keepTrying(load);
  jest.advanceTimersByTime(60_000);
  expect(load).not.toHaveBeenCalled();
  become('active');
  expect(load).toHaveBeenCalledTimes(1);
  stop();
});

it('stops once everything has been read', () => {
  const load = jest.fn();
  keepTrying(load)();
  load.mockClear();
  jest.advanceTimersByTime(10_000);
  become('active');
  expect(load).not.toHaveBeenCalled();
});
