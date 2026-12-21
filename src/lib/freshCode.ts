// A fresh install runs the code built into the App Store binary. expo-updates
// on its own downloads newer code in the background and only uses it on the
// next cold launch, and people rarely force-quit an app. So a fixed bug could
// keep reaching new users for days. At launch, before Tyto says anything,
// fetch any newer update and restart into it, within a strict time limit so a
// slow or missing network never holds up the app.

export interface UpdatesApi {
  isEnabled: boolean;
  checkForUpdateAsync(): Promise<{ isAvailable: boolean }>;
  fetchUpdateAsync(): Promise<{ isNew: boolean }>;
  reloadAsync(): Promise<void>;
}

export const FRESH_CODE_LIMIT_MS = 6000;

type Outcome = 'disabled' | 'current' | 'reloading' | 'timed_out' | 'failed';

// Never rejects and never takes longer than `limitMs` unless it is reloading.
export async function launchFreshestCode(updates: UpdatesApi, limitMs = FRESH_CODE_LIMIT_MS): Promise<Outcome> {
  if (!updates.isEnabled) return 'disabled';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const limit = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => { timedOut = true; resolve('timed_out'); }, limitMs);
  });
  const work = (async (): Promise<Outcome> => {
    const check = await updates.checkForUpdateAsync();
    if (!check.isAvailable) return 'current';
    const fetched = await updates.fetchUpdateAsync();
    if (!fetched.isNew) return 'current';
    // Too late: the app has carried on without it. It applies next launch.
    if (timedOut) return 'timed_out';
    await updates.reloadAsync();
    return 'reloading';
  })().catch((): Outcome => 'failed');
  const outcome = await Promise.race([work, limit]);
  clearTimeout(timer);
  return outcome;
}
