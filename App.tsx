import React, { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { initAuth, useAuth } from './src/auth/google';
import { initBilling, loadFreePeriod, needsPaywall, PAYWALL_ENABLED, startFreePeriod, useBilling } from './src/billing/subscription';
import { launchFreshestCode } from './src/lib/freshCode';
import { loadOnboarded, useOnboarded } from './src/lib/onboarding';
import { ErrorBoundary } from './src/ui/ErrorScreen';
import MainScreen from './src/ui/MainScreen';
import Onboarding from './src/ui/Onboarding';
import Paywall from './src/ui/Paywall';
import { adoptAccount, loadHaptics } from './src/session';
import { colors } from './src/ui/theme';
import { loadVoiceSettings } from './src/voice/settings';

function Root() {
  const [ready, setReady] = useState(false);
  // Stays true until onboarding says it's finished, so signing in doesn't
  // yank the user away before "You're all set" has been spoken.
  const [inSetup, setInSetup] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const auth = useAuth();
  const onboarded = useOnboarded();
  const billing = useBilling();
  const needsSetup = auth.status === 'signed_out' || onboarded === false;

  useEffect(() => {
    const tasks: Promise<unknown>[] = [initAuth(), loadOnboarded(), loadVoiceSettings(), loadHaptics()];
    // A fresh install starts on the code inside the App Store build; switch to
    // the newest published fixes before Tyto says a word. Time-limited.
    if (!__DEV__) tasks.push(launchFreshestCode(Updates));
    if (PAYWALL_ENABLED) tasks.push(initBilling(), loadFreePeriod());
    Promise.allSettled(tasks).then(() => setReady(true));
  }, []);

  // The free days can run out while the app sits in the background; check
  // again whenever it comes back, never in the middle of a conversation.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!PAYWALL_ENABLED) return;
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') setNow(Date.now()); });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!ready || (auth.status !== 'loading' && onboarded !== undefined)) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        Promise.allSettled([initAuth(), loadOnboarded(), loadVoiceSettings()]);
      }
    });
    return () => sub.remove();
  }, [ready, auth.status, onboarded]);

  useEffect(() => {
    if (ready && needsSetup) setInSetup(true);
  }, [ready, needsSetup]);

  // Someone who finished setup on an older build has no free period yet;
  // start theirs now.
  useEffect(() => {
    if (PAYWALL_ENABLED && ready && !needsSetup && billing.freeUntil === 0) startFreePeriod().catch(() => {});
  }, [ready, needsSetup, billing.freeUntil]);

  const finishSetup = useCallback((opts?: { autoStart?: boolean }) => {
    if (PAYWALL_ENABLED) startFreePeriod().catch(() => {});
    adoptAccount().catch(() => {}).finally(() => setInSetup(false));
    // Right after setup, open the mic straight away unless the user chose Home.
    setAutoStart(opts?.autoStart !== false);
  }, []);

  if (!ready || auth.status === 'loading' || onboarded === undefined) {
    return <View style={styles.root} />;
  }
  if (needsSetup || inSetup) {
    // A returning user whose Google access lapsed skips to the sign-in step.
    return <Onboarding reconnect={!!onboarded} onDone={finishSetup} />;
  }
  // Free days first, so people use Tyto on their own email before they're
  // asked to pay.
  if (needsPaywall(billing, now)) return <Paywall />;
  return <MainScreen autoStart={autoStart} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <StatusBar style="dark" />
      <Root />
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
});
