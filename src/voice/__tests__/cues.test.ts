const created: { source: unknown; options: any }[] = [];
const impacts: string[] = [];
const notifications: string[] = [];

const played: unknown[] = [];
// The optional Core Haptics module. null is a build without it.
let mockNative: any = null;
jest.mock('../nativeHaptics', () => ({ getNativeHaptics: () => mockNative }));
jest.mock('expo-audio', () => ({
  createAudioPlayer: (source: unknown, options: unknown) => {
    created.push({ source, options });
    return { seekTo: async () => {}, play: () => { played.push(source); }, volume: 1 };
  },
  setAudioModeAsync: async () => {},
}));
jest.mock('expo-haptics', () => ({
  impactAsync: async (style: string) => { impacts.push(style); },
  selectionAsync: async () => {},
  notificationAsync: async (type: string) => { notifications.push(type); },
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
}));

import { cues, setCueSettings } from '../cues';

beforeEach(() => {
  impacts.length = 0;
  notifications.length = 0;
  played.length = 0;
  mockNative = null;
  setCueSettings({ sound: true, haptics: true, processingSound: false });
});

afterEach(() => {
  cues.sendCancel();
  jest.useRealTimers();
});

// expo-audio deactivates the audio session ~100ms after a sound finishes.
// The listening chime is followed straight away by the recognizer starting
// the mic; a deactivation landing mid-start makes AVAudioEngine throw
// "Input HW format is invalid", which crashes the app.
test('the listening chime keeps the audio session active for the recognizer', async () => {
  await cues.listening();
  expect(created).toHaveLength(1);
  expect(created[0].options?.keepAudioSessionActive).toBe(true);
  expect(impacts).toEqual(['light']);
});

test('the end chime lets the session go so other audio is unducked', async () => {
  await cues.ended();
  expect(created[1].options?.keepAudioSessionActive).toBeFalsy();
});

test('thinking() plays the listen-stop cue while keeping the audio session active', () => {
  const before = created.length;
  cues.thinking();
  expect(impacts).toEqual(['soft']);
  expect(created.length).toBe(before + 1);
  expect(created[created.length - 1].options?.keepAudioSessionActive).toBe(true);
});

test('working() is silent by default and plays only when processingSound is enabled', () => {
  const before = created.length;
  cues.working();
  expect(created.length).toBe(before);

  setCueSettings({ processingSound: true });
  cues.working();
  expect(created.length).toBe(before); // reuses the already-created keep-session stop player
});

// Few and distinct: each moment is exactly one call, at once and with no tail.
const felt = (fn: () => void) => {
  jest.useFakeTimers();
  impacts.length = 0;
  notifications.length = 0;
  fn();
  jest.advanceTimersByTime(2000);
  jest.useRealTimers();
  return [...impacts, ...notifications];
};

test('a send is one beat out, at most one while waiting, one answer', () => {
  expect(felt(() => cues.sendBegin())).toEqual(['medium']);
  expect(felt(() => cues.sendPulse())).toEqual(['soft']);
  expect(felt(() => cues.success())).toEqual(['success']);
});

test('sent, not sent and not sure are three different patterns', () => {
  expect(felt(() => cues.success())).toEqual(['success']);
  expect(felt(() => cues.attention('rejected'))).toEqual(['error']);
  expect(felt(() => cues.attention('unknown'))).toEqual(['warning']);
  // Until told which, never claim it failed.
  expect(felt(() => cues.attention())).toEqual(['warning']);
});

test('Home is a single knock', () => {
  expect(felt(() => cues.home())).toEqual(['rigid']);
});

// ── Core Haptics ──────────────────────────────────────────────────────────

type Beat = { kind: string; time: number; intensity: number; sharpness: number };

function fakeNative(over: Record<string, unknown> = {}) {
  const log: string[] = [];
  const patterns: Beat[][] = [];
  const native = {
    log,
    patterns,
    isSupported: () => true,
    enableHapticsDuringRecording: () => { log.push('allow'); return true; },
    playPattern: (events: Beat[]) => { log.push('play'); patterns.push(events); return Promise.resolve(true); },
    cancel: () => { log.push('cancel'); },
    ...over,
  };
  mockNative = native;
  return native;
}

const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const fallbackFelt = () => [...impacts, ...notifications];

const EVERY_CUE: [string, () => unknown][] = [
  ['ready', () => cues.ready()],
  ['interruptListen', () => cues.interruptListen()],
  ['listening stopped', () => cues.thinking()],
  ['ended', () => cues.ended()],
  ['home', () => cues.home()],
  ['tap', () => cues.tap()],
  ['sendBegin', () => cues.sendBegin()],
  ['sendPulse', () => cues.sendPulse()],
  ['success', () => cues.success()],
  ['rejected', () => cues.attention('rejected')],
  ['unknown', () => cues.attention('unknown')],
];

test.each(EVERY_CUE)('%s: one Core Haptics pattern, and no second tap', async (_name, cue) => {
  const native = fakeNative();
  cue();
  await tick();
  expect(native.patterns).toHaveLength(1);
  expect(fallbackFelt()).toEqual([]);
});

test('an iPhone without Core Haptics gets the ordinary tap, allowed while the mic records', async () => {
  const native = fakeNative({ isSupported: () => false });
  cues.ready();
  await tick();
  expect(native.log).toEqual(['allow']);
  expect(impacts).toEqual(['light']);
});

const pattern = (cue: () => unknown) => {
  const native = fakeNative();
  cue();
  return native.patterns[0];
};

test('the everyday cues are a single tap each', () => {
  for (const [name, cue] of EVERY_CUE.slice(0, 8)) {
    expect([name, pattern(cue).length]).toEqual([name, 1]);
  }
});

test('sent, not sent and not sure can be told apart by counting', () => {
  const sent = pattern(() => cues.success());
  const rejected = pattern(() => cues.attention('rejected'));
  const unknown = pattern(() => cues.attention('unknown'));
  expect(new Set([sent.length, rejected.length, unknown.length]).size).toBe(3);
  // Not sent is also the longest, so it can't pass for the quick "sent".
  const length = (p: Beat[]) => p[p.length - 1].time;
  expect(length(rejected)).toBeGreaterThan(length(sent) * 2);
  expect(pattern(() => cues.attention())).toEqual(unknown);
});

test('haptics off: nothing at all, native or fallback', async () => {
  const native = fakeNative();
  setCueSettings({ haptics: false });
  native.log.length = 0;
  for (const [, cue] of EVERY_CUE) cue();
  await tick();
  expect(native.patterns).toEqual([]);
  mockNative = null;
  for (const [, cue] of EVERY_CUE) cue();
  await tick();
  expect(fallbackFelt()).toEqual([]);
});

test.each<[string, Record<string, unknown>]>([
  ['says it could not play', { playPattern: () => Promise.resolve(false) }],
  ['rejects', { playPattern: () => Promise.reject(new Error('engine')) }],
  ['throws', { playPattern: () => { throw new Error('engine'); } }],
  ['has no hardware', { isSupported: () => false }],
  ['throws when asked about hardware', { isSupported: () => { throw new Error('no'); } }],
  ['cannot set the recording flag', { isSupported: () => false, enableHapticsDuringRecording: () => { throw new Error('no'); } }],
])('a module that %s still leaves them the ordinary tap', async (_name, over) => {
  fakeNative(over);
  expect(() => cues.home()).not.toThrow();
  await tick();
  expect(impacts).toEqual(['rigid']);
});

function failingLater() {
  const fail: (() => void)[] = [];
  fakeNative({ playPattern: () => new Promise<boolean>((resolve) => { fail.push(() => resolve(false)); }) });
  return fail;
}

test.each([
  ['a newer cue', () => cues.success(), ['success']],
  ['cancel', () => cues.sendCancel(), []],
  ['turning haptics off', () => setCueSettings({ haptics: false }), []],
])('a late failure after %s does not tap', async (_name, next, felt) => {
  const fail = failingLater();
  cues.sendBegin();
  next();
  fail[0]();
  if (fail[1]) fail[1]();
  await tick();
  expect(fallbackFelt()).toEqual(felt);
});

test.each([
  ['cancel', () => cues.sendCancel()],
  ['pause', () => cues.ended()],
  ['home', () => cues.home()],
  ['turning haptics off', () => setCueSettings({ haptics: false })],
])('%s stops a pattern that is still playing, before anything new', async (_name, stop) => {
  const native = fakeNative();
  cues.attention('rejected');
  native.log.length = 0;
  stop();
  await tick();
  expect(native.log[0] === 'cancel' || (native.log[0] === 'allow' && native.log[1] === 'cancel')).toBe(true);
});

test('cueing never waits on the module', async () => {
  fakeNative({ playPattern: () => new Promise<boolean>(() => {}) });
  expect(cues.ready()).toBeUndefined();
  expect(cues.thinking()).toBeUndefined();
  await tick();
  expect(played).toHaveLength(2);
});

test('the listen-stop chime is still immediate, haptics on or off', async () => {
  fakeNative();
  cues.thinking();
  await tick();
  expect(played).toHaveLength(1);
  setCueSettings({ haptics: false });
  cues.thinking();
  await tick();
  expect(played).toHaveLength(2);
});

// ── The sample in Settings ────────────────────────────────────────────────

const runSample = async (after?: Promise<unknown>) => {
  jest.useFakeTimers();
  cues.sample(after);
  await tick();
};
const pass = async (ms: number) => { await jest.advanceTimersByTimeAsync(ms); };

test('the sample is ready, then sent, then not sent, well apart, with no sound', async () => {
  await runSample();
  const at: [number, string][] = [];
  for (let t = 100; t <= 8000; t += 100) {
    await pass(100);
    const felt = fallbackFelt();
    while (at.length < felt.length) at.push([t, [...impacts, ...notifications][at.length]]);
  }
  expect(at.map((x) => x[1])).toEqual(['light', 'success', 'error']);
  expect(at[1][0] - at[0][0]).toBeGreaterThanOrEqual(1200);
  expect(at[2][0] - at[1][0]).toBeGreaterThanOrEqual(1200);
  expect(played).toEqual([]);
});

test('the sample waits until the words have been said', async () => {
  let said!: () => void;
  await runSample(new Promise<void>((resolve) => { said = resolve; }));
  await pass(5000);
  expect(fallbackFelt()).toEqual([]);
  said();
  await pass(8000);
  expect(fallbackFelt()).toHaveLength(3);
});

test.each([
  ['stopping it', () => cues.stopSample(), 0],
  ['cancel', () => cues.sendCancel(), 0],
  ['home', () => cues.home(), 1],
  ['the mic opening', () => cues.ready(), 1],
  ['turning haptics off', () => setCueSettings({ haptics: false }), 0],
])('%s ends a running sample', async (_name, stop, own) => {
  await runSample();
  await pass(1000);
  expect(fallbackFelt()).toEqual(['light']);
  stop();
  await pass(10000);
  expect(fallbackFelt()).toHaveLength(1 + own);
});

test('pressing again starts over instead of overlapping', async () => {
  await runSample();
  await pass(1000);
  cues.sample();
  await pass(10000);
  expect([...impacts]).toEqual(['light', 'light']);
  expect(notifications).toEqual(['success', 'error']);
});
