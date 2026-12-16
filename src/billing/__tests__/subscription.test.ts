import { describePeriod, needsPaywall, offerFrom, paywallSpeech, yearlySavings } from '../subscription';

const yearly = { price: '$29.99', amount: 29.99, trial: 'two weeks' };
const monthly = { price: '$3.99', amount: 3.99, trial: 'two weeks' };

describe('subscription wording', () => {
  it('speaks trial periods in words', () => {
    expect(describePeriod(2, 'week')).toBe('two weeks');
    expect(describePeriod(1, 'month')).toBe('one month');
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

  it('handles one plan, or none', () => {
    expect(paywallSpeech({ yearly })).toMatch(/\$29\.99 a year\..*Tap anywhere to start your free trial/);
    expect(paywallSpeech({})).toMatch(/couldn't reach the App Store/);
  });
});

describe('free days', () => {
  const now = 1_000_000;
  it('shows the paywall only after the free days, and never to subscribers', () => {
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now + 1 }, now)).toBe(false);
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: now }, now)).toBe(true);
    expect(needsPaywall({ status: 'active', offers: {}, freeUntil: now - 1 }, now)).toBe(false);
    expect(needsPaywall({ status: 'unknown', offers: {}, freeUntil: now - 1 }, now)).toBe(false);
  });
  it('never shows it before setup has started the free days', () => {
    expect(needsPaywall({ status: 'inactive', offers: {}, freeUntil: 0 }, now)).toBe(false);
  });
});
