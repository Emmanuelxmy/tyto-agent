// Which touch, word or callback belongs to which turn. Each case here is a way
// a person could tap or talk and have it lost, doubled, or given to the wrong turn.
import { Conversation, ConversationDeps } from '../conversation';
import type { ListenResult } from '../../voice/listener';
import type { SpeakOutcome } from '../../voice/speaker';
import type { Turn } from '../types';

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const gate = <T = void>() => {
  let open!: (v: T) => void;
  const wait = new Promise<T>((r) => { open = r; });
  return { wait, open };
};

function rig(over: { brain?: Partial<ConversationDeps['brain']>; deps?: Partial<ConversationDeps> } = {}) {
  const spoken: string[] = [];
  const events: string[] = [];
  const partials: string[] = [];
  const homes: string[] = [];
  let speaking: ((o: SpeakOutcome) => void) | null = null;
  let listening: ((r: ListenResult) => void) | null = null;
  const live = { partial: '' };
  const deps: ConversationDeps = {
    speaker: {
      speak: (text) => { spoken.push(text); events.push(`say:${text}`); return new Promise((r) => { speaking = r; }); },
      stop: () => { events.push('hush'); const s = speaking; speaking = null; s?.('stopped'); },
    },
    listener: {
      listen: (mode) => { events.push(`listen:${mode}`); return new Promise((r) => { listening = r; }); },
      finish: () => { events.push('finish'); const l = listening; listening = null; l?.({ kind: 'silence' }); },
      cancel: () => { events.push('cancel'); const l = listening; listening = null; l?.({ kind: 'cancelled' }); },
      partial: () => live.partial,
    },
    cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
    brain: {
      opener: () => ({ say: '' }),
      handle: async (text): Promise<Turn> => ({ say: `You said ${text}.` }),
      onSilence: () => ({ say: '', then: 'pause' }),
      hints: () => [],
      onPartial: (t) => { partials.push(t); },
      goHome: async (p) => { homes.push(p ?? ''); return { draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' }; },
      ...over.brain,
    },
    keepAwake: { on() {}, off() {} },
    ...over.deps,
  };
  return {
    convo: new Conversation(deps), spoken, events, partials, homes, live,
    hear: (text: string) => { const l = listening; listening = null; l?.({ kind: 'heard', text }); },
    finishSpeech: (o: SpeakOutcome = 'done') => { const s = speaking; speaking = null; s?.(o); },
  };
}

describe('turn ownership', () => {
  it('stops the Home announcement before opening the mic, so Tyto never hears itself', async () => {
    const r = rig();
    const home = r.convo.goHome();
    await flush();
    expect(r.spoken).toEqual(['Home. Draft saved.']);
    r.events.length = 0;
    r.convo.tap();
    await flush();
    expect(r.events.indexOf('hush')).toBeGreaterThanOrEqual(0);
    expect(r.events.indexOf('hush')).toBeLessThan(r.events.indexOf('listen:command'));
    await home;
  });

  it('leaving the app during the Home announcement silences it', async () => {
    const r = rig();
    void r.convo.goHome();
    await flush();
    r.events.length = 0;
    expect(r.convo.pause({ quiet: true })).toBe(false);
    expect(r.events).toContain('hush');
  });

  it('a tap while Home is still saving the draft starts a new turn instead of vanishing', async () => {
    const saving = gate<{ draftSaved: boolean; sendingInFlight: boolean; say: string }>();
    const r = rig({ brain: { goHome: () => saving.wait } });
    r.convo.tap();
    await flush();
    expect(r.convo.state.get().phase).toBe('listening');
    const home = r.convo.goHome();
    expect(r.convo.state.get().phase).toBe('idle');
    r.convo.tap();
    await flush();
    expect(r.convo.state.get().phase).toBe('listening');
    saving.open({ draftSaved: true, sendingInFlight: false, say: 'Home. Draft saved.' });
    await home;
    // The late Home announcement does not talk into the new turn's open mic.
    expect(r.spoken).toEqual([]);
  });

  it('Home while the draft is being written does not hold the same words twice', async () => {
    const thinking = gate<Turn>();
    const r = rig({ brain: { opener: () => ({ say: '', listen: 'dictation' }), handle: () => thinking.wait } });
    r.convo.tap();
    await flush();
    r.live.partial = 'four works for me';
    r.hear('four works for me');
    await flush();
    expect(r.convo.state.get().phase).toBe('thinking');
    void r.convo.goHome();
    await flush();
    expect(r.homes).toEqual(['']);
  });

  it('Home in the middle of dictation keeps the words spoken so far', async () => {
    const r = rig({ brain: { opener: () => ({ say: '', listen: 'dictation' }) } });
    r.convo.tap();
    await flush();
    r.live.partial = 'four works for';
    void r.convo.goHome();
    await flush();
    expect(r.homes).toEqual(['four works for']);
  });

  it('a tap in the gap before an answer is spoken skips the answer and listens', async () => {
    const quiet = gate();
    let first = true;
    const r = rig();
    // VoiceOver is still talking, so Tyto is waiting its turn.
    (r.convo as any).deps.cues.beforeSpeak = () => (first ? (first = false, quiet.wait) : Promise.resolve());
    r.convo.tap();
    await flush();
    r.hear('what is new');
    await flush();
    r.convo.tap();
    quiet.open();
    await flush();
    expect(r.spoken).toEqual([]);
    expect(r.convo.state.get().phase).toBe('listening');
  });

  it('an answer skipped that way never counts as having been heard', async () => {
    const quiet = gate();
    const outcomes: SpeakOutcome[] = [];
    const r = rig({ brain: { handle: async () => ({ say: 'To Alex. Four works.', onSpoken: (o) => { outcomes.push(o); } }) } });
    (r.convo as any).deps.cues.beforeSpeak = () => quiet.wait;
    r.convo.tap();
    await flush();
    r.hear('reply four works');
    await flush();
    r.convo.tap();
    quiet.open();
    await flush();
    expect(outcomes).toEqual(['failed']);
  });

  it('a tap just before the mic opens means "not now", and later taps still work', async () => {
    const vo = gate<boolean>();
    let calls = 0;
    const r = rig({ deps: { isVoiceOverRunning: () => (++calls === 1 ? vo.wait : false) } });
    r.convo.tap();
    await flush();
    expect(r.convo.state.get().phase).toBe('listening');
    r.convo.tap();
    vo.open(false);
    await flush();
    expect(r.events).not.toContain('listen:command');
    expect(r.convo.state.get()).toMatchObject({ phase: 'idle', paused: true });
    r.convo.tap();
    await flush();
    expect(r.events).toContain('listen:command');
  });

  it('says something and stops when the brain itself fails, instead of going silent', async () => {
    const r = rig({ brain: { handle: async () => { throw new Error('boom'); } } });
    r.convo.tap();
    await flush();
    r.hear('what is new');
    await flush();
    expect(r.spoken[0]).toMatch(/something went wrong/i);
    r.finishSpeech();
    await flush();
    expect(r.convo.active).toBe(false);
  });
});
