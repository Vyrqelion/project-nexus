import { useRouter } from 'expo-router';
import { Plus, Search } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUiStore } from '../store/uiStore';
import { colors, fonts, radii, spacing } from '../theme/tokens';
import { triggerHapticLight } from '../utils/formatters';

export function CommandBarPill({ insideTabScene = true }: { insideTabScene?: boolean }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const setCommandInitialPrefix = useUiStore((s) => s.setCommandInitialPrefix);

  // Inside tab screens, the scene ends right above the tab bar; sit 12px cleanly above it.
  // Outside tab screens, clear the system bottom inset as well.
  const bottomOffset = insideTabScene ? 12 : Math.max(insets.bottom, 10) + 12;

  const openCommand = (prefix: string) => {
    triggerHapticLight();
    setCommandInitialPrefix(prefix);
    router.push('/command');
  };

  return (
    <View style={[styles.wrapper, { bottom: bottomOffset }]} pointerEvents="box-none">
      <View style={styles.pillContainer}>
        <Pressable
          style={({ pressed }) => [styles.mainArea, pressed && styles.pressed]}
          onPress={() => openCommand('')}
          accessibilityRole="button"
          accessibilityLabel="Open Universal Command Bar"
        >
          <Search size={15} color={colors.accent} strokeWidth={2} />
          <Text style={styles.placeholder} numberOfLines={1}>
            Search, + capture, @ context, ? ask...
          </Text>
        </Pressable>

        <View style={styles.divider} />

        <Pressable
          style={({ pressed }) => [styles.quickPlus, pressed && styles.pressed]}
          onPress={() => openCommand('+ ')}
          accessibilityRole="button"
          accessibilityLabel="Quick Capture"
        >
          <Plus size={16} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
  },
  pillContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.glassSheet,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.pill,
    height: 46,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 12,
    elevation: 10,
  },
  mainArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    height: '100%',
  },
  placeholder: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 13,
    fontFamily: fonts.mono,
  },
  divider: {
    width: 1,
    height: 22,
    backgroundColor: colors.border,
  },
  quickPlus: {
    width: 46,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    backgroundColor: colors.surfaceElevated,
  },
});
