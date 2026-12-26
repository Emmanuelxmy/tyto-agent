// The Settings screen over the real MainScreen: ways in and out, what each
// control does, and that nothing on it happens by accident.
import React from 'react';
import TestRenderer, { act, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-gl', () => { throw new Error('no GL here'); });
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '9.9.9' }, platform: { ios: { buildNumber: '7' } } } }));
jest.mock('expo-speech', () => ({
  getAvailableVoicesAsync: async () => [
    { identifier: 'com.apple.voice.enhanced.en-US.Ava', name: 'Ava', language: 'en-US', quality: 'Enhanced' },
    { identifier: 'com.apple.voice.compact.en-GB.Daniel', name: 'Daniel', language: 'en-GB', quality: 'Default' },
  ],
}));
jest.mock('../../auth/google', () => ({ useAuth: () => ({ status: 'signed_in', canModify: true }) }));
jest.mock('../../voice/voiceover', () => ({
  STARTS_AUDIO: 'button',
  announceForVoiceOver: jest.fn(async () => {}),
  focusForVoiceOver: jest.fn(),
  isVoiceOverEnabled: async () => false,
  letVoiceOverFinish: jest.fn(async () => {}),
}));
jest.mock('../../voice/speaker', () => {
  const { createStore } = jest.requireActual('../../lib/store');
  return {
    spokenLineStore: createStore(''), wordBeatStore: createStore(0),
    speaker: { speak: jest.fn(async () => 'done'), cancel: jest.fn() },
  };
});
const mockSample = { canFeel: true, said: [] as (Promise<unknown> | undefined)[], stops: 0 };
jest.mock('../../voice/listener', () => ({ micLevelStore: jest.requireActual('../../lib/store').createStore(0) }));
jest.mock('../../session', () => {
  const { createStore } = jest.requireActual('../../lib/store');
  const { SendSignal } = jest.requireActual('../../brain/sendSignal');
  const state = createStore({ phase: 'idle', heard: '', said: '', micReady: false, task: { kind: 'none', unresolvedSend: false } });
  const readInFullStore = createStore(false);
  const processingSoundStore = createStore(false);
  const hapticsStore = createStore(true);
  const calls: string[] = [];
  return {
    calls,
    readInFullStore,
    setReadInFull: async (full: boolean) => { calls.push(`full:${full}`); readInFullStore.set(full); },
    hapticsStore,
    hapticSample: {
      canFeel: () => mockSample.canFeel,
      play: (after: Promise<unknown>) => { mockSample.said.push(after); },
      stop: () => { mockSample.stops += 1; },
    },
    setHaptics: async (on: boolean) => { calls.push(`haptics:${on}`); hapticsStore.set(on); },
    processingSoundStore,
    setProcessingSound: async (on: boolean) => { calls.push(`processingSound:${on}`); processingSoundStore.set(on); },
    signOutOfGmail: jest.fn(async () => { calls.push('signOut'); }),
    deleteMyData: jest.fn(async () => { calls.push('delete'); }),
    connectedAddress: jest.fn(async () => 'someone@example.com'),
    sendSignal: new SendSignal({ begin() {}, pulse() {}, success() {}, attention() {} }),
    conversation: {
      state,
      get active() { return state.get().phase !== 'idle'; },
      pause: () => { calls.push('pause:quiet'); return true; },
      togglePause: () => calls.push('togglePause'),
      tap: () => calls.push('tap'),
      start: () => calls.push('start'),
      end: () => calls.push('end'),
      perform: () => calls.push('perform'),
      goHome: async () => { calls.push('goHome'); },
    },
  };
});

import { AppState, Linking } from 'react-native';
import { closeSettings, openSettings, settingsStore } from '../../settingsScreen';
import { loadVoiceSettings, voiceStore } from '../../voice/settings';
import MainScreen from '../MainScreen';

const session = jest.requireMock('../../session');
const vo = jest.requireMock('../../voice/voiceover');
const { speaker } = jest.requireMock('../../voice/speaker');

const texts = (root: ReactTestInstance) =>
  root.findAll((n) => (n.type as any) === 'Text').map((n) => [].concat(n.props.children).join(''));
const labels = (root: ReactTestInstance) =>
  root.findAll((n) => typeof n.type === 'string' && !!n.props.accessibilityLabel).map((n) => n.props.accessibilityLabel as string);
const control = (r: ReactTestRenderer, label: string | RegExp) =>
  r.root.find((n) => typeof n.type !== 'string' && !!n.props.onPress
    && (typeof label === 'string' ? (n.props.accessibilityLabel ?? n.props.label) === label : label.test(n.props.accessibilityLabel ?? ''))
    && !!n.props.style);
const press = async (r: ReactTestRenderer, label: string | RegExp) => { await act(async () => { control(r, label).props.onPress(); }); };
const settle = () => act(async () => { await new Promise((res) => setTimeout(res, 100)); });

let r: ReactTestRenderer;
beforeEach(async () => { await loadVoiceSettings(); });
beforeEach(async () => {
  session.calls.length = 0;
  session.readInFullStore.set(false);
  session.hapticsStore.set(true);
  mockSample.canFeel = true;
  mockSample.said.length = 0;
  session.conversation.state.set({ phase: 'idle', heard: '', said: '', micReady: false, task: { kind: 'none', unresolvedSend: false } });
  closeSettings();
  jest.clearAllMocks();
  await act(async () => { r = TestRenderer.create(React.createElement(MainScreen)); });
});
afterEach(async () => { await settle(); act(() => r.unmount()); });

describe('opening and closing', () => {
  it('the button pauses quietly; Done returns without starting, sending or confirming anything', async () => {
    const draft = { kind: 'draft', unresolvedSend: false, draft: { stage: 'review', toName: 'A', address: 'a@example.com', subject: 's', body: 'b', isReply: false, duplicateRisk: false } };
    await act(async () => { session.conversation.state.set((s: any) => ({ ...s, task: draft })); });
    await press(r, 'Settings');
    expect(settingsStore.get()).toEqual({ open: true, by: 'button' });
    expect(session.calls).toEqual(['pause:quiet']);
    await press(r, 'Done');
    await settle();
    expect(settingsStore.get().open).toBe(false);
    expect(session.calls).toEqual(['pause:quiet']);
    expect(session.conversation.state.get().task).toBe(draft);
    expect(labels(r.root)).toContain('Tyto. Tap to talk');
    expect(speaker.speak).not.toHaveBeenCalled();
    // VoiceOver goes back to the button it came from.
    const focused = vo.focusForVoiceOver.mock.calls.at(-1)[0].current;
    expect(focused.props.accessibilityLabel).toBe('Settings');
  });

  it('by voice does not pause, and "close settings" closes it', async () => {
    await act(async () => { openSettings('voice'); });
    expect(texts(r.root)).toContain('Settings');
    expect(session.calls).toEqual([]);
    await act(async () => { closeSettings(); });
    expect(labels(r.root)).toContain('Tyto. Tap to talk');
  });

  it('does not move VoiceOver while Tyto is talking', async () => {
    await act(async () => { session.conversation.state.set((s: any) => ({ ...s, phase: 'speaking' })); });
    vo.focusForVoiceOver.mockClear();
    await act(async () => { openSettings('voice'); });
    await settle();
    await act(async () => { closeSettings(); });
    await settle();
    expect(vo.focusForVoiceOver).not.toHaveBeenCalled();
  });

  it('the VoiceOver scrub closes it, and Home inside it goes home', async () => {
    await press(r, 'Settings');
    const modal = () => r.root.findAll((n) => typeof n.type === 'string' && !!n.props.accessibilityViewIsModal)[0];
    await act(async () => { modal().props.onAccessibilityEscape(); });
    expect(settingsStore.get().open).toBe(false);
    await press(r, 'Settings');
    await press(r, 'Home');
    expect(settingsStore.get().open).toBe(false);
    expect(session.calls).toContain('goHome');
  });

  it('starts at the heading and reads in order, ending Done then Home', async () => {
    await press(r, 'Settings');
    await settle();
    const header = vo.focusForVoiceOver.mock.calls.at(-1)[0].current;
    expect(header.props.accessibilityRole).toBe('header');
    expect(labels(r.root)).toEqual([
      'Voice: Ava', 'Slower', 'Faster', 'Main point first', 'Read in full',
      'Processing sound off', 'Processing sound on',
      'Haptics on', 'Haptics off', 'Try the haptics',
      'Sign out', 'Read the privacy policy', 'Delete my data', 'Done', 'Home',
    ]);
    expect(texts(r.root)).toEqual(expect.arrayContaining(['someone@example.com', 'Tyto version 9.9.9, build 7.']));
  });

  it('leaving the app or leaving the screen resets it', async () => {
    const listeners: ((s: string) => void)[] = [];
    const real = AppState.addEventListener;
    AppState.addEventListener = ((_: string, f: any) => { listeners.push(f); return { remove() {} }; }) as any;
    let other!: ReactTestRenderer;
    await act(async () => { other = TestRenderer.create(React.createElement(MainScreen)); });
    AppState.addEventListener = real;
    await act(async () => { openSettings('button'); });
    await act(async () => { listeners.forEach((f) => f('background')); });
    expect(settingsStore.get().open).toBe(false);
    await act(async () => { openSettings('voice'); });
    act(() => other.unmount());
    expect(settingsStore.get().open).toBe(false);
  });

  it('shows no address when Gmail cannot be asked', async () => {
    session.connectedAddress.mockImplementationOnce(async () => '');
    await press(r, 'Settings');
    expect(texts(r.root).join(' ')).not.toContain('@');
    expect(texts(r.root)).toContain('Gmail is connected.');
  });
});

describe('controls', () => {
  beforeEach(async () => { await press(r, 'Settings'); session.calls.length = 0; });

  it('speed steps are shown and announced, and the limits say so', async () => {
    voiceStore.set((s) => ({ ...s, speed: 1.75 }));
    await press(r, 'Faster');
    expect(voiceStore.get().speed).toBe(2);
    expect(texts(r.root)).toContain('Speed: 2 times normal');
    expect(vo.announceForVoiceOver).toHaveBeenLastCalledWith('Speed 2 times normal', expect.any(String));
    await press(r, 'Faster');
    expect(voiceStore.get().speed).toBe(2);
    expect(vo.announceForVoiceOver).toHaveBeenLastCalledWith('That is the fastest.', expect.any(String));
    voiceStore.set((s) => ({ ...s, speed: 0.75 }));
    await press(r, 'Slower');
    expect(vo.announceForVoiceOver).toHaveBeenLastCalledWith('That is the slowest.', expect.any(String));
  });

  it('reading choice is marked in words and follows what was said', async () => {
    await press(r, 'Read in full');
    expect(session.calls).toContain('full:true');
    expect(texts(r.root)).toContain('✓ Read in full (selected)');
    await act(async () => { session.readInFullStore.set(false); });
    expect(texts(r.root)).toContain('✓ Main point first (selected)');
  });

  it('opens the privacy policy', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await press(r, 'Read the privacy policy');
    expect(open).toHaveBeenCalledWith('https://tyto.celyct.com/privacy');
    open.mockRestore();
  });

  it.each([
    ['Sign out', 'Yes, sign out', 'signOut'],
    ['Delete my data', 'Yes, delete my data', 'delete'],
  ])('%s takes a second step that starts on Cancel', async (first, confirm, call) => {
    await press(r, first);
    expect(session.calls).not.toContain(call);
    expect(labels(r.root)).toEqual(['Cancel', confirm, 'Home']);
    await press(r, 'Cancel');
    expect(session.calls).not.toContain(call);
    await press(r, first);
    const modal = r.root.findAll((n) => typeof n.type === 'string' && !!n.props.accessibilityViewIsModal)[0];
    await act(async () => { modal.props.onAccessibilityEscape(); });
    expect(settingsStore.get().open).toBe(true);
    expect(session.calls).not.toContain(call);
    await press(r, first);
    await press(r, confirm);
    expect(session.calls.filter((c: string) => c === call)).toHaveLength(1);
    expect(settingsStore.get().open).toBe(false);
  });

  it('will not sign out while an email is still sending', async () => {
    await act(async () => { session.conversation.state.set((s: any) => ({ ...s, task: { kind: 'draft', draft: { stage: 'sending' } } })); });
    await press(r, 'Sign out');
    await press(r, 'Yes, sign out');
    expect(session.calls).not.toContain('signOut');
    expect(texts(r.root)).toContain('Your email is still sending. Try again in a moment.');
  });
});

describe('voice samples', () => {
  let waits: (() => void)[];
  beforeEach(async () => {
    waits = [];
    vo.letVoiceOverFinish.mockImplementation(() => new Promise<void>((res) => { waits.push(res); }));
    await press(r, 'Settings');
    await press(r, 'Voice: Ava');
  });
  afterEach(() => { vo.letVoiceOverFinish.mockImplementation(async () => {}); });

  it('has Home inside the modal list, and marks the chosen voice in words', () => {
    expect(labels(r.root)).toEqual(['Ava, enhanced, American', 'Daniel, British', 'Done', 'Home']);
    expect(texts(r.root)).toContain('✓ Ava');
  });

  it('plays only the last pick, and only after VoiceOver has finished', async () => {
    await press(r, /^Ava/);
    await press(r, /^Daniel/);
    expect(speaker.speak).not.toHaveBeenCalled();
    await act(async () => { waits.forEach((w) => w()); });
    expect(speaker.speak).toHaveBeenCalledTimes(1);
    expect(speaker.speak.mock.calls[0][0]).toContain("I'm Daniel");
  });

  it('drops the sample when the list is closed first, and returns to Settings', async () => {
    await press(r, /^Daniel/);
    await press(r, 'Done');
    await act(async () => { waits.forEach((w) => w()); });
    expect(speaker.speak).not.toHaveBeenCalled();
    expect(labels(r.root)).toContain('Voice: Daniel');
  });
});

describe('haptics', () => {
  beforeEach(async () => { await press(r, 'Settings'); session.calls.length = 0; mockSample.stops = 0; });
  const shown = () => texts(r.root).join(' | ');

  it('is chosen on screen and marked in words', async () => {
    expect(shown()).toContain('✓ Haptics on (selected)');
    await press(r, 'Haptics off');
    expect(session.calls).toEqual(['pause:quiet', 'haptics:false']);
    expect(shown()).toContain('✓ Haptics off (selected)');
  });

  it('says what they are about to feel, and the sample waits for VoiceOver to finish', async () => {
    const speaking = Promise.resolve();
    vo.announceForVoiceOver.mockImplementationOnce(() => speaking);
    await press(r, 'Try the haptics');
    const words = vo.announceForVoiceOver.mock.calls.at(-1)[0];
    expect(words).toMatch(/ready.*sent.*not sent/i);
    expect(shown()).toContain(words);
    expect(mockSample.said).toEqual([speaking]);
    expect(control(r, 'Try the haptics').props.accessibilityHint).toBeTruthy();
  });

  it('says so in words and plays nothing when haptics are off', async () => {
    await act(async () => { session.hapticsStore.set(false); });
    await press(r, 'Try the haptics');
    expect(vo.announceForVoiceOver.mock.calls.at(-1)[0]).toMatch(/haptics are off/i);
    expect(shown()).toMatch(/haptics are off/i);
    expect(mockSample.said).toEqual([]);
  });

  it('on an older iPhone, says they may feel nothing and still tries', async () => {
    mockSample.canFeel = false;
    await press(r, 'Try the haptics');
    expect(vo.announceForVoiceOver.mock.calls.at(-1)[0]).toMatch(/may not feel.*ready.*sent.*not sent/i);
    expect(shown()).toMatch(/may not feel/i);
    expect(mockSample.said).toHaveLength(1);
  });

  it('announces each press, even when pressed twice', async () => {
    await press(r, 'Try the haptics');
    await press(r, 'Try the haptics');
    const [a, b] = vo.announceForVoiceOver.mock.calls.slice(-2);
    expect(a[1]).not.toBe(b[1]);
  });

  it.each([
    ['Done', () => press(r, 'Done')],
    ['Home', () => press(r, 'Home')],
    ['the voice page', () => press(r, /^Voice:/)],
    ['the sign out page', () => press(r, 'Sign out')],
  ])('%s stops a running sample', async (_name, leave) => {
    await press(r, 'Try the haptics');
    mockSample.stops = 0;
    await leave();
    expect(mockSample.stops).toBeGreaterThan(0);
  });
});
