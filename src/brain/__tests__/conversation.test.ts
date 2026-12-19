import { Conversation, ConversationDeps } from '../conversation';
import type { ListenResult } from '../../voice/listener';
import type { Turn } from '../types';

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(script: ListenResult[], brain: Partial<ConversationDeps['brain']> = {}) {
  const spoken: string[] = [];
  const events: string[] = [];
  let resolveSpeech: ((o: 'done' | 'stopped') => void) | null = null;
  let resolveListen: ((r: ListenResult) => void) | null = null;
  let holdSpeech = false;
  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => {
        spoken.push(text);
        if (!holdSpeech) return Promise.resolve('done');
        return new Promise((r) => { resolveSpeech = r; });
      },
      stop: () => { events.push('stop-speech'); resolveSpeech?.('stopped'); },
    },
    listener: {
      listen: () => {
        events.push('listen');
        const next = script.shift();
        if (next) return Promise.resolve(next);
        return new Promise((r) => { resolveListen = r; });
      },
      finish: () => { events.push('finish'); resolveListen?.({ kind: 'silence' }); },
      cancel: () => { events.push('cancel'); resolveListen?.({ kind: 'cancelled' }); },
    },
    cues: {
      listening: async () => { events.push('chime'); },
      thinking: () => {},
      ended: async () => { events.push('end-chime'); },
      tap: () => {},
    },
    brain: {
      opener: () => ({ say: 'Hi.' }),
      handle: async (text: string): Promise<Turn> => (text === 'bye' ? { say: 'Talk soon.', then: 'end' } : { say: `You said ${text}.` }),
      onSilence: (n: number): Turn => (n >= 2 ? { say: 'Stopping.', then: 'end' } : { say: 'Still there?' }),
      hints: () => [],
      ...brain,
    },
    keepAwake: { on: () => events.push('awake-on'), off: () => events.push('awake-off') },
  };
  return { convo: new Conversation(deps), spoken, events, hold: () => { holdSpeech = true; }, release: (o: 'done' | 'stopped' = 'done') => resolveSpeech?.(o) };
}

describe('Conversation', () => {
  it('runs speak → listen → respond until goodbye', async () => {
    const { convo, spoken, events } = setup([{ kind: 'heard', text: 'check my email' }, { kind: 'heard', text: 'bye' }]);
    convo.tap();
    await flush(); await flush(); await flush();
    expect(spoken).toEqual(['Hi.', 'You said check my email.', 'Talk soon.']);
    expect(convo.state.get().phase).toBe('idle');
    expect(events).toEqual(['awake-on', 'chime', 'listen', 'chime', 'listen', 'awake-off', 'end-chime']);
  });

  it('gives up gently after two silences', async () => {
    const { convo, spoken } = setup([{ kind: 'silence' }, { kind: 'silence' }]);
    convo.tap();
    await flush(); await flush();
    expect(spoken).toEqual(['Hi.', 'Still there?', 'Stopping.']);
    expect(convo.active).toBe(false);
  });

  it('a tap while speaking cuts Tyto off and listens', async () => {
    const { convo, events, hold } = setup([]);
    hold();
    convo.tap();
    await flush();
    expect(convo.state.get().phase).toBe('speaking');
    convo.tap();
    await flush(); await flush();
    expect(events).toContain('stop-speech');
    expect(convo.state.get().phase).toBe('listening');
  });

  it('a tap while listening with nothing said ends the conversation', async () => {
    const { convo, events } = setup([]);
    convo.tap();
    await flush(); await flush();
    expect(convo.state.get().phase).toBe('listening');
    convo.tap();
    await flush(); await flush();
    expect(events).toContain('finish');
    expect(convo.active).toBe(false);
    expect(events[events.length - 1]).toBe('end-chime');
  });

  it('end() stops everything immediately and quietly', async () => {
    const { convo, events, spoken } = setup([]);
    convo.tap();
    await flush(); await flush();
    convo.end();
    await flush();
    expect(convo.active).toBe(false);
    expect(convo.state.get().phase).toBe('idle');
    expect(events).toContain('cancel');
    expect(events).not.toContain('end-chime');
    expect(spoken).toEqual(['Hi.']);
  });

  it('runs side effects after the line is spoken', async () => {
    const order: string[] = [];
    const { convo } = setup([{ kind: 'heard', text: 'sign out' }], {
      handle: async () => ({ say: 'Signing out.', then: 'end', after: () => { order.push('after'); } }),
    });
    convo.tap();
    await flush(); await flush(); await flush();
    expect(order).toEqual(['after']);
    expect(convo.active).toBe(false);
  });

  it('carries on without listening when the brain has more to read', async () => {
    const { convo, spoken, events } = setup([], {
      opener: () => ({ say: 'One.', next: async () => ({ say: 'Two.', next: async () => ({ say: 'Three.' }) }) }),
    });
    convo.tap();
    await flush(); await flush(); await flush();
    expect(spoken).toEqual(['One.', 'Two.', 'Three.']);
    expect(events.filter((e) => e === 'listen')).toHaveLength(1);
  });

  it('a tap stops continuous reading, tells the brain where, and listens', async () => {
    const interrupted = jest.fn();
    const next = jest.fn();
    const { convo, hold } = setup([], { opener: () => ({ say: 'One.', next }), interrupted });
    hold();
    convo.tap();
    await flush();
    convo.tap();
    await flush(); await flush();
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(convo.state.get().phase).toBe('listening');
  });

  it('a tap while the next email is loading is not lost', async () => {
    let load: () => void = () => {};
    let wantedAtEnd = true;
    const { convo, spoken } = setup([], {
      opener: () => ({
        say: 'One.',
        next: async (wanted) => {
          await new Promise<void>((r) => { load = r; });
          wantedAtEnd = wanted();
          return wantedAtEnd ? { say: 'Two.' } : null;
        },
      }),
    });
    convo.tap();
    await flush(); await flush();
    convo.tap();
    load();
    await flush(); await flush();
    expect(wantedAtEnd).toBe(false);
    expect(spoken).toEqual(['One.']);
    expect(convo.state.get().phase).toBe('listening');
  });

  it('remembers the place when the app goes to the background', async () => {
    const interrupted = jest.fn();
    const { convo, hold } = setup([], { interrupted });
    hold();
    convo.tap();
    await flush();
    convo.end();
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(convo.state.get().phase).toBe('idle');
  });

  it('speaks a fix-it message on microphone errors and ends', async () => {
    const { convo, spoken } = setup([{ kind: 'error', reason: 'permission' }]);
    convo.tap();
    await flush(); await flush();
    expect(spoken[1]).toMatch(/turn on Microphone and Speech Recognition/);
    expect(convo.active).toBe(false);
  });

  it('reopens the mic once by itself after a microphone hiccup', async () => {
    const { convo, spoken } = setup([{ kind: 'error', reason: 'other' }, { kind: 'heard', text: 'bye' }]);
    convo.tap();
    await flush(); await flush(); await flush();
    expect(spoken).toEqual(['Hi.', 'Talk soon.']);
  });

  it('says so when the microphone keeps failing', async () => {
    const { convo, spoken } = setup([{ kind: 'error', reason: 'other' }, { kind: 'error', reason: 'other' }]);
    convo.tap();
    await flush(); await flush(); await flush();
    expect(spoken[1]).toMatch(/Something went wrong with the microphone/);
    expect(convo.active).toBe(false);
  });
});
