import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { safeEffect } from '../ui/ErrorBoundary';

export function useVoiceOver() {
  const [isActive, setIsActive] = useState(false);
  const isActiveRef = useRef(false);

  useEffect(() => safeEffect('useVoiceOver.init', () => {
    AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      setIsActive(enabled);
      isActiveRef.current = enabled;
    });

    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', enabled => {
      setIsActive(enabled);
      isActiveRef.current = enabled;
    });

    return () => sub.remove();
  }), []);

  return { isActive, isActiveRef };
}
