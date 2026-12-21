// Concise 4-step onboarding, VoiceOver coordination, Reduce Motion, and recovery.
import React from 'react';
import TestRenderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { AppState, Linking } from 'react-native';

const mockSaid: string[] = [];
const mockStop = jest.fn();
const mockLetVoFinish = jest.fn(async (_opts?: any) => {});
const mockDustProps: any[] = [];
const mockState = {
  mic: false,
  grant: true,
  signIn: 'ok' as string,
  reader: false,
  reduceMotion: false,
  speakOutcome: 'done' as string,
};

jest.mock('../Dust', () => (props: any) => {
  mockDustProps.push(props);
  return null;
});
jest.mock('../useAccessibility', () => ({
  useScreenReader: () => mockState.reader,
  useReduceMotion: () => mockState.reduceMotion,
}));
jest.mock('../../auth/google', () => ({ signIn: async () => mockState.signIn }));
jest.mock('../../lib/onboarding', () => ({ markOnboarded: jest.fn(async () => {}) }));
jest.mock('../../voice/cues', () => ({ cues: { tap: jest.fn(), success: jest.fn(), home: jest.fn() } }));
jest.mock('../../voice/listener', () => ({
  listener: {
    hasPermission: async () => mockState.mic,
    requestPermission: async () => mockState.grant,
  },
}));
jest.mock('../../voice/speaker', () => ({
  speaker: {
    speak: async (t: string) => {
      mockSaid.push(t);
      return mockState.speakOutcome;
    },
    stop: (...args: any[]) => mockStop(...args),
  },
}));
jest.mock('../../voice/voiceover', () => ({
  STARTS_AUDIO: 'button',
  focusForVoiceOver: jest.fn(),
  isVoiceOverEnabled: async () => mockState.reader,
  letVoiceOverFinish: (opts?: any) => mockLetVoFinish(opts),
}));

import Onboarding from '../Onboarding';
const { markOnboarded } = jest.requireMock('../../lib/onboarding');

let change: (s: string) => void = () => {};
const done = jest.fn();
let r: ReactTestRenderer;
const go = (s: string) => { (AppState as any).currentState = s; };
async function mount(reconnect = false) {
  await act(async () => {
    r = TestRenderer.create(React.createElement(Onboarding, { reconnect, onDone: done }));
  });
}
const pressable = () => r.root.findAll((n) => !!n.props.onPress && n.props.accessibilityLabel !== 'Home')[0];
const homeButton = () => r.root.findAll((n) => !!n.props.onPress && n.props.accessibilityLabel === 'Home')[0];
const tap = () => act(async () => { await pressable().props.onPress(); });
const tapHome = () => act(async () => { await homeButton().props.onPress(); });
const words = () =>
  r.root
    .findAll((n) => (n.type as any) === 'Text')
    .map((n) => [].concat(n.props.children).join(''))
    .filter((t) => t !== 'Home')
    .join(' | ');

beforeEach(() => {
  mockSaid.length = 0;
  mockDustProps.length = 0;
  mockStop.mockClear();
  mockLetVoFinish.mockClear();
  markOnboarded.mockClear();
  done.mockClear();
  Object.assign(mockState, {
    mic: false,
    grant: true,
    signIn: 'ok',
    reader: false,
    reduceMotion: false,
    speakOutcome: 'done',
  });
  go('active');
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, f: any) => {
    change = f;
    return { remove() {} };
  }) as any);
  jest.spyOn(Linking, 'openSettings').mockImplementation(async () => {});
});
afterEach(() => {
  act(() => r.unmount());
  jest.restoreAllMocks();
});

it('speaks immediately on cold launch even when AppState starts as unknown', async () => {
  go('unknown');
  await mount();
  expect(mockSaid).toEqual(["Hi, I'm Tyto. I can read and reply to your emails by voice. Tap to get started."]);
});

it('walks through the concise 4-step flow and auto-transitions after ready narration without another tap', async () => {
  await mount();
  expect(words()).toBe("Hi, I'm Tyto. | Your inbox, by voice. | Get started | Tap anywhere");
  expect(mockSaid[0]).toBe("Hi, I'm Tyto. I can read and reply to your emails by voice. Tap to get started.");

  await tap();
  expect(words()).toBe("Let's hear you. | Uses Apple speech recognition. | Continue | Tap anywhere");
  expect(mockSaid[1]).toBe("I need to hear you. Tyto uses Apple speech recognition, which may process your voice on Apple's servers. Please allow microphone and speech recognition when your iPhone asks. Tap to continue.");

  await tap();
  expect(words()).toContain('Connect your Gmail.');
  expect(words()).toContain('You control your email.');
  expect(words()).toContain('Google verification is pending. Review permissions and decide freely.');
  expect(words()).toContain('Connect Gmail');
  expect(words()).toContain('Tap anywhere');
  expect(mockSaid[2]).toBe(
    "Now let's connect your Gmail so I can read and send emails when you ask. Google verification is pending. Review permissions and decide freely. Tap to connect Gmail.",
  );

  await tap();
  expect(markOnboarded).toHaveBeenCalledTimes(1);
  expect(words()).toBe("You're ready. | Try saying “Check my email.”");
  expect(mockSaid[3]).toBe(
    "You're all set. To stop me at any time, touch and hold the screen. Home, at the bottom, always takes you back to the start and keeps any draft. When you hear the chime, I'm listening. Try saying check my email.",
  );
  expect(done).toHaveBeenCalledTimes(1);
});

it('keeps every narration interruptible and never double-fires completion on ready tap', async () => {
  mockState.speakOutcome = 'stopped';
  await mount();
  await tap();
  expect(mockStop).toHaveBeenCalled();

  await tap();
  await tap();
  expect(words()).toBe("You're ready. | Try saying “Check my email.”");
  expect(done).not.toHaveBeenCalled();

  await tap();
  await tap();
  expect(done).toHaveBeenCalledTimes(1);
});

it('communicates step and action to VoiceOver, waits for VoiceOver before speaking, and speaks every step', async () => {
  mockState.reader = true;
  await mount();

  expect(words()).toContain('Double-tap anywhere');
  expect(words()).not.toContain('Tap anywhere');
  expect(pressable().props.accessibilityLabel).toBe("Step 1 of 4. Hi, I'm Tyto. Get started.");
  expect(pressable().props.accessibilityHint).toBe('Double-tap anywhere to get started.');
  expect(mockLetVoFinish).toHaveBeenCalledTimes(1);
  expect(mockSaid[0]).toBe("Hi, I'm Tyto. I can read and reply to your emails by voice. Double-tap to get started.");

  await tap();
  expect(pressable().props.accessibilityLabel).toBe("Step 2 of 4. Let's hear you. Continue.");
  expect(pressable().props.accessibilityHint).toBe('Double-tap anywhere to continue.');
  expect(mockSaid[1]).toBe("I need to hear you. Tyto uses Apple speech recognition, which may process your voice on Apple's servers. Please allow microphone and speech recognition when your iPhone asks. Double-tap to continue.");

  await tap();
  expect(pressable().props.accessibilityLabel).toBe('Step 3 of 4. Connect your Gmail. Connect Gmail.');
  expect(pressable().props.accessibilityHint).toBe('Double-tap anywhere to connect Gmail.');
  expect(mockSaid[2]).toContain('Google verification is pending. Review permissions and decide freely. Double-tap to connect Gmail.');

  await tap();
  expect(pressable().props.accessibilityLabel).toBe("Step 4 of 4. You're ready.");
  expect(pressable().props.accessibilityHint).toBeUndefined();
  expect(mockLetVoFinish).toHaveBeenCalledTimes(4);
  expect(mockSaid[3]).toBe(
    "You're all set. To stop me at any time, double-tap with two fingers. Home, at the bottom, always takes you back to the start and keeps any draft. When you hear the chime, I'm listening. Try saying check my email.",
  );
  expect(done).toHaveBeenCalledTimes(1);
});

it('provides Home navigation during incomplete setup without bypassing permissions or authentication', async () => {
  await mount();
  expect(homeButton().props.accessibilityRole).toBe('button');
  expect(homeButton().props.accessibilityHint).toBe('Returns to the start of setup.');

  await tap();
  expect(words()).toContain("Let's hear you.");
  await tapHome();
  expect(words()).toContain("Hi, I'm Tyto.");
  expect(markOnboarded).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();

  // Once setup is complete on the final step, Home lands cleanly without auto-starting listening.
  mockState.speakOutcome = 'stopped';
  await tap();
  await tap();
  await tap();
  expect(words()).toContain("You're ready.");
  expect(homeButton().props.accessibilityHint).toBe('Saves your draft and returns to the home screen.');
  await tapHome();
  expect(done).toHaveBeenCalledWith({ autoStart: false });
});

it('respects Reduce Motion by keeping Dust calm and skipping tap ripples', async () => {
  mockState.reduceMotion = true;
  await mount();
  const latest = mockDustProps[mockDustProps.length - 1];
  expect(latest.quiet).toBe(true);
  expect(latest.tap).toBeUndefined();

  await act(async () => {
    pressable().props.onPressIn({ nativeEvent: { pageX: 120 } });
  });
  expect(mockDustProps[mockDustProps.length - 1].tap).toBeUndefined();
});

it('explains a refused microphone and moves on automatically once allowed in Settings', async () => {
  mockState.grant = false;
  await mount();
  await tap();
  await tap();
  expect(words()).toContain('Microphone is off.');
  expect(words()).toContain('Open Settings');
  expect(pressable().props.accessibilityLabel).toContain('Open Settings.');

  await tap();
  expect(Linking.openSettings).toHaveBeenCalledTimes(1);

  mockState.mic = true;
  await act(async () => { await change('active'); });
  expect(words()).toContain('Connect your Gmail.');
});

it.each([
  ['cancelled', /Sign-in didn’t finish\./],
  ['no_permission', /Gmail access is off\./],
])('a %s sign-in can be retried freely and completes cleanly', async (result, shown) => {
  mockState.signIn = result;
  await mount(true);
  expect(words()).toContain('Connect your Gmail.');
  expect(words()).toContain("You're signed out of Gmail.");
  await tap();
  expect(words()).toMatch(shown);
  expect(words()).toContain('Try again');
  expect(markOnboarded).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();

  mockState.signIn = 'ok';
  await tap();
  expect(words()).toContain("You're ready.");
  expect(markOnboarded).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledTimes(1);
});

it('speaks the step after a call if it could not be heard, and does not repeat one that was', async () => {
  go('inactive');
  await mount();
  expect(mockSaid).toHaveLength(0);
  go('active');
  await act(async () => { await change('active'); });
  expect(mockSaid).toHaveLength(1);
  await act(async () => { await change('active'); });
  expect(mockSaid).toHaveLength(1);
});
