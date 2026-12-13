import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, usePathname, useRouter } from 'expo-router';
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  maybeRunForegroundDeltaCatchUp,
  registerSafBackgroundTask,
} from '../src/services/backgroundIndexingTask';
import { bindMobileAutomationRuntime, runDueMobileSchedules } from '../src/services/automationRuntime';
import { useNexusStore } from '../src/store/useNexusStore';
import { theme } from '../src/theme';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 1000,
    },
  },
});

function ShareIntentRouterBridge() {
  const router = useRouter();
  const pathname = usePathname();
  const { hasShareIntent } = useShareIntentContext();

  useEffect(() => {
    if (hasShareIntent && pathname !== '/share-capture') {
      router.push('/share-capture');
    }
  }, [hasShareIntent, pathname, router]);

  return null;
}

export default function RootLayout() {
  const status = useNexusStore((s) => s.status);
  const engine = useNexusStore((s) => s.engine);
  const error = useNexusStore((s) => s.error);
  const initialize = useNexusStore((s) => s.initialize);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (status === 'ready' && engine) {
      void registerSafBackgroundTask();
      void maybeRunForegroundDeltaCatchUp(engine);
      bindMobileAutomationRuntime(engine, queryClient);
      void runDueMobileSchedules(engine);
    }
  }, [status, engine]);

  if (status === 'error' && error) {
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <StatusBar style="light" />
          <View style={styles.gateContainer}>
            <View style={styles.errorCard}>
              <Text style={styles.errorBadge}>{error.code}</Text>
              <Text style={styles.gateTitle}>Database Bootstrap Failed</Text>
              <Text style={styles.gateMessage}>{error.message}</Text>
              <Pressable style={styles.retryButton} onPress={() => void initialize()}>
                <Text style={styles.retryButtonText}>Retry Initialization</Text>
              </Pressable>
            </View>
          </View>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    );
  }

  if (status !== 'ready') {
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <StatusBar style="light" />
          <View style={styles.gateContainer}>
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={styles.bootText}>MOUNTING NEXUS LOCAL ENGINE</Text>
          </View>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ShareIntentProvider options={{ resetOnBackground: false }}>
          <QueryClientProvider client={queryClient}>
            <StatusBar style="light" />
            <ShareIntentRouterBridge />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: theme.bg },
              }}
            >
              <Stack.Screen name="(tabs)" />
              <Stack.Screen
                name="command"
                options={{
                  presentation: 'transparentModal',
                  animation: 'fade',
                  contentStyle: { backgroundColor: 'transparent' },
                }}
              />
              <Stack.Screen
                name="share-capture"
                options={{
                  presentation: 'modal',
                  animation: 'slide_from_bottom',
                }}
              />
              <Stack.Screen
                name="automations"
                options={{ animation: 'slide_from_right' }}
              />
              <Stack.Screen
                name="item/[id]"
                options={{
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="context/[id]"
                options={{
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="memory"
                options={{
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="pair"
                options={{
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="conflicts"
                options={{
                  animation: 'slide_from_right',
                }}
              />
            </Stack>
          </QueryClientProvider>
        </ShareIntentProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  gateContainer: {
    flex: 1,
    backgroundColor: theme.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 14,
  },
  bootText: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 12,
    letterSpacing: 1.4,
  },
  errorCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 20,
    gap: 12,
  },
  errorBadge: {
    alignSelf: 'flex-start',
    color: theme.danger,
    backgroundColor: theme.dangerDim,
    fontFamily: theme.monoFont,
    fontSize: 11,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    overflow: 'hidden',
  },
  gateTitle: {
    color: theme.textPrimary,
    fontSize: 18,
    fontWeight: '600',
  },
  gateMessage: {
    color: theme.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  retryButton: {
    marginTop: 4,
    backgroundColor: theme.accent,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  retryButtonText: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
});
