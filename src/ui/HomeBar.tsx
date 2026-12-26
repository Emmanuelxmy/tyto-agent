import React, { createContext, useContext } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SCREEN } from '../voice/screenWords';
import { homeBarMetrics } from './layout';
import { colors, space, type } from './theme';

const NO_STRETCH = { top: 0, bottom: 0, left: 0, right: 0 };
// MainScreen fills this in from the draft it has, for every screen it shows.
export const HomeHint = createContext<string>(SCREEN.homeHint.plain);

export interface HomeBarProps {
  onPress: () => void;
  disabled?: boolean;
  onDark?: boolean;
  accessibilityHint?: string;
}

// Pure React Native geometric house icon: zero native dependencies (OTA safe),
// crisp at every pixel density, and decorative (screen reader reads "Home").
function HouseIcon({ cutoutColor }: { cutoutColor: string }) {
  return (
    <View style={styles.icon} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={styles.roof} />
      <View style={styles.body}>
        <View style={[styles.door, { backgroundColor: cutoutColor }]} />
      </View>
    </View>
  );
}

// Persistent full-width black Home bar (~15% of usable screen height + safe area).
// Rendered as a sibling outside the main screen's Pressable so activating Home
// can never trigger the main screen's tap gesture.
export default function HomeBar({ onPress, disabled = false, onDark = false, accessibilityHint }: HomeBarProps) {
  const fromScreen = useContext(HomeHint);
  const { width, height } = useWindowDimensions();
  const metrics = homeBarMetrics(width, height);

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      pressRetentionOffset={NO_STRETCH}
      style={({ pressed }) => [
        styles.bar,
        {
          minHeight: metrics.totalHeight,
          paddingBottom: metrics.bottomInset + 12,
        },
        onDark && styles.onDarkEdge,
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
      ]}
      accessible
      accessibilityRole="button"
      accessibilityLabel={SCREEN.homeLabel}
      accessibilityHint={accessibilityHint ?? fromScreen}
      accessibilityState={{ disabled }}
    >
      {({ pressed }) => (
        <View style={styles.content} accessible={false} importantForAccessibility="no-hide-descendants">
          <HouseIcon cutoutColor={pressed && !disabled ? PRESSED_BG : colors.ink} />
          <Text style={[type.button, styles.label]}>Home</Text>
        </View>
      )}
    </Pressable>
  );
}

const PRESSED_BG = '#2A2A2E';

const styles = StyleSheet.create({
  bar: {
    width: '100%',
    backgroundColor: colors.ink,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 14,
    paddingHorizontal: space.edge,
  },
  onDarkEdge: {
    borderTopWidth: 2,
    borderTopColor: colors.paperSoft,
  },
  pressed: {
    backgroundColor: PRESSED_BG,
  },
  disabled: {
    opacity: 0.7,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  label: {
    color: colors.paper,
    textAlign: 'center',
  },
  icon: {
    width: 30,
    height: 27,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  roof: {
    width: 0,
    height: 0,
    borderLeftWidth: 15,
    borderRightWidth: 15,
    borderBottomWidth: 13,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: colors.paper,
  },
  body: {
    width: 22,
    height: 14,
    backgroundColor: colors.paper,
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: -1,
  },
  door: {
    width: 6,
    height: 8,
  },
});
