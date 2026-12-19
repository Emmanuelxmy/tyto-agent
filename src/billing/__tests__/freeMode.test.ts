// While Tyto is free nothing may stand between a person and their email.
const mockWrites: string[] = [];
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => '1000', // free days that began long ago, on an earlier build
  setItemAsync: async (k: string) => { mockWrites.push(k); },
  deleteItemAsync: async () => {},
}));

function load(value?: string): typeof import('../subscription') {
  let mod!: typeof import('../subscription');
  if (value === undefined) delete process.env.EXPO_PUBLIC_PAYWALL;
  else process.env.EXPO_PUBLIC_PAYWALL = value;
  jest.isolateModules(() => { mod = require('../subscription'); });
  return mod;
}
beforeEach(() => { mockWrites.length = 0; });
afterAll(() => { delete process.env.EXPO_PUBLIC_PAYWALL; });

it.each([undefined, 'off', '', 'true'])('is free when the setting is %p', async (value) => {
  const b = load(value);
  await b.initBilling(); await b.loadFreePeriod(); await b.startFreePeriod();
  expect(b.PAYWALL_ENABLED).toBe(false);
  expect(b.needsPaywall(b.billingStore.get())).toBe(false);
  expect(b.needsPaywall({ status: 'inactive', offers: {}, freeUntil: 1 })).toBe(false);
  expect(mockWrites).toEqual([]);
});

it('turned on by mistake, without the purchase library, still lets everyone in', async () => {
  const b = load('on');
  await b.initBilling(); await b.loadFreePeriod();
  expect(b.needsPaywall(b.billingStore.get())).toBe(false);
});

it('ships no purchase library', () => {
  const { dependencies } = require('../../../package.json');
  expect(dependencies).not.toHaveProperty('expo-iap');
});
