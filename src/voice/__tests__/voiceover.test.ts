import { AccessibilityInfo } from 'react-native';
import { letVoiceOverFinish } from '../voiceover';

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
});
