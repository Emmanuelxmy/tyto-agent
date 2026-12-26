// Renders the real MainScreen and Recovery with graphics unavailable (as in
// a renderer failure), driving them through the same stores the app uses.
import React from 'react';
import TestRenderer, { act, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-gl', () => { throw new Error('no GL here'); });
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('../../voice/voiceover', () => ({
  STARTS_AUDIO: 'button',
  announceForVoiceOver: jest.fn(async () => {}),
  focusForVoiceOver: jest.fn(),
  isVoiceOverEnabled: async () => false,
  letVoiceOverFinish: async () => {},
}));
jest.mock('../../voice/speaker', () => {
  const { createStore } = jest.requireActual('../../lib/store');
  return { spokenLineStore: createStore(''), wordBeatStore: createStore(0), speaker: { speak: async () => 'done', cancel: () => {} } };
});
jest.mock('../../voice/listener', () => {
  const { createStore } = jest.requireActual('../../lib/store');
  return { micLevelStore: createStore(0) };
});
jest.mock('../../session', () => {
  const { createStore } = jest.requireActual('../../lib/store');
  const { SendSignal } = jest.requireActual('../../brain/sendSignal');
  const state = createStore({ phase: 'idle', heard: '', said: '', micReady: false, task: { kind: 'none', unresolvedSend: false } });
  const calls: string[] = [];
  return {
    calls,
    sendSignal: new SendSignal({ begin() {}, pulse() {}, success() {}, attention() {} }),
    conversation: {
      state,
      get active() { return state.get().phase !== 'idle'; },
      pause: (o?: { quiet?: boolean }) => { calls.push(o?.quiet ? 'pause:quiet' : 'pause'); return true; },
      togglePause: () => calls.push('togglePause'),
      tap: () => calls.push('tap'),
      done: () => { calls.push('done'); return true; },
      help: () => { calls.push('help'); return true; },
      start: () => calls.push('start'),
      end: () => calls.push('end'),
      goHome: async () => { calls.push('goHome'); return { draftSaved: false, sendingInFlight: false, say: 'Home.' }; },
      perform: (c: string) => { calls.push(`perform:${c}`); return true; },
    },
  };
});

import MainScreen from '../MainScreen';
const session = jest.requireMock('../../session');

const texts = (root: ReactTestInstance) =>
  root.findAll((n) => typeof n.type === 'string' && n.type === 'Text').map((n) => [].concat(n.props.children).join(''));
const labelled = (root: ReactTestInstance) =>
  root.findAll((n) => typeof n.type === 'string' && !!n.props.accessibilityLabel).map((n) => n.props.accessibilityLabel as string);

function setTask(task: any, patch: any = {}) {
  act(() => { session.conversation.state.set((s: any) => ({ ...s, ...patch, task })); });
}

beforeEach(() => {
  session.calls.length = 0;
  act(() => {
    session.conversation.state.set({ phase: 'idle', heard: '', said: '', micReady: false, task: { kind: 'none', unresolvedSend: false } });
    session.sendSignal.newScope();
  });
});

// Recovery focuses its heading on a short timer; let it fire before teardown.
afterEach(async () => { await new Promise((r) => setTimeout(r, 120)); });

describe('MainScreen without graphics', () => {
  it('offers Home in the main control\'s actions, so a draft can always be left without voice', async () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    const main = r.root.find((n) => n.props.accessibilityLabel === 'Tyto. Tap to talk' && !!n.props.onAccessibilityAction);
    expect(main.props.accessibilityActions).toEqual(expect.arrayContaining([{ name: 'Home', label: 'Home' }]));
    await act(async () => { main.props.onAccessibilityAction({ nativeEvent: { actionName: 'Home, keeps your draft' } }); });
    expect(session.calls).toContain('goHome');
  });

  it('"Choose voice" in the actions opens the voice list with listening paused, and Done comes back', async () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    const main = r.root.find((n) => n.props.accessibilityLabel === 'Tyto. Tap to talk' && !!n.props.onAccessibilityAction);
    expect(main.props.accessibilityActions).toEqual(expect.arrayContaining([{ name: 'Choose voice', label: 'Choose voice' }]));
    await act(async () => { main.props.onAccessibilityAction({ nativeEvent: { actionName: 'Choose voice' } }); });
    expect(session.calls).toContain('pause:quiet');
    const done = r.root.find((n) => n.props.accessibilityLabel === 'Done' && !!n.props.onPress);
    expect(done.props.accessibilityRole).toBe('button');
    await act(async () => { done.props.onPress(); });
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Home']);
  });

  it('the VoiceOver escape gesture stops Tyto mid-conversation, and does nothing at rest', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    const root = () => r.root.findAll((n) => !!n.props.onAccessibilityEscape)[0];
    act(() => { root().props.onAccessibilityEscape(); });
    expect(session.calls).not.toContain('togglePause');
    setTask({ kind: 'none', unresolvedSend: false }, { phase: 'speaking' });
    act(() => { root().props.onAccessibilityEscape(); });
    expect(session.calls).toContain('togglePause');
  });

  it('renders the words, single full-screen control, and persistent independent Home button', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    expect(texts(r.root)).toEqual(expect.arrayContaining(['Ready', 'Tap to start', 'Home']));
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Home']);
    const homeBtn = r.root.find((n) => n.props.accessibilityLabel === 'Home' && !!n.props.onPress);
    expect(homeBtn.props.accessibilityRole).toBe('button');
    expect(homeBtn.props.accessibilityHint).toBe('Returns to the home screen.');
    expect(homeBtn.props.pressRetentionOffset).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });

    // Activating Home calls goHome and never triggers the main screen tap gesture.
    act(() => { homeBtn.props.onPress(); });
    expect(session.calls).toEqual(['goHome']);
    expect(session.calls).not.toContain('tap');

    setTask({ kind: 'message', from: 'Maya Chen', subject: 'Studio visit', unresolvedSend: false }, { phase: 'speaking' });
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Home']);
    setTask({ kind: 'message', from: 'Maya Chen', subject: 'Studio visit', unresolvedSend: false }, { phase: 'listening', micReady: true });
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Home']);
    setTask({ kind: 'message', from: 'Maya Chen', subject: 'Studio visit', unresolvedSend: false }, { phase: 'idle', paused: true });
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Home']);
    act(() => r.unmount());
  });

  it('shows the receipt at once when the animation cannot run', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    const emit = session.sendSignal.newScope();
    act(() => { emit({ status: 'pending', attempt: 'a1', recipient: 'Maya Chen', draftKept: true }); });
    expect(texts(r.root)).toContain('Sending to Maya Chen');
    expect(texts(r.root)).toContain('Waiting for Gmail');
    act(() => {
      jest.requireMock('../../voice/speaker').spokenLineStore.set('Sent your reply to Maya Chen.');
      session.conversation.state.set((s: any) => ({ ...s, phase: 'speaking' }));
      emit({ status: 'accepted', attempt: 'a1', recipient: 'Maya Chen', draftKept: false });
    });
    expect(texts(r.root)).toEqual(expect.arrayContaining(['Sent', 'To Maya Chen', 'Sent your reply to Maya Chen.']));
    // The black field is there, and both heading and spoken caption are white on it, immediately.
    const sent = r.root.findAll((n) => n.type === 'Text' && n.props.children === 'Sent')[0];
    const style = [].concat(sent.props.style).flat(3).reduce((a: any, b: any) => ({ ...a, ...b }), {});
    expect(style.color).toBe('#FFFFFF');
    expect(style.opacity).toBeUndefined();
    const caption = r.root.findAll((n) => n.type === 'Text' && n.props.children === 'Sent your reply to Maya Chen.')[0];
    const captionStyle = [].concat(caption.props.style).flat(3).reduce((a: any, b: any) => ({ ...a, ...b }), {});
    expect(captionStyle.color).toBe('#FFFFFF');
    act(() => r.unmount());
  });

  it('does not replay a receipt on remount', () => {
    const emit = session.sendSignal.newScope();
    act(() => {
      emit({ status: 'pending', attempt: 'a2', recipient: 'Maya Chen', draftKept: true });
      emit({ status: 'accepted', attempt: 'a2', recipient: 'Maya Chen', draftKept: false });
    });
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    const id = session.sendSignal.store.get().id;
    expect(session.sendSignal.hasPlayed(id)).toBe(true);
    act(() => r.unmount());
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    expect(texts(r.root)).toContain('Sent');
    act(() => r.unmount());
  });

  it('auto-starts the listening session after onboarding without another tap', async () => {
    const { AppState } = require('react-native');
    const prev = AppState.currentState;
    AppState.currentState = 'active';
    let r!: ReactTestRenderer;
    try {
      await act(async () => { r = TestRenderer.create(React.createElement(MainScreen, { autoStart: true })); });
      expect(session.calls).toContain('start');
    } finally {
      act(() => r.unmount());
      AppState.currentState = prev;
    }
  });
});

describe('pausing from the screen', () => {
  const { announceForVoiceOver } = jest.requireMock('../../voice/voiceover');
  let clock = 1_000_000;
  let spy: jest.SpyInstance;
  beforeEach(() => { announceForVoiceOver.mockClear(); spy = jest.spyOn(Date, 'now').mockImplementation(() => (clock += 5000)); });
  afterEach(() => spy.mockRestore());

  const render = (phase: string) => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    act(() => { session.conversation.state.set((s: any) => ({ ...s, phase })); });
    const button = () => r.root.findAll((n) => n.props.accessibilityLabel === 'Tyto. Tap to talk' && !!n.props.onMagicTap)[0];
    return { r, button };
  };

  it.each(['listening', 'thinking', 'speaking'])('hold, two-finger double-tap and the Actions rotor each pause while %s', (phase) => {
    const { r, button } = render(phase);
    act(() => button().props.onLongPress());
    act(() => button().props.onMagicTap());
    act(() => button().props.onAccessibilityAction({ nativeEvent: { actionName: 'Pause or resume' } }));
    expect(session.calls).toEqual(['togglePause', 'togglePause', 'togglePause']);
    expect(announceForVoiceOver).toHaveBeenCalledTimes(3);
    act(() => r.unmount());
  });

  it('at rest a slow press starts Tyto, the two-finger gesture resumes, and nothing is announced into the mic', () => {
    const { r, button } = render('idle');
    act(() => button().props.onLongPress());
    act(() => button().props.onMagicTap());
    act(() => button().props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));
    expect(session.calls).toEqual(['tap', 'togglePause', 'tap']);
    expect(announceForVoiceOver).not.toHaveBeenCalled();
    act(() => r.unmount());
  });

  it('leaving the app pauses quietly and coming back does not start the mic', () => {
    const { AppState } = require('react-native');
    const listeners: ((s: string) => void)[] = [];
    const real = AppState.addEventListener;
    AppState.addEventListener = (_: string, f: any) => { listeners.push(f); return { remove() {} }; };
    const { r } = render('listening');
    act(() => listeners.forEach((f) => f('inactive')));
    act(() => listeners.forEach((f) => f('active')));
    expect(session.calls).toEqual(['pause:quiet']);
    act(() => r.unmount());
    AppState.addEventListener = real;
  });
});

describe('recovery', () => {
  const unknownWithDraft = {
    kind: 'draft',
    unresolvedSend: true,
    draft: { stage: 'review', toName: 'Maya Chen', address: 'maya.chen@studio.example', subject: 'Re: Studio visit', body: 'x', isReply: true, duplicateRisk: true },
  };

  it('Options appears only for an unconfirmed send, as its own control', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    expect(labelled(r.root)).not.toContain('Options');
    setTask(unknownWithDraft);
    expect(texts(r.root)).toContain('Send unconfirmed');
    expect(labelled(r.root)).toEqual(['Tyto. Tap to talk', 'Settings', 'Options', 'Home']);
    act(() => r.unmount());
  });

  it('opening it pauses listening; order is heading, Check sent, Read draft, Back; nothing says Send', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    setTask(unknownWithDraft);
    const options = r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress);
    act(() => options.props.onPress());
    expect(session.calls).toContain('pause:quiet');
    const heading = r.root.find((n) => n.props.accessibilityRole === 'header' && typeof n.type === 'string');
    expect([].concat(heading.props.children).join('')).toBe('Send unconfirmed');
    expect(labelled(r.root)).toEqual(['Check sent', 'Read draft', 'Back to conversation', 'Home']);
    expect(texts(r.root).join(' ')).not.toMatch(/\bSend\b(?! unconfirmed)/);
    // Back restores the main control without starting anything.
    const back = r.root.find((n) => n.props.accessibilityLabel === 'Back to conversation' && !!n.props.onPress);
    act(() => back.props.onPress());
    expect(labelled(r.root)).toContain('Tyto. Tap to talk');
    expect(session.calls.filter((c: string) => c === 'start' || c.startsWith('perform'))).toEqual([]);
    act(() => r.unmount());
  });

  it('each choice runs its own command through the conversation', () => {
    for (const [label, command] of [['Check sent', 'perform:check sent'], ['Read draft', 'perform:read it back']]) {
      session.calls.length = 0;
      let r!: ReactTestRenderer;
      act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
      setTask(unknownWithDraft);
      act(() => r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress).props.onPress());
      act(() => r.root.find((n) => n.props.accessibilityLabel === label && !!n.props.onPress).props.onPress());
      expect(session.calls).toContain(command);
      act(() => r.unmount());
    }
  });

  it('with no retained draft, Read draft is left out', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    setTask({ kind: 'none', unresolvedSend: true });
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress).props.onPress());
    expect(labelled(r.root)).toEqual(['Check sent', 'Back to conversation', 'Home']);
    act(() => r.unmount());
  });

  it('crossing from one surface to the other activates neither', () => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
    setTask(unknownWithDraft);
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress).props.onPress());
    const surfaces = r.root.findAll((n) => !!n.props.pressRetentionOffset && !!n.props.onPress && typeof n.type !== 'string');
    expect(surfaces.length).toBeGreaterThanOrEqual(2);
    for (const s of surfaces) expect(s.props.pressRetentionOffset).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    act(() => r.unmount());
  });
});

const main = (r: ReactTestRenderer) => r.root.find((n) => n.props.accessibilityLabel === 'Tyto. Tap to talk' && !!n.props.onAccessibilityAction);
const render = () => {
  let r!: ReactTestRenderer;
  act(() => { r = TestRenderer.create(React.createElement(MainScreen)); });
  return r;
};

describe('VoiceOver on the new architecture', () => {
  it('names every action the way it should be heard: Fabric reads the name and ignores the label', () => {
    const r = render();
    const actions = main(r).props.accessibilityActions as { name: string; label?: string }[];
    expect(actions.map((a) => a.name)).toEqual([
      'Pause or resume', 'Done speaking', 'Help', 'Choose voice', 'Home',
    ]);
    for (const a of actions) expect(a.label).toBe(a.name);
    act(() => r.unmount());
  });

  it('delivers the two-finger double-tap: iOS only asks for onAccessibilityMagicTap', () => {
    const { create } = require('react-native/Libraries/ReactNative/ReactFabricPublicInstance/ReactNativeAttributePayload');
    const base = require('react-native/Libraries/NativeComponent/PlatformBaseViewConfig').default;
    const r = render();
    const views = r.root.findAll((n) => typeof n.type === 'string' && !!n.props.onMagicTap);
    // The main control, and the screen itself for when focus is on Home.
    expect(views.length).toBe(2);
    for (const v of views) {
      expect(create({ onAccessibilityMagicTap: v.props.onAccessibilityMagicTap }, base.validAttributes))
        .toEqual({ onAccessibilityMagicTap: true });
    }
    act(() => r.unmount());
  });

  it('the hint tells someone who does not know the Actions rotor where Help is', () => {
    const r = render();
    expect(main(r).props.accessibilityHint).toContain('Swipe up or down for Help');
    act(() => r.unmount());
  });
});

describe('Home says only what it will do', () => {
  const draft = { kind: 'draft', draft: { stage: 'review', toName: 'Maya', address: 'm@example.com', body: 'Hi', isReply: false, duplicateRisk: false, subject: '', keeps: true }, unresolvedSend: false };
  const home = (r: ReactTestRenderer) => r.root.find((n) => n.props.accessibilityLabel === 'Home' && !!n.props.onPress);
  const names = (r: ReactTestRenderer) => main(r).props.accessibilityActions.map((a: any) => a.name);

  it('mentions a draft only while there is one, on the button and in the rotor', () => {
    const r = render();
    expect(home(r).props.accessibilityHint).toBe('Returns to the home screen.');
    expect(names(r)).toContain('Home');
    setTask(draft, { phase: 'speaking' });
    expect(home(r).props.accessibilityHint).toBe('Saves your draft and returns to the home screen.');
    expect(names(r)).toContain('Home, keeps your draft');
    // Listening does not change what VoiceOver would read.
    setTask(draft, { phase: 'listening', micReady: true });
    expect(home(r).props.accessibilityHint).toBe('Saves your draft and returns to the home screen.');
    act(() => r.unmount());
  });

  it('the Home bar under the other screens knows about the draft too', async () => {
    const r = render();
    setTask(draft);
    await act(async () => { main(r).props.onAccessibilityAction({ nativeEvent: { actionName: 'Choose voice' } }); });
    expect(home(r).props.accessibilityHint).toBe('Saves your draft and returns to the home screen.');
    act(() => r.unmount());
  });

  it.each(['Home', 'Home, keeps your draft'])('still answers the action "%s" if it was already on its way', async (name) => {
    const r = render();
    await act(async () => { main(r).props.onAccessibilityAction({ nativeEvent: { actionName: name } }); });
    expect(session.calls).toEqual(['goHome']);
    act(() => r.unmount());
  });
});

describe('nothing starts behind the user', () => {
  const vo = jest.requireMock('../../voice/voiceover');
  const { AppState } = require('react-native');
  let release: () => void;
  let prev: string;
  let real: any;
  beforeEach(() => {
    prev = AppState.currentState;
    AppState.currentState = 'active';
    real = vo.letVoiceOverFinish;
    vo.letVoiceOverFinish = () => new Promise<void>((resolve) => { release = resolve; });
  });
  afterEach(() => { vo.letVoiceOverFinish = real; AppState.currentState = prev; });

  it.each(['Home, keeps your draft', 'Choose voice'])('"%s" while VoiceOver is still reading cancels the automatic start', async (name) => {
    let r!: ReactTestRenderer;
    act(() => { r = TestRenderer.create(React.createElement(MainScreen, { autoStart: true })); });
    await act(async () => { main(r).props.onAccessibilityAction({ nativeEvent: { actionName: name } }); });
    await act(async () => { release(); });
    expect(session.calls).not.toContain('start');
    act(() => r.unmount());
  });

  it('after a recovery choice, it waits for the label and the hint VoiceOver reads, not just the label', async () => {
    const asked: any[] = [];
    vo.letVoiceOverFinish = async (opts: any) => { asked.push(opts); };
    const { AccessibilityInfo } = require('react-native');
    const readScreenReader = AccessibilityInfo.isScreenReaderEnabled;
    AccessibilityInfo.isScreenReaderEnabled = async () => true;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(React.createElement(MainScreen)); });
    setTask({ kind: 'none', unresolvedSend: true });
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress).props.onPress());
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Check sent' && !!n.props.onPress).props.onPress());
    await act(async () => { await new Promise((res) => setTimeout(res, 40)); });
    expect(asked).toHaveLength(1);
    expect(asked[0].spokenLabel).toContain('Swipe up or down for Help');
    expect(asked[0].maxMs).toBe(6000);
    AccessibilityInfo.isScreenReaderEnabled = readScreenReader;
    act(() => r.unmount());
  });

  it('under VoiceOver a recovery choice waits for VoiceOver before Tyto answers', async () => {
    const { AccessibilityInfo } = require('react-native');
    const readScreenReader = AccessibilityInfo.isScreenReaderEnabled;
    AccessibilityInfo.isScreenReaderEnabled = async () => true;
    let r!: ReactTestRenderer;
    await act(async () => { r = TestRenderer.create(React.createElement(MainScreen)); });
    setTask({ kind: 'none', unresolvedSend: true });
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Options' && !!n.props.onPress).props.onPress());
    act(() => r.root.find((n) => n.props.accessibilityLabel === 'Check sent' && !!n.props.onPress).props.onPress());
    await act(async () => { await new Promise((res) => setTimeout(res, 40)); });
    expect(session.calls).not.toContain('perform:check sent');
    await act(async () => { release(); });
    expect(session.calls).toContain('perform:check sent');
    AccessibilityInfo.isScreenReaderEnabled = readScreenReader;
    act(() => r.unmount());
  });
});

describe('largest text sizes', () => {
  it('bounds the lower field and lets it scroll, so it never pushes off screen', () => {
    const r = render();
    const scroller = r.root.findAll((n) => (n.type as any) === 'RCTScrollView')
      .filter((s) => s.findAll((n) => (n.type as any) === 'Text' && n.props.children === 'Tap to start').length);
    expect(scroller).toHaveLength(1);
    act(() => r.unmount());
  });
});
