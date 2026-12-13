import { Tabs } from 'expo-router';
import { Compass, Layers, Terminal } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../../src/theme/tokens';

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(insets.bottom, 10);
  const tabBarHeight = 60 + bottomPadding;

  return (
    <Tabs
      screenOptions={{
        headerStyle: {
          backgroundColor: colors.canvas,
          borderBottomColor: colors.border,
          borderBottomWidth: 1,
        },
        headerTitleStyle: {
          color: colors.textPrimary,
          fontSize: 16,
          fontWeight: '600',
          letterSpacing: 0.4,
        },
        headerShadowVisible: false,
        sceneStyle: {
          backgroundColor: colors.canvas,
        },
        tabBarStyle: {
          backgroundColor: colors.canvas,
          borderTopColor: colors.border,
          borderTopWidth: 1,
          height: tabBarHeight,
          paddingBottom: bottomPadding,
          paddingTop: 8,
        },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '500',
        },
      }}
    >
      <Tabs.Screen
        name="now"
        options={{
          title: 'Now',
          headerTitle: 'NEXUS · Now',
          tabBarIcon: ({ color, size }) => (
            <Compass size={size - 4} color={color} strokeWidth={1.9} />
          ),
        }}
      />
      <Tabs.Screen
        name="vault"
        options={{
          title: 'Vault',
          headerTitle: 'NEXUS · Vault',
          tabBarIcon: ({ color, size }) => (
            <Layers size={size - 4} color={color} strokeWidth={1.9} />
          ),
        }}
      />
      <Tabs.Screen
        name="system"
        options={{
          title: 'System',
          headerTitle: 'NEXUS · System',
          tabBarIcon: ({ color, size }) => (
            <Terminal size={size - 4} color={color} strokeWidth={1.9} />
          ),
        }}
      />
    </Tabs>
  );
}
