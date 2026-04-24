import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useVoiceOver() {
  const [isActive, setIsActive] = useState(false);
  const isActiveRef = useRef(false);

  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      setIsActive(enabled);
      isActiveRef.current = enabled;
    });

    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', enabled => {
      setIsActive(enabled);
      isActiveRef.current = enabled;
    });

    return () => sub.remove();
  }, []);

  return { isActive, isActiveRef };
}
