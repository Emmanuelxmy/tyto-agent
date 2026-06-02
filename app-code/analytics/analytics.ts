// TEMPORARILY DISABLED — PostHog or one of its peer deps crashes on launch on iOS 26 beta
// inside facebook::react::ObjCTurboModule::performVoidMethodInvocation (SIGABRT in
// com.meta.react.turbomodulemanager.queue). All functions below are no-ops so the rest
// of the app can ship to TestFlight. Re-enable once we have a defensive init that handles
// the failing native module.

type JsonScalar = string | number | boolean | null;
type JsonValue = JsonScalar | JsonValue[] | { [key: string]: JsonValue };
type Props = Record<string, JsonValue>;

export function initAnalytics(): void {}
export function identifyUser(_distinctId: string, _properties?: Props): void {}
export function track(_event: string, _properties?: Props): void {}
export function resetAnalytics(): void {}
