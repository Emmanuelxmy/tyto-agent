import { AccessibilityInfo } from 'react-native';
import { _resetVoiceOverForTest, announceForVoiceOver, letVoiceOverFinish, waitForVoiceOverSilence } from '../voiceover';

let finishedHandlers: ((e?: any) => void)[];
beforeEach(() => {
  jest.useFakeTimers();
  _resetVoiceOverForTest();
  finishedHandlers = [];
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((event: any, fn: any) => {
    if (event === 'announcementFinished') finishedHandlers.push(fn);
    return { remove: () => { finishedHandlers = finishedHandlers.filter((h) => h !== fn); } } as any;
  });
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const answersAfter = (ms: number, on = true) =>
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockImplementation(() => new Promise((r) => setTimeout(() => r(on), ms)));
const finished = (announcement: string) => [...finishedHandlers].forEach((fn) => fn({ announcement, success: true }));
const track = (p: Promise<void>) => {
  const t = { done: false };
  p.then(() => { t.done = true; });
  return t;
};

it('waits for an announcement still being asked about, not only one already sent', async () => {
  answersAfter(100);
  announceForVoiceOver('Paused');
  const wait = track(waitForVoiceOverSilence());
  await jest.advanceTimersByTimeAsync(400);
  expect(wait.done).toBe(false);
  finished('Paused');
  await jest.advanceTimersByTimeAsync(10);
  expect(wait.done).toBe(true);
});

it('does not treat some other announcement ending as this one ending', async () => {
  answersAfter(0);
  announceForVoiceOver('Your email is still sending.');
  await jest.advanceTimersByTimeAsync(10);
  const wait = track(waitForVoiceOverSilence());
  finished('Paused');
  await jest.advanceTimersByTimeAsync(300);
  expect(wait.done).toBe(false);
  finished('Your email is still sending.');
  await jest.advanceTimersByTimeAsync(10);
  expect(wait.done).toBe(true);
});

it('still waits for the first announcement when a repeat of it is dropped', async () => {
  answersAfter(0);
  announceForVoiceOver('Paused', 'p');
  await jest.advanceTimersByTimeAsync(10);
  announceForVoiceOver('Paused', 'p');
  await jest.advanceTimersByTimeAsync(10);
  const wait = track(waitForVoiceOverSilence());
  await jest.advanceTimersByTimeAsync(100);
  expect(wait.done).toBe(false);
});

it('never waits past its limit, whatever iOS does', async () => {
  answersAfter(0);
  announceForVoiceOver('one two three four five six seven eight nine ten eleven twelve');
  await jest.advanceTimersByTimeAsync(10);
  const wait = track(waitForVoiceOverSilence(2000));
  await jest.advanceTimersByTimeAsync(2000);
  expect(wait.done).toBe(true);
});

it('adds no wait to speak of with VoiceOver off', async () => {
  answersAfter(0, false);
  announceForVoiceOver('Paused');
  const wait = track(waitForVoiceOverSilence());
  await jest.advanceTimersByTimeAsync(10);
  expect(wait.done).toBe(true);
});

it('an announcement ending does not end the wait for a focused label', async () => {
  answersAfter(0);
  const wait = track(letVoiceOverFinish({ spokenLabel: 'Tyto. Double-tap to talk. Swipe up or down for Help.', waitForAnnouncement: true }));
  await jest.advanceTimersByTimeAsync(10);
  finished('Paused');
  await jest.advanceTimersByTimeAsync(400);
  expect(wait.done).toBe(false);
  await jest.advanceTimersByTimeAsync(3000);
  expect(wait.done).toBe(true);
});
