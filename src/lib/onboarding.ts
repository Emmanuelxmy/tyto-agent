import { createStore, useStore } from './store';
import { KEYS, deleteKey, readKeyState, writeKey } from './secure';

// undefined while loading.
export const onboardedStore = createStore<boolean | undefined>(undefined);
export const useOnboarded = () => useStore(onboardedStore);

export async function loadOnboarded(): Promise<void> {
  const res = await readKeyState(KEYS.onboarded);
  if (!res.ok) return;
  onboardedStore.set(res.value === 'true');
}

export async function markOnboarded(): Promise<void> {
  onboardedStore.set(true);
  await writeKey(KEYS.onboarded, 'true');
}

export async function resetOnboarded(): Promise<void> {
  onboardedStore.set(false);
  await deleteKey(KEYS.onboarded);
}
