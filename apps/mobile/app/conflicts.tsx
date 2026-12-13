import type { Item } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { AlertTriangle, ArrowLeft, CheckCircle2 } from 'lucide-react-native';
import { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { nexusQueryKeys } from '../src/hooks/useNexusData';
import { useNexusStore } from '../src/store/useNexusStore';
import { theme } from '../src/theme';

interface ConflictPair {
  conflictItem: Item;
  originalItem: Item | null;
}

export default function ConflictResolverScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);
  const [busyId, setBusyId] = useState<string | null>(null);

  const { data: conflicts = [], refetch } = useQuery<ConflictPair[]>({
    queryKey: [...nexusQueryKeys.all, 'sync-conflicts'],
    enabled: Boolean(engine),
    queryFn: async () => {
      if (!engine) return [];
      const conflictItems = (await engine.driver.getAll(
        `SELECT i.* FROM items i
         INNER JOIN item_tags it ON it.item_id = i.id
         INNER JOIN tags t ON t.id = it.tag_id
         WHERE t.name = 'sync-conflict' AND i.deleted_at IS NULL
         ORDER BY i.updated_at DESC`)) as unknown as Item[];
      const pairs: ConflictPair[] = [];
      for (const ci of conflictItems) {
        const edge = await engine.driver.getFirst<{ to_id: string }>(
          `SELECT to_id FROM edges
           WHERE from_id = ? AND relation_type = 'derived_from' AND deleted_at IS NULL
           LIMIT 1`,
          [ci.id],
        );
        const originalItem = edge ? await engine.repos.items.getById(edge.to_id) : null;
        pairs.push({ conflictItem: ci, originalItem });
      }
      return pairs;
    },
  });

  const resolveConflict = async (
    pair: ConflictPair,
    mode: 'keep-primary' | 'adopt-copy' | 'append-both',
  ) => {
    if (!engine) return;
    setBusyId(pair.conflictItem.id);
    try {
      if (pair.originalItem) {
        if (mode === 'adopt-copy') {
          await engine.repos.items.update(pair.originalItem.id, {
            body_md: pair.conflictItem.body_md,
          });
        } else if (mode === 'append-both') {
          const merged = `${pair.originalItem.body_md}\n\n---\n### Merged from ${pair.conflictItem.source_app || 'Windows Companion'}\n${pair.conflictItem.body_md}`;
          await engine.repos.items.update(pair.originalItem.id, {
            body_md: merged,
          });
        }
      }
      await engine.repos.items.softDelete(pair.conflictItem.id);
      await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
      await refetch();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => router.back()}>
          <ArrowLeft size={20} color={theme.textPrimary} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Sync Conflict Resolver</Text>
          <Text style={styles.subtitle}>Android Primary vs. Windows Concurrent Edit</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {conflicts.length === 0 ? (
          <View style={styles.emptyCard}>
            <CheckCircle2 size={24} color="#22C55E" />
            <Text style={styles.emptyTitle}>No Sync Conflicts</Text>
            <Text style={styles.bodyText}>
              All notes across your Galaxy A56 and Windows Companion are cleanly in sync.
            </Text>
          </View>
        ) : (
          conflicts.map((pair) => {
            const isBusy = busyId === pair.conflictItem.id;
            return (
              <View key={pair.conflictItem.id} style={styles.card}>
                <View style={styles.rowGap}>
                  <AlertTriangle size={16} color="#FBBF24" />
                  <Text style={styles.cardTitle}>
                    {pair.originalItem?.title ?? pair.conflictItem.title}
                  </Text>
                </View>

                <View style={styles.diffBox}>
                  <Text style={styles.diffLabelPrimary}>ANDROID PRIMARY (KEPT)</Text>
                  <Text style={styles.diffBody}>
                    {pair.originalItem?.body_md || '(Original item deleted)'}
                  </Text>
                </View>

                <View style={styles.diffBox}>
                  <Text style={styles.diffLabelSecondary}>WINDOWS CONFLICT COPY</Text>
                  <Text style={styles.diffBody}>{pair.conflictItem.body_md || '(Empty)'}</Text>
                </View>

                <View style={styles.actionRow}>
                  <Pressable
                    style={styles.primaryBtn}
                    disabled={isBusy}
                    onPress={() => void resolveConflict(pair, 'keep-primary')}
                  >
                    <Text style={styles.primaryBtnText}>Keep Android</Text>
                  </Pressable>
                  <Pressable
                    style={styles.secondaryBtn}
                    disabled={isBusy || !pair.originalItem}
                    onPress={() => void resolveConflict(pair, 'adopt-copy')}
                  >
                    <Text style={styles.secondaryBtnText}>Adopt Windows</Text>
                  </Pressable>
                  <Pressable
                    style={styles.secondaryBtn}
                    disabled={isBusy || !pair.originalItem}
                    onPress={() => void resolveConflict(pair, 'append-both')}
                  >
                    <Text style={styles.secondaryBtnText}>Append Both</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: theme.textPrimary, fontSize: 18, fontWeight: '700' },
  subtitle: { color: theme.textSecondary, fontSize: 12 },
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  emptyCard: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { color: theme.textPrimary, fontSize: 16, fontWeight: '700' },
  bodyText: { color: theme.textSecondary, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  card: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    borderRadius: 12,
    padding: 14,
    gap: 10,
  },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { color: theme.textPrimary, fontSize: 15, fontWeight: '700', flex: 1 },
  diffBox: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  diffLabelPrimary: {
    color: '#86EFAC',
    fontFamily: theme.monoFont,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  diffLabelSecondary: {
    color: '#FBBF24',
    fontFamily: theme.monoFont,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  diffBody: { color: theme.textPrimary, fontSize: 13, lineHeight: 19 },
  actionRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  primaryBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12.5 },
  secondaryBtn: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  secondaryBtnText: { color: theme.textPrimary, fontWeight: '600', fontSize: 12.5 },
});
