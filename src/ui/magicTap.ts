// VoiceOver's two-finger double-tap. On the new architecture iOS only asks
// for it when the view has `onAccessibilityMagicTap`, but delivers it to
// `onMagicTap`, and React Native's list of view props names only the second
// (react-native 0.81: BaseViewConfig.ios.js, RCTViewComponentView.mm).
// Without this the gesture never reaches Tyto. Check again on upgrades.
try {
  const base = require('react-native/Libraries/NativeComponent/PlatformBaseViewConfig').default;
  base.validAttributes.onAccessibilityMagicTap = true;
} catch {}

// Spread onto a View or Pressable.
export const magicTap = (handler: () => void) => ({ onMagicTap: handler, onAccessibilityMagicTap: true });
