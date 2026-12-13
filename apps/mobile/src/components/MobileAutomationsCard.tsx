import { useRouter } from 'expo-router';
import { ChevronRight, ShieldAlert, Zap } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  useAutomations,
  usePendingAutomationApprovals,
} from '../hooks/useNexusData';
import { theme } from '../theme';

export function MobileAutomationsCard() {
  const router = useRouter();
  const { data: rules = [] } = useAutomations();
  const { data: approvals = [] } = usePendingAutomationApprovals();

  const activeCount = rules.filter((r) => r.enabled).length;
  const pendingCount = approvals.length;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          <Zap size={15} color={theme.accent} />
          <Text style={styles.eyebrow}>AUTOMATIONS &amp; APPROVAL QUEUE</Text>
        </View>
        {pendingCount > 0 && (
          <View style={styles.amberBadge}>
            <ShieldAlert size={11} color={theme.warning} />
            <Text style={styles.amberBadgeText}>{pendingCount} pending</Text>
          </View>
        )}
      </View>

      <Text style={styles.summary}>
        {activeCount} active rule{activeCount === 1 ? '' : 's'} ·{' '}
        {pendingCount === 0
          ? 'No pending approvals'
          : `${pendingCount} gated action${pendingCount === 1 ? '' : 's'} awaiting approval`}
      </Text>

      <Pressable
        onPress={() => router.push('/automations')}
        style={styles.openBtn}
      >
        <Text style={styles.openBtnText}>Open Automations &amp; Rules</Text>
        <ChevronRight size={15} color={theme.textPrimary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#111319',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 16,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  eyebrow: {
    color: theme.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  amberBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(245,158,11,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.45)',
  },
  amberBadgeText: {
    color: theme.warning,
    fontSize: 11,
    fontWeight: '700',
  },
  summary: {
    color: theme.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0A0C12',
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  openBtnText: {
    color: theme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
});
