const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockStore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockStore.set(k, v); },
  deleteItemAsync: async (k: string) => { mockStore.delete(k); },
  AFTER_FIRST_UNLOCK: 0,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
}));
const mockVoices = jest.fn();
jest.mock('expo-speech', () => ({ getAvailableVoicesAsync: () => mockVoices() }));

import { KEYS } from '../../lib/secure';
import { chooseVoice, currentVoiceId, installedVoices, loadVoiceSettings, voiceIsInstalled } from '../settings';

const voice = (identifier: string, name: string, quality = 'Default', language = 'en-US') =>
  ({ identifier, name, quality, language }) as any;

beforeEach(() => mockStore.clear());

describe('the chosen voice', () => {
  it('is kept when a better copy of the same voice is installed later', async () => {
    mockVoices.mockResolvedValue([
      voice('com.apple.voice.compact.en-US.Samantha', 'Samantha'),
      voice('com.apple.voice.enhanced.en-US.Samantha', 'Samantha', 'Enhanced'),
    ]);
    mockStore.set(KEYS.voiceId, 'com.apple.voice.compact.en-US.Samantha');
    await loadVoiceSettings();
    expect(currentVoiceId()).toBe('com.apple.voice.compact.en-US.Samantha');
    expect(voiceIsInstalled(currentVoiceId())).toBe(true);
  });

  it('is not dropped because iOS listed no voices at launch', async () => {
    mockVoices.mockResolvedValue([]);
    mockStore.set(KEYS.voiceId, 'com.apple.voice.enhanced.en-GB.Kate');
    await loadVoiceSettings();
    expect(currentVoiceId()).toBe('com.apple.voice.enhanced.en-GB.Kate');
  });

  it('falls back to the best installed voice when it is missing here, without erasing the choice', async () => {
    mockVoices.mockResolvedValue([voice('com.apple.voice.premium.en-US.Ava', 'Ava (Premium)', 'Enhanced')]);
    mockStore.set(KEYS.voiceId, 'com.apple.voice.enhanced.en-GB.Kate');
    await loadVoiceSettings();
    expect(currentVoiceId()).toBe('com.apple.voice.premium.en-US.Ava');
    expect(mockStore.get(KEYS.voiceId)).toBe('com.apple.voice.enhanced.en-GB.Kate');
  });

  it('every voice on offer can be chosen and survives a relaunch', async () => {
    mockVoices.mockResolvedValue([
      voice('a.compact.Daniel', 'Daniel', 'Default', 'en-GB'),
      voice('a.enhanced.Daniel', 'Daniel (Enhanced)', 'Enhanced', 'en-GB'),
      voice('a.compact.Karen', 'Karen', 'Default', 'en-AU'),
    ]);
    await loadVoiceSettings();
    for (const o of installedVoices()) {
      await chooseVoice(o.id);
      await loadVoiceSettings();
      expect(currentVoiceId()).toBe(o.id);
      expect(voiceIsInstalled(o.id)).toBe(true);
    }
  });
});
