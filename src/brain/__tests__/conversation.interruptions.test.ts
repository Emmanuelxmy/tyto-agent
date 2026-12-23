import { Conversation, ConversationDeps } from '../conversation';
import type { ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import type { Turn } from '../types';

// What happens to the person when something cuts across the loop.
beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => jest.useRealTimers());
const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

function setup(script: ListenResult[] = [], brain: Partial<ConversationDeps['brain']> = {}, extra: Partial<ConversationDeps> = {}) {
  const spoken: string[] = [];
  const events: string[] = [];
  let finishSpeech: ((o: SpeakOutcome) => void) | null = null;
  let finishListen: ((r: ListenResult) => void) | null = null;
  const hold = { speech: false };
  let onUserSpeech: ((i: { detectedAt: number; preview: string }) => void) | null = null;
  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => {
        spoken.push(text);
        if (!hold.speech) return Promise.resolve('done' as const);
        return new Promise((r) => { finishSpeech = r; });
      },
      stop: () => { finishSpeech?.('stopped'); },
    },
    listener: {
      listen: (mode) => {
        events.push(`listen:${mode}`);
        const next = script.shift();
        if (next) return Promise.resolve(next);
        return new Promise((r) => { finishListen = r; });
      },
      finish: () => finishListen?.({ kind: 'silence' }),
      cancel: () => finishListen?.({ kind: 'cancelled' }),
    },
    cues: { listening: async () => {}, thinking: () => {}, ended: async () => { events.push('end-chime'); }, tap: () => {} },
    brain: {
      opener: () => ({ say: '' }),
      handle: async (text): Promise<Turn> => ({ say: `You said ${text}.` }),
      onSilence: (): Turn => ({ say: "I'll pause here for now.", then: 'pause' }),
      hints: () => [],
      ...brain,
    },
    keepAwake: { on: () => {}, off: () => {} },
    ...extra,
  };
  return {
    convo: new Conversation(deps), spoken, events, hold, deps,
    bargeIn: () => {
      deps.listener.startBargeIn = (o) => { onUserSpeech = o.onUserSpeech; return true; };
      deps.listener.promoteBargeInToListen = async () => { events.push('promoted'); return { kind: 'heard', text: 'wait I am here' }; };
      deps.bargeInEnabled = () => true;
    },
    speakOver: () => onUserSpeech?.({ detectedAt: Date.now(), preview: 'wait' }),
  };
}
const heard = (text: string): ListenResult => ({ kind: 'heard', text });

describe('a line that says Tyto is pausing', () => {
  it('a tap over it means "let me talk": the microphone opens', async () => {
    const t = setup([{ kind: 'silence' }]);
    t.hold.speech = true;
    t.convo.tap();
    await tick();
    expect(t.convo.state.get().phase).toBe('speaking');
    await tick(1000);
    t.convo.tap();
    await tick();
    expect(t.convo.state.get().phase).toBe('listening');
  });

  it('talking over it keeps their words', async () => {
    const t = setup([{ kind: 'silence' }]);
    t.bargeIn();
    t.hold.speech = true;
    t.convo.tap();
    await tick();
    expect(t.spoken).toEqual(["I'll pause here for now."]);
    t.speakOver();
    await tick();
    expect(t.events).toContain('promoted');
  });

  it('is still obeyed when nobody cuts it off', async () => {
    const t = setup([{ kind: 'silence' }]);
    t.convo.tap();
    await tick();
    expect(t.convo.active).toBe(false);
    expect(t.convo.state.get().paused).toBe(true);
  });

  it('a tap over a goodbye with something still to do does not reopen', async () => {
    const after = jest.fn();
    const t = setup([], { opener: () => ({ say: 'Signing out.', then: 'end', after }) });
    t.hold.speech = true;
    t.convo.tap();
    await tick();
    await tick(1000);
    t.convo.tap();
    await tick();
    expect(after).toHaveBeenCalled();
    expect(t.convo.active).toBe(false);
  });
});

describe('microphone trouble', () => {
  const route: ListenResult = { kind: 'error', reason: 'audio_route' };

  it('AirPods dropping: says so and listens again by itself, once', async () => {
    const t = setup([route]);
    t.convo.tap();
    await tick();
    expect(t.spoken).toEqual(['The audio changed, so I may have missed you. Go ahead.']);
    expect(t.convo.state.get().phase).toBe('listening');
  });

  it('a draft ready to send must be heard again after the audio changed', async () => {
    const onSessionEnd = jest.fn();
    const t = setup([route], {
      onSessionEnd,
      view: () => ({ kind: 'draft', unresolvedSend: false, draft: { stage: 'ready' } }) as never,
    });
    t.convo.tap();
    await tick();
    expect(onSessionEnd).toHaveBeenCalledTimes(1);
  });

  it('a second change keeps the place and gives the gesture that is true for them', async () => {
    for (const [voiceOver, gesture] of [[true, 'Double-tap'], [false, 'Tap']] as const) {
      const t = setup([route, route], {}, { isVoiceOverRunning: () => voiceOver });
      t.convo.tap();
      await tick();
      expect(t.spoken[1]).toBe(`The audio changed again. ${gesture} to try again.`);
      expect(t.convo.state.get().paused).toBe(true);
    }
  });

  it.each(['network', 'unavailable', 'other'] as const)('%s trouble keeps the place for next time', async (reason) => {
    const t = setup([{ kind: 'error', reason }, { kind: 'error', reason }]);
    t.convo.tap();
    await tick();
    expect(t.convo.state.get().paused).toBe(true);
  });
});

describe('something breaks inside', () => {
  it('a failure keeps the place and names the gesture that is true for them', async () => {
    const t = setup([heard('reply')], { handle: async () => { throw new Error('boom'); } }, { isVoiceOverRunning: () => true });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    t.convo.tap();
    await tick();
    expect(t.spoken).toEqual(['Sorry, something went wrong on my end. Double-tap to try again.']);
    expect(t.convo.state.get().paused).toBe(true);
  });

  it('a crash in the loop itself is not silent', async () => {
    const t = setup([], {}, {});
    t.deps.listener.listen = () => Promise.reject(new Error('boom'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    t.convo.tap();
    await tick();
    expect(t.events).toContain('end-chime');
    expect(t.convo.state.get().paused).toBe(true);
    warn.mockRestore();
  });
});

describe('a long wait', () => {
  const never = () => new Promise<Turn>(() => {});

  it('speaks at 5 and at 15 seconds, then leaves them in peace', async () => {
    const t = setup([heard('check my email')], { handle: never });
    t.convo.tap();
    await tick(4900);
    expect(t.spoken).toEqual([]);
    await tick(200);
    expect(t.spoken).toEqual(['Still working on it.']);
    await tick(10_000);
    expect(t.spoken[1]).toBe('Still working. Tap to stop waiting.');
    await tick(60_000);
    expect(t.spoken).toHaveLength(2);
  });

  it('under VoiceOver names the double-tap', async () => {
    const t = setup([heard('check my email')], { handle: never }, { isVoiceOverRunning: () => true });
    t.convo.tap();
    await tick(15_100);
    expect(t.spoken[1]).toBe('Still working. Double-tap to stop waiting.');
  });

  it('a slow send never offers to stop', async () => {
    const t = setup([heard('send')], {
      handle: never,
      view: () => ({ kind: 'draft', unresolvedSend: false, draft: { stage: 'sending' } }) as never,
    });
    t.convo.tap();
    await tick(21_000);
    expect(t.spoken).toEqual(['Still sending.', "Still sending. I'll tell you what Gmail says."]);
  });
});

describe('what was heard', () => {
  it('tells the brain once for every line, spoken through or cut off', async () => {
    const onSpoken = jest.fn();
    const t = setup([heard('check my email')], { opener: () => ({ say: 'Hi.' }), onSpoken });
    t.convo.tap();
    await tick();
    expect(onSpoken.mock.calls).toEqual([['done'], ['done']]);
    t.convo.pause({ quiet: true });
    expect(onSpoken).toHaveBeenCalledTimes(2);

    onSpoken.mockClear();
    t.hold.speech = true;
    await tick(1000);
    t.convo.tap();
    await tick();
    t.convo.pause({ quiet: true });
    await tick();
    expect(onSpoken.mock.calls).toEqual([['cancelled']]);
  });
});

describe("the loop's own lines", () => {
  const own = async (script: ListenResult[], brain: Partial<ConversationDeps['brain']> = {}, ms = 0) => {
    const onOwnLine = jest.fn();
    const t = setup(script, { onOwnLine, ...brain });
    t.convo.tap();
    await tick(ms);
    return { said: onOwnLine.mock.calls.map(([line]) => line), spoken: t.spoken };
  };

  it.each([
    ['microphone trouble', [{ kind: 'error', reason: 'network' }]],
    ['audio changing', [{ kind: 'error', reason: 'audio_route' }]],
    ['half a command', [{ kind: 'heard', text: 'archive it', lostStart: true }]],
  ] as [string, ListenResult[]][])('are told to the brain: %s', async (_name, script) => {
    const r = await own(script);
    expect(r.said).toEqual(r.spoken);
    expect(r.said).toHaveLength(1);
  });

  it('includes the waiting lines, but not what the brain wrote', async () => {
    const slow = await own([heard('check my email')], { handle: () => new Promise<Turn>(() => {}) }, 16_000);
    expect(slow.said).toEqual(['Still working on it.', 'Still working. Tap to stop waiting.']);
    const usual = await own([heard('check my email')]);
    expect(usual.spoken).toHaveLength(1);
    expect(usual.said).toEqual([]);
  });
});

it('a tap while an email is sending is felt, and changes nothing', async () => {
  const tap = jest.fn();
  const t = setup([heard('send')], {
    handle: () => new Promise<Turn>(() => {}),
    view: () => ({ kind: 'draft', unresolvedSend: false, draft: { stage: 'sending' } }) as never,
  });
  t.deps.cues.tap = tap;
  t.convo.tap();
  await tick(1000);
  t.convo.tap();
  expect(tap).toHaveBeenCalledTimes(2);
  expect(t.convo.state.get().phase).toBe('thinking');
});
