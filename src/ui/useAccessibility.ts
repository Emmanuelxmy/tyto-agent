import { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, AppStateStatus } from 'react-native';

type Setting = 'screenReaderChanged' | 'reduceMotionChanged';

function useSetting(event: Setting, read: () => Promise<boolean>): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    read().then((v) => { if (live) setOn(!!v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener(event, (v: boolean) => setOn(!!v));
    return () => {
      live = false;
      sub.remove();
    };
  }, [event, read]);
  return on;
}

const readScreenReader = () => AccessibilityInfo.isScreenReaderEnabled();
const readReduceMotion = () => AccessibilityInfo.isReduceMotionEnabled();

export const useScreenReader = () => useSetting('screenReaderChanged', readScreenReader);
export const useReduceMotion = () => useSetting('reduceMotionChanged', readReduceMotion);

// False while iOS may be taking the app-switcher snapshot ('inactive') or
// the app is away. 'unknown' (before the first event) counts as on screen.
export function useAppActive(): boolean {
  const [state, setState] = useState<AppStateStatus>(AppState.currentState);
  useEffect(() => {
    const sub = AppState.addEventListener('change', setState);
    return () => sub.remove();
  }, []);
  return state !== 'inactive' && state !== 'background';
}
