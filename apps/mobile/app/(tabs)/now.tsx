import type { ActivityLogEntry, Context, ItemSummary } from '@nexus/core-schema';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  Activity,
  Archive,
  FolderPlus,
  Inbox,
} from 'lucide-react-native';
import { memo, useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommandBarPill } from '../../src/components/CommandBarPill';
import { ContextPickerModal } from '../../src/components/ContextPickerModal';
import { ItemTypeIcon } from '../../src/components/ItemTypeIcon';
import {
  useContinueItems,
  useInboxItems,
  useLinkItemToContext,
  useRecentActivity,
  nexusQueryKeys,
  useUpdateItem,
} from '../../src/hooks/useNexusData';
import { useNexusStore } from '../../src/store/useNexusStore';
import {
  colors,
  COMMAND_BAR_CLEARANCE,
  fonts,
  radii,
  spacing,
} from '../../src/theme/tokens';
import {
  formatRelativeTime,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../src/utils/formatters';

const InboxTriageRow = memo(function InboxTriageRow({
  item,
  onOpen,
  onAssignContext,
  onArchive,
}: {
  item: ItemSummary;
  onOpen: () => void;
  onAssignContext: () => void;
  onArchive: () => void;
}) {
  const swipeableRef = useRef<SwipeableMethods>(null);

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      friction={2}
      leftThreshold={52}
      rightThreshold={52}
      overshootLeft={false}
      overshootRight={false}
      renderLeftActions={() => (
        <View style={styles.swipeAssignAction}>
          <FolderPlus size={16} color={colors.textPrimary} />
          <Text style={styles.swipeActionText}>Context</Text>
        </View>
      )}
      renderRightActions={() => (
        <View style={styles.swipeArchiveAction}>
          <Archive size={16} color={colors.textPrimary} />
          <Text style={styles.swipeActionText}>Archive</Text>
        </View>
      )}
      onSwipeableOpen={(direction) => {
        swipeableRef.current?.close();
        if (direction === 'left') {
          triggerHapticLight();
          onAssignContext();
        } else if (direction === 'right') {
          triggerHapticLight();
          onArchive();
        }
      }}
    >
      <Pressable
        style={({ pressed }) => [styles.inboxRow, pressed && styles.rowPressed]}
        onPress={onOpen}
      >
        <View style={styles.inboxMain}>
          <View style={styles.inboxTitleRow}>
            <ItemTypeIcon type={item.type} size={14} color={colors.accent} />
            <Text style={styles.inboxTitle} numberOfLines={1}>
              {item.title}
            </Text>
          </View>
          {item.preview_text ? (
            <Text style={styles.inboxPreview} numberOfLines={1}>
              {item.preview_text.replace(/\s+/g, ' ').trim()}
            </Text>
          ) : null}
          <Text style={styles.monoMeta}>
            {item.type} · {formatRelativeTime(item.updated_at)}
          </Text>
        </View>

        <View style={styles.inboxQuickActions}>
          <Pressable
            style={styles.iconActionBtn}
            onPress={(e) => {
              e.stopPropagation();
              triggerHapticLight();
              onAssignContext();
            }}
            accessibilityLabel="Assign Context"
          >
            <FolderPlus size={15} color={colors.accent} />
          </Pressable>
          <Pressable
            style={styles.iconActionBtn}
            onPress={(e) => {
              e.stopPropagation();
              triggerHapticLight();
              onArchive();
            }}
            accessibilityLabel="Archive Item"
          >
            <Archive size={15} color={colors.textSecondary} />
          </Pressable>
        </View>
      </Pressable>
    </ReanimatedSwipeable>
  );
}
);

export default function NowScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const engine = useNexusStore((s) => s.engine);
  const continueQuery = useContinueItems();
  const continueItemIds = (continueQuery.data ?? [])
    .filter((e) => e.kind === 'item')
    .map((e) => e.id);
  const { data: provenanceMap = {} } = useQuery<Record<string, string>>({
    queryKey: [...nexusQueryKeys.all, 'provenance', continueItemIds.join(',')],
    enabled: Boolean(engine) && continueItemIds.length > 0,
    queryFn: async () => {
      if (!engine || continueItemIds.length === 0) return {};
      const [origins, peers] = await Promise.all([
        engine.repos.journal.getLatestOriginForEntities('items', continueItemIds),
        engine.repos.devices.listActivePeers(),
      ]);
      const peerNames = new Map(peers.map((peer) => [peer.id, peer.name]));
      const out: Record<string, string> = {};
      for (const [entityId, originDeviceId] of Object.entries(origins)) {
        if (originDeviceId !== engine.deviceId) {
          out[entityId] = peerNames.get(originDeviceId) ?? 'Windows';
        }
      }
      return out;
    },
  });
  const inboxQuery = useInboxItems();
  const activityQuery = useRecentActivity(25);
  const updateItem = useUpdateItem();
  const linkItemToContext = useLinkItemToContext();

  const [triageTargetItem, setTriageTargetItem] = useState<ItemSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const continueItems = continueQuery.data ?? [];
  const inboxItems = inboxQuery.data ?? [];
  const activities = activityQuery.data ?? [];

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([
      continueQuery.refetch(),
      inboxQuery.refetch(),
      activityQuery.refetch(),
    ]);
    setRefreshing(false);
  };

  const handleAssignContext = async (context: Context) => {
    if (!triageTargetItem) return;
    await linkItemToContext.mutateAsync({
      itemId: triageTargetItem.id,
      contextId: context.id,
      promoteToActive: true,
    });
    triggerHapticSuccess();
    setTriageTargetItem(null);
  };

  const handleArchiveItem = async (item: ItemSummary) => {
    await updateItem.mutateAsync({
      id: item.id,
      data: { status: 'archived' },
    });
    triggerHapticSuccess();
  };

  const handleActivityPress = (entry: ActivityLogEntry) => {
    if (entry.item_id) {
      triggerHapticLight();
      router.push(`/item/${entry.item_id}`);
    } else if (entry.context_id) {
      triggerHapticLight();
      router.push(`/context/${entry.context_id}`);
    }
  };

  return (
    <View style={styles.screen}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: COMMAND_BAR_CLEARANCE + insets.bottom }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.accent}
          />
        }
      >
        {/* Continue Strip */}
        {continueItems.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>CONTINUE</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.continueRow}
            >
              {continueItems.map((entry) => (
                <Pressable
                  key={`${entry.kind}-${entry.id}`}
                  style={({ pressed }) => [
                    styles.continueCard,
                    pressed && styles.rowPressed,
                  ]}
                  onPress={() => {
                    triggerHapticLight();
                    router.push(
                      entry.kind === 'context'
                        ? `/context/${entry.id}`
                        : `/item/${entry.id}`,
                    );
                  }}
                >
                  <View style={styles.continueTop}>
                    {entry.kind === 'context' ? (
                      <View
                        style={[
                          styles.ctxDot,
                          { backgroundColor: entry.accentColor ?? colors.accent },
                        ]}
                      />
                    ) : (
                      <ItemTypeIcon type={entry.itemType ?? 'note'} size={12} color={colors.accent} />
                    )}
                    <Text style={styles.continueSub} numberOfLines={1}>
                      {entry.subtitle}
                    </Text>
                  </View>
                  <Text style={styles.continueTitle} numberOfLines={2}>
                    {entry.title}
                  </Text>
                  <Text style={styles.continueTime} numberOfLines={1}>
                    {entry.kind === 'item' && provenanceMap[entry.id]
                      ? `Synced from ${provenanceMap[entry.id]}`
                      : formatRelativeTime(entry.timestamp)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        {/* Inbox Triage Queue */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitleRow}>
              <Inbox size={13} color={colors.accent} />
              <Text style={styles.sectionLabel}>INBOX TRIAGE</Text>
            </View>
            <Text style={styles.countBadge}>{inboxItems.length}</Text>
          </View>

          {inboxItems.length === 0 ? (
            <View style={styles.clearInboxRow}>
              <Text style={styles.clearInboxText}>
                Inbox clear — use + in the Command Bar to capture
              </Text>
            </View>
          ) : (
            <View style={styles.cardList}>
              {inboxItems.map((item) => (
                <InboxTriageRow
                  key={item.id}
                  item={item}
                  onOpen={() => {
                    triggerHapticLight();
                    router.push(`/item/${item.id}`);
                  }}
                  onAssignContext={() => setTriageTargetItem(item)}
                  onArchive={() => void handleArchiveItem(item)}
                />
              ))}
            </View>
          )}
        </View>

        {/* Activity Stream */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitleRow}>
              <Activity size={13} color={colors.textSecondary} />
              <Text style={styles.sectionLabel}>ACTIVITY STREAM</Text>
            </View>
            <Text style={styles.countBadge}>{activities.length}</Text>
          </View>

          {activities.length === 0 ? (
            <View style={styles.clearInboxRow}>
              <Text style={styles.clearInboxText}>
                No activity recorded yet. Capture a note or create a Context to begin.
              </Text>
            </View>
          ) : (
            <View style={styles.cardList}>
              {activities.map((entry) => {
                const navigable = Boolean(entry.item_id || entry.context_id);
                return (
                  <Pressable
                    key={entry.id}
                    style={({ pressed }) => [
                      styles.activityRow,
                      navigable && pressed && styles.rowPressed,
                    ]}
                    onPress={() => handleActivityPress(entry)}
                    disabled={!navigable}
                  >
                    <View style={styles.activityDot} />
                    <View style={styles.activityBody}>
                      <Text style={styles.activitySummary} numberOfLines={2}>
                        {entry.summary}
                      </Text>
                      <Text style={styles.monoMeta}>
                        {entry.event_type} · {formatRelativeTime(entry.created_at)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      <CommandBarPill />

      <ContextPickerModal
        visible={Boolean(triageTargetItem)}
        title={
          triageTargetItem
            ? `Assign "${triageTargetItem.title}"`
            : 'Assign Context'
        }
        onClose={() => setTriageTargetItem(null)}
        onSelect={(ctx) => void handleAssignContext(ctx)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.xl,
    paddingBottom: COMMAND_BAR_CLEARANCE,
  },
  section: {
    gap: spacing.sm,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1.1,
  },
  countBadge: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  continueRow: {
    gap: spacing.sm,
  },
  continueCard: {
    width: 158,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 6,
  },
  continueTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ctxDot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
  },
  continueSub: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 10.5,
  },
  continueTitle: {
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
    lineHeight: 18,
  },
  continueTime: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    marginTop: 'auto',
  },
  clearInboxRow: {
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    backgroundColor: colors.surface,
  },
  clearInboxText: {
    color: colors.textSecondary,
    fontSize: 12.5,
    fontFamily: fonts.mono,
  },
  cardList: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    overflow: 'hidden',
  },
  inboxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
  rowPressed: {
    backgroundColor: colors.surfaceElevated,
  },
  inboxMain: {
    flex: 1,
    gap: 3,
  },
  inboxTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  inboxTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  inboxPreview: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  monoMeta: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10.5,
  },
  inboxQuickActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconActionBtn: {
    padding: 7,
    borderRadius: radii.sm,
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
  },
  swipeAssignAction: {
    backgroundColor: colors.accent,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    gap: 4,
  },
  swipeArchiveAction: {
    backgroundColor: colors.surfaceElevated,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    gap: 4,
  },
  swipeActionText: {
    color: colors.textPrimary,
    fontSize: 11,
    fontFamily: fonts.mono,
    fontWeight: '600',
  },
  activityRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  activityDot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    marginTop: 6,
  },
  activityBody: {
    flex: 1,
    gap: 3,
  },
  activitySummary: {
    color: colors.textPrimary,
    fontSize: 13,
    lineHeight: 18,
  },
});
