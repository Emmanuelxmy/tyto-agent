import { AccessibilityInfo } from 'react-native';
import { announceForVoiceOver, letVoiceOverFinish, waitForVoiceOverSilence } from '../voiceover';

const voiceOver = (answer: Promise<boolean>) =>
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockReturnValue(answer);

async function finishedAfter(ms: number): Promise<boolean> {
  let finished = false;
  letVoiceOverFinish().then(() => { finished = true; });
  await jest.advanceTimersByTimeAsync(ms);
  return finished;
}

describe('letting VoiceOver finish before Tyto talks', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('adds no pause when VoiceOver is off', async () => {
    voiceOver(Promise.resolve(false));
    expect(await finishedAfter(0)).toBe(true);
  });

  it('pauses briefly when VoiceOver is on', async () => {
    voiceOver(Promise.resolve(true));
    expect(await finishedAfter(500)).toBe(false);
    expect(await finishedAfter(1500)).toBe(true);
  });

  it('still lets Tyto talk if iOS never answers', async () => {
    voiceOver(new Promise(() => {}));
    expect(await finishedAfter(1500)).toBe(true);
  });

  it('still lets Tyto talk if asking fails', async () => {
    voiceOver(Promise.reject(new Error('no')));
    expect(await finishedAfter(1500)).toBe(true);
  });

  it('adapts the pause for longer labels to accommodate slower VoiceOver speeds', async () => {
    voiceOver(Promise.resolve(true));
    let done = false;
    letVoiceOverFinish({
      spokenLabel: 'Tyto. Tap to talk. Double-tap to start talking, interrupt Tyto, or finish speaking.',
    }).then(() => { done = true; });
    await jest.advanceTimersByTimeAsync(1500);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(2600);
    expect(done).toBe(true);
  });

  it('resolves promptly when iOS emits announcementFinished for faster VoiceOver speeds', async () => {
    voiceOver(Promise.resolve(true));
    const handlers: (() => void)[] = [];
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((event: any, fn: any) => {
      if (event === 'announcementFinished') handlers.push(fn);
      return { remove: jest.fn() } as any;
    });

    let done = false;
    letVoiceOverFinish({
      spokenLabel: 'Very long accessibility announcement that would normally wait several seconds.',
      waitForAnnouncement: true,
    }).then(() => { done = true; });

    await jest.advanceTimersByTimeAsync(200);
    expect(done).toBe(false);
    handlers.forEach((fn) => fn());
    await jest.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
  });

  it('waits for an active VoiceOver announcement before allowing mic activation', async () => {
    voiceOver(Promise.resolve(true));
    const handlers: (() => void)[] = [];
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((event: any, fn: any) => {
      if (event === 'announcementFinished') handlers.push(fn);
      return { remove: jest.fn() } as any;
    });
    jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});

    const announcing = announceForVoiceOver('Welcome to Tyto.');
    await jest.advanceTimersByTimeAsync(50);

    let micReady = false;
    waitForVoiceOverSilence().then(() => { micReady = true; });
    await jest.advanceTimersByTimeAsync(300);
    expect(micReady).toBe(false);

    handlers.forEach((fn) => fn());
    await announcing;
    await jest.advanceTimersByTimeAsync(10);
    expect(micReady).toBe(true);
  });
});
