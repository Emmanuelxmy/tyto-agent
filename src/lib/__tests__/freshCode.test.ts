import { launchFreshestCode, type UpdatesApi } from '../freshCode';

function api(over: Partial<UpdatesApi> = {}) {
  const calls: string[] = [];
  const u: UpdatesApi = {
    isEnabled: true,
    checkForUpdateAsync: async () => { calls.push('check'); return { isAvailable: true }; },
    fetchUpdateAsync: async () => { calls.push('fetch'); return { isNew: true }; },
    reloadAsync: async () => { calls.push('reload'); },
    ...over,
  };
  return { u, calls };
}

const never = () => new Promise<never>(() => {});

describe('launching into the newest code', () => {
  it('fetches a newer update and restarts into it before Tyto speaks', async () => {
    const { u, calls } = api();
    expect(await launchFreshestCode(u)).toBe('reloading');
    expect(calls).toEqual(['check', 'fetch', 'reload']);
  });

  it('carries on when already current', async () => {
    const { u, calls } = api({ checkForUpdateAsync: async () => ({ isAvailable: false }) });
    expect(await launchFreshestCode(u)).toBe('current');
    expect(calls).toEqual([]);
  });

  it('does nothing in builds without updates', async () => {
    const { u, calls } = api({ isEnabled: false });
    expect(await launchFreshestCode(u)).toBe('disabled');
    expect(calls).toEqual([]);
  });

  it('never holds up launch on a network that never answers', async () => {
    const { u } = api({ checkForUpdateAsync: never });
    const started = Date.now();
    expect(await launchFreshestCode(u, 50)).toBe('timed_out');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('does not restart under someone once the app has carried on', async () => {
    let finish!: (v: { isNew: boolean }) => void;
    const { u, calls } = api({ fetchUpdateAsync: () => new Promise((r) => { finish = r; }) });
    expect(await launchFreshestCode(u, 30)).toBe('timed_out');
    finish({ isNew: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).not.toContain('reload');
  });

  it('survives an updates error', async () => {
    const { u } = api({ checkForUpdateAsync: async () => { throw new Error('offline'); } });
    expect(await launchFreshestCode(u)).toBe('failed');
  });
});
