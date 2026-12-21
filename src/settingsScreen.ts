import { createStore } from './lib/store';

// Whether the Settings screen is up, and how it was asked for. Its own store so
// the voice side can open and close it without knowing anything about screens.
export const settingsStore = createStore<{ open: boolean; by: 'button' | 'voice' | null }>({ open: false, by: null });

export function openSettings(by: 'button' | 'voice'): void {
  settingsStore.set({ open: true, by });
}

export function closeSettings(): void {
  if (settingsStore.get().open) settingsStore.set({ open: false, by: null });
}
