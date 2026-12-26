// Optional bridge to Tyto's Core Haptics module (TytoHaptics). A build that
// doesn't have it gets null, and cues.ts uses expo-haptics instead.

export interface CoreHapticEvent {
  kind: 'transient' | 'continuous';
  time: number; // seconds from the start of the pattern
  duration?: number; // seconds, for 'continuous'
  intensity: number; // 0..1
  sharpness: number; // 0..1
}

export interface NativeHaptics {
  isSupported(): boolean;
  // iOS mutes haptics while the mic records unless this has been set.
  enableHapticsDuringRecording(): boolean;
  playPattern(events: CoreHapticEvent[]): Promise<boolean>;
  cancel(): void;
}

export function getNativeHaptics(): NativeHaptics | null {
  try {
    const { requireOptionalNativeModule } = require('expo');
    return (requireOptionalNativeModule('TytoHaptics') as NativeHaptics | null) ?? null;
  } catch {
    return null;
  }
}
