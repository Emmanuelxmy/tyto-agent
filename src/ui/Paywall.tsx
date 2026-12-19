import React, { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  billingStore, initBilling, paywallSpeech, Plan, PRIVACY_URL, purchase, restore, TERMS_URL, useBilling, yearlySavings,
} from '../billing/subscription';
import { cues } from '../voice/cues';
import { speaker } from '../voice/speaker';
import { focusForVoiceOver, letVoiceOverFinish } from '../voice/voiceover';
import Dust from './Dust';
import { colors } from './theme';

// Shown after setup when there's no active subscription. Narrated, with big
// regions instead of small buttons: the top of the screen buys yearly, the
// bottom third buys monthly (when both exist). The thin row of links at the
// very bottom is what Apple requires on any paywall.
export default function Paywall() {
  const { offers } = useBilling();
  const [busy, setBusy] = useState(false);
  const spoken = useRef('');
  const primaryRef = useRef<View>(null);

  useEffect(() => {
    const line = paywallSpeech(offers);
    if (spoken.current === line) return;
    spoken.current = line;
    let cancelled = false;
    focusForVoiceOver(primaryRef);
    letVoiceOverFinish({ spokenLabel: line.slice(0, 80) }).then(() => {
      if (!cancelled && AppState.currentState === 'active') speaker.speak(line).catch(() => {});
    });
    return () => { cancelled = true; };
  }, [offers]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') speaker.stop();
      else focusForVoiceOver(primaryRef);
    });
    return () => {
      sub.remove();
      speaker.stop();
    };
  }, []);

  const say = (text: string) => speaker.speak(text).catch(() => {});

  const buy = async (plan: Plan) => {
    if (busy) return;
    cues.tap();
    speaker.stop();
    setBusy(true);
    if (!offers.yearly && !offers.monthly) {
      await initBilling();
      setBusy(false);
      if (!billingStore.get().offers.yearly && !billingStore.get().offers.monthly) say(paywallSpeech({}));
      return;
    }
    const result = await purchase(plan);
    setBusy(false);
    if (result === 'purchased') {
      cues.success();
      say("You're subscribed. Thank you!");
    } else if (result === 'cancelled') {
      say('No problem. Tap the top of the screen for yearly, or the bottom for monthly, whenever you like.');
    } else {
      say("That didn't go through. Tap to try again.");
    }
  };

  const onRestore = async () => {
    if (busy) return;
    cues.tap();
    speaker.stop();
    setBusy(true);
    const ok = await restore();
    setBusy(false);
    say(ok ? 'Your subscription is restored.' : "I couldn't find a subscription on this Apple ID.");
  };

  const { yearly, monthly } = offers;
  const trial = (yearly ?? monthly)?.trial;
  const saving = yearlySavings(offers);
  const primaryPlan: Plan = yearly ? 'yearly' : 'monthly';
  const primary = yearly ?? monthly;
  const primaryLabel = primary
    ? `${primaryPlan === 'yearly' ? 'Yearly' : 'Monthly'}, ${primary.price} a ${primaryPlan === 'yearly' ? 'year' : 'month'}${trial ? `, first ${trial} free` : ''}`
    : 'Try again';

  return (
    <View style={styles.root}>
      <Dust phase={busy ? 'thinking' : 'idle'} horizon={0.22} />
      <Pressable
        ref={primaryRef}
        style={styles.primary}
        onPress={() => buy(primaryPlan)}
        disabled={busy}
        accessible
        accessibilityRole="button"
        accessibilityLabel={primaryLabel}
        accessibilityHint="Double-tap to subscribe"
        accessibilityState={{ disabled: busy, busy }}
      >
        <View style={styles.text} accessible={false}>
          {primary ? (
            <>
              <Text style={styles.title}>{primary.price} / {primaryPlan === 'yearly' ? 'year' : 'month'}</Text>
              <Text style={styles.subtitle}>
                {[trial ? `First ${trial} free` : null, primaryPlan === 'yearly' && saving ? `save ${saving}%` : null, 'cancel anytime'].filter(Boolean).join(' · ')}
              </Text>
            </>
          ) : (
            <Text style={styles.title}>Subscription</Text>
          )}
          <Text style={styles.hint}>{busy ? 'One moment…' : 'Tap here to start'}</Text>
        </View>
      </Pressable>

      {yearly && monthly && (
        <Pressable
          style={styles.secondary}
          onPress={() => buy('monthly')}
          disabled={busy}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`Monthly, ${monthly.price} a month${trial ? `, first ${trial} free` : ''}`}
          accessibilityHint="Double-tap to subscribe monthly"
          accessibilityState={{ disabled: busy, busy }}
        >
          <Text style={styles.secondaryTitle}>Or {monthly.price} / month</Text>
          <Text style={styles.hint}>Tap here for monthly</Text>
        </Pressable>
      )}

      <View style={styles.links}>
        <Pressable
          onPress={onRestore}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Restore purchases"
          accessibilityHint="Double-tap to restore an existing Apple subscription"
          accessibilityState={{ disabled: busy, busy }}
          hitSlop={12}
        >
          <Text style={styles.link}>Restore purchases</Text>
        </Pressable>
        <Pressable
          onPress={() => Linking.openURL(TERMS_URL)}
          accessibilityRole="link"
          accessibilityLabel="Terms of use"
          accessibilityHint="Opens in Safari"
          hitSlop={12}
        >
          <Text style={styles.link}>Terms of use</Text>
        </Pressable>
        <Pressable
          onPress={() => Linking.openURL(PRIVACY_URL)}
          accessibilityRole="link"
          accessibilityLabel="Privacy policy"
          accessibilityHint="Opens in Safari"
          hitSlop={12}
        >
          <Text style={styles.link}>Privacy policy</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  primary: { flex: 2, paddingHorizontal: 28, justifyContent: 'flex-end' },
  text: { alignItems: 'center', gap: 10, paddingBottom: 40 },
  title: { color: colors.text, fontSize: 34, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: colors.text, fontSize: 19, textAlign: 'center' },
  hint: { color: colors.dim, fontSize: 18, textAlign: 'center', marginTop: 6 },
  secondary: {
    flex: 1,
    marginHorizontal: 20,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: colors.faint,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryTitle: { color: colors.text, fontSize: 26, fontWeight: '600', textAlign: 'center' },
  links: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 36 },
  link: { color: colors.dim, fontSize: 16, textDecorationLine: 'underline' },
});
