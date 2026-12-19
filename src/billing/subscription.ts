import { createStore, useStore } from '../lib/store';
import { readKey, writeKey } from '../lib/secure';
import { settleWithin } from '../lib/timeout';

// Yearly or monthly subscription through Apple's in-app purchase (StoreKit),
// via expo-iap. Both products live in one App Store subscription group, so a
// subscriber can switch between them in Settings.
//
// OFF for now: Tyto is free, with no paywall, no free-day countdown and no
// contact with the App Store. Everything below is kept for later; to bring it
// back, build with EXPO_PUBLIC_PAYWALL=on. Anything else, including nothing at
// all, means free, so a missing setting can never lock someone out of their
// email. When it is on and anything about the store fails, Tyto stays usable: a blind
// user locked out of their email by a StoreKit hiccup is worse than a missed
// payment.

export type Plan = 'yearly' | 'monthly';
export const PRODUCT_IDS: Record<Plan, string> = {
  yearly: 'com.emmanuelxmy.tyto.annual',
  monthly: 'com.emmanuelxmy.tyto.monthly',
};
const ALL_IDS = Object.values(PRODUCT_IDS);
export const PAYWALL_ENABLED = process.env.EXPO_PUBLIC_PAYWALL === 'on';

// Everyone gets this many days of full use before the paywall, counted from
// the first time they finish setup, so they hear what Tyto does with their
// own email before being asked to pay.
export const FREE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
// Deliberately not in KEYS: "delete my data" shouldn't restart the free days.
// It holds a single date and nothing about the person.
const FIRST_USE_KEY = 'tyto_first_use';

export const TERMS_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
export const PRIVACY_URL = 'https://tyto.celyct.com/privacy';

export type SubscriptionStatus = 'unknown' | 'active' | 'inactive';

export interface Offer {
  price: string;        // localized, e.g. "$29.99"
  amount: number | null; // numeric price, for the savings comparison
  trial: string | null; // e.g. "two weeks", null when there's no free trial
}

export type Offers = Partial<Record<Plan, Offer>>;

interface BillingState {
  status: SubscriptionStatus;
  offers: Offers;
  freeUntil: number; // epoch ms; 0 until setup is finished for the first time
}

export const billingStore = createStore<BillingState>({ status: PAYWALL_ENABLED ? 'unknown' : 'active', offers: {}, freeUntil: 0 });

// Paywall only when there's no subscription and the free days are used up.
export function needsPaywall(state: BillingState, now = Date.now(), enabled = PAYWALL_ENABLED): boolean {
  if (!enabled) return false;
  if (state.status !== 'inactive') return false;
  return state.freeUntil > 0 && now >= state.freeUntil;
}

export async function loadFreePeriod(): Promise<void> {
  if (!PAYWALL_ENABLED) return;
  const first = Number(await readKey(FIRST_USE_KEY));
  if (first > 0) billingStore.set((s) => ({ ...s, freeUntil: first + FREE_DAYS * DAY_MS }));
}

// Called when setup finishes; starts the free days the first time only.
export async function startFreePeriod(now = Date.now()): Promise<void> {
  // Not while Tyto is free, or people's free days would already be used up on
  // the day the subscription comes back.
  if (!PAYWALL_ENABLED) return;
  const first = Number(await readKey(FIRST_USE_KEY));
  const start = first > 0 ? first : now;
  if (!(first > 0)) await writeKey(FIRST_USE_KEY, String(start));
  billingStore.set((s) => ({ ...s, freeUntil: start + FREE_DAYS * DAY_MS }));
}
export const useBilling = () => useStore(billingStore);

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

// "two weeks", "seven days", or just "week" for one, so it reads
// "First week free" rather than "First one week free". Spoken, not "2 wk".
export function describePeriod(count: number, unit: string): string | null {
  if (!Number.isFinite(count) || count <= 0 || !['day', 'week', 'month', 'year'].includes(unit)) return null;
  if (count === 1) return unit;
  const n = NUMBER_WORDS[count] ?? String(count);
  return `${n} ${unit}s`;
}

export function offerFrom(product: any): Offer | null {
  if (!product?.displayPrice) return null;
  const trial =
    product.introductoryPricePaymentModeIOS === 'free-trial'
      ? describePeriod(Number(product.introductoryPriceNumberOfPeriodsIOS ?? 1), String(product.introductoryPriceSubscriptionPeriodIOS ?? ''))
      : null;
  const amount = Number(product.price);
  return { price: String(product.displayPrice), amount: Number.isFinite(amount) && amount > 0 ? amount : null, trial };
}

// Whole-percent saving of yearly over twelve months of monthly, if worth saying.
export function yearlySavings(offers: Offers): number | null {
  const y = offers.yearly?.amount;
  const m = offers.monthly?.amount;
  if (!y || !m) return null;
  const pct = Math.round((1 - y / (m * 12)) * 100);
  return pct >= 5 ? pct : null;
}

// What the paywall says out loud. Apple requires each price, its period, and
// that it renews automatically to be clear before purchase.
export function paywallSpeech(offers: Offers): string {
  const { yearly, monthly } = offers;
  if (!yearly && !monthly) {
    return "Your free days with Tyto are over. To keep using it, you'll need a subscription, but I couldn't reach the App Store just now. Tap anywhere to try again.";
  }
  const trial = (yearly ?? monthly)?.trial;
  const trialLine = trial ? ` The first ${trial} ${trial.endsWith('s') ? 'are' : 'is'} free.` : '';
  const renews = ' It renews automatically until you cancel, which you can do anytime in your iPhone\'s Settings.';
  const links = ' Restore purchases, terms of use and the privacy policy are in a small row at the very bottom.';
  if (yearly && monthly) {
    const saving = yearlySavings(offers);
    return `Your free days with Tyto are over. To keep going, Tyto costs ${yearly.price} a year${saving ? `, which saves ${saving} percent` : ''}, or ${monthly.price} a month.${trialLine}${renews} Tap the top of the screen for yearly, or the bottom of the screen for monthly.${links}`;
  }
  const only = yearly ? `${yearly.price} a year` : `${monthly!.price} a month`;
  return `Your free days with Tyto are over. To keep going, Tyto costs ${only}.${trialLine}${renews} Tap anywhere to ${trial ? 'start your free trial' : 'subscribe'}.${links}`;
}

// ─── Store connection ────────────────────────────────────────────────────────

// Absent in builds made before the subscription existed; then billing is
// simply skipped.
let iap: any = null;
try {
  iap = require('expo-iap');
} catch {}

let connected = false;
let pending: ((r: PurchaseResult) => void) | null = null;

export type PurchaseResult = 'purchased' | 'cancelled' | 'failed';

async function refresh(): Promise<void> {
  try {
    const active: boolean = await iap.hasActiveSubscriptions(ALL_IDS);
    billingStore.set((s) => ({ ...s, status: active ? 'active' : 'inactive' }));
  } catch (e) {
    console.warn('[billing] status check failed', e);
    billingStore.set((s) => ({ ...s, status: 'active' }));
  }
}

// Never let a silent App Store hold up launch: after 8 seconds, open the app.
export async function initBilling(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      if (billingStore.get().status === 'unknown') billingStore.set((s) => ({ ...s, status: 'active' }));
      resolve();
    }, 8000);
  });
  await Promise.race([connect(), timeout]);
  clearTimeout(timer);
}

async function connect(): Promise<void> {
  if (!PAYWALL_ENABLED || !iap) {
    billingStore.set((s) => ({ ...s, status: 'active', offers: {} }));
    return;
  }
  try {
    if (!connected) {
      await iap.initConnection();
      connected = true;
      iap.purchaseUpdatedListener(async (purchase: any) => {
        if (!ALL_IDS.includes(purchase?.productId)) return;
        try { await iap.finishTransaction({ purchase, isConsumable: false }); } catch {}
        billingStore.set((s) => ({ ...s, status: 'active' }));
        pending?.('purchased');
        pending = null;
      });
      iap.purchaseErrorListener((error: any) => {
        const cancelled = iap.isUserCancelledError?.(error) ?? error?.code === 'user-cancelled';
        pending?.(cancelled ? 'cancelled' : 'failed');
        pending = null;
      });
    }
    await refresh();
    const products: any[] = (await iap.fetchProducts({ skus: ALL_IDS, type: 'subs' }).catch(() => [])) ?? [];
    const offers: Offers = {};
    for (const plan of Object.keys(PRODUCT_IDS) as Plan[]) {
      const offer = offerFrom(products.find((p) => p?.id === PRODUCT_IDS[plan]));
      if (offer) offers[plan] = offer;
    }
    billingStore.set((s) => ({ ...s, offers }));
  } catch (e) {
    console.warn('[billing] init failed', e);
    billingStore.set((s) => ({ ...s, status: 'active' }));
  }
}

export function purchase(plan: Plan): Promise<PurchaseResult> {
  if (!iap || !connected) return Promise.resolve('failed');
  return new Promise((resolve) => {
    // Apple's sheet can sit open indefinitely; give up waiting eventually so
    // the screen never freezes, while a late success still unlocks the app.
    const timer = setTimeout(() => { if (pending === settle) { pending = null; resolve('failed'); } }, 180000);
    const settle = (r: PurchaseResult) => { clearTimeout(timer); resolve(r); };
    pending = settle;
    iap.requestPurchase({ request: { apple: { sku: PRODUCT_IDS[plan] } }, type: 'subs' }).catch((error: any) => {
      if (pending !== settle) return;
      pending = null;
      settle(iap.isUserCancelledError?.(error) ? 'cancelled' : 'failed');
    });
  });
}

export async function restore(): Promise<boolean> {
  if (!iap || !connected) return false;
  // Apple may ask for a password here, so allow plenty of time, but not forever.
  await settleWithin(Promise.resolve(iap.restorePurchases()), 60000);
  await settleWithin(refresh(), 10000);
  return billingStore.get().status === 'active';
}

export async function manageSubscription(): Promise<void> {
  try { await iap?.deepLinkToSubscriptions?.({}); } catch {}
}
