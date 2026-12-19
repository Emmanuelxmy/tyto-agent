import { describePeriod, needsPaywall, offerFrom, PAYWALL_ENABLED, paywallSpeech, PRIVACY_URL, yearlySavings } from '../subscription';

const yearly = { price: '$29.99', amount: 29.99, trial: 'two weeks' };
const monthly = { price: '$3.99', amount: 3.99, trial: 'two weeks' };

describe('subscription wording', () => {
  it('links the privacy policy Google verified', () => {
    expect(PRIVACY_URL).toBe('https://tyto.celyct.com/privacy');
  });

  it('speaks trial periods in words', () => {
    expect(describePeriod(2, 'week')).toBe('two weeks');
    // One unit reads as "First week free", never "First one week free".
    expect(describePeriod(1, 'week')).toBe('week');
    expect(describePeriod(1, 'month')).toBe('month');
    expect(describePeriod(0, 'week')).toBeNull();
    expect(describePeriod(1, 'empty')).toBeNull();
  });

  it('reads offers from App Store products', () => {
    expect(offerFrom({ displayPrice: '$29.99', price: 29.99, introductoryPricePaymentModeIOS: 'free-trial', introductoryPriceNumberOfPeriodsIOS: '2', introductoryPriceSubscriptionPeriodIOS: 'week' }))
      .toEqual(yearly);
    expect(offerFrom({ displayPrice: '$3.99', introductoryPricePaymentModeIOS: 'empty' })).toEqual({ price: '$3.99', amount: null, trial: null });
    expect(offerFrom(undefined)).toBeNull();
  });

  it('works out the yearly saving', () => {
    expect(yearlySavings({ yearly, monthly })).toBe(37);
    expect(yearlySavings({ yearly })).toBeNull();
    expect(yearlySavings({ yearly: { ...yearly, amount: 47 }, monthly })).toBeNull();
  });

  it('states both prices, renewal, cancelling, and where to tap', () => {
    const s = paywallSpeech({ yearly, monthly });
    expect(s).toMatch(/^Your free days with Tyto are over\./);
    expect(s).toMatch(/\$29\.99 a year, which saves 37 percent, or \$3\.99 a month/);
    expect(s).toMatch(/first two weeks are free/);
    expect(s).toMatch(/renews automatically/);
    expect(s).toMatch(/top of the screen for yearly, or the bottom of the screen for monthly/);
  });

  it('says "is" for a one-week trial, as Apple reports it', () => {
    const week = offerFrom({ displayPrice: '$79.99', price: 79.99, introductoryPricePaymentModeIOS: 'free-trial', introductoryPriceNumberOfPeriodsIOS: '1', introductoryPriceSubscriptionPeriodIOS: 'week' })!;
    expect(week.trial).toBe('week');
    const s = paywallSpeech({ yearly: week, monthly: { ...week, price: '$9.99', amount: 9.99 } });
    expect(s).toMatch(/The first week is free\./);
    expect(s).not.toMatch(/one week|week are/);
  });

  it('handles one plan, or none', () => {
    expect(paywallSpeech({ yearly })).toMatch(/\$29\.99 a year\..*Tap anywhere to start your free trial/);
    expect(paywallSpeech({})).toMatch(/couldn't reach the App Store/);
  });
});

describe('free days', () => {
  const now = 1_000_000;
  it('disables the paywall by default for the free launch', () => {
    expect(PAYWALL_ENABLED).toBe(false);
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now }, now)).toBe(false);
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now - 1 }, now)).toBe(false);
  });
  it('shows the paywall only when enabled, after the free days, and never to subscribers', () => {
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now + 1 }, now, true)).toBe(false);
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now }, now, true)).toBe(true);
    expect(needsPaywall({ status: 'active', offers: {}, freeUntil: now - 1 }, now, true)).toBe(false);
    expect(needsPaywall({ status: 'unknown', offers: {}, freeUntil: now - 1 }, now, true)).toBe(false);
  });
  it('never shows it before setup has started the free days', () => {
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: 0 }, now, true)).toBe(false);
  });
});
