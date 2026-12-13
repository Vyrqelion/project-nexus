import type { ListItemsFilter } from '@nexus/core-schema';
import { useRouter } from 'expo-router';
import { ChevronRight, Plus } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommandBarPill } from '../../src/components/CommandBarPill';
import { ItemTypeIcon } from '../../src/components/ItemTypeIcon';
import { NewContextModal } from '../../src/components/NewContextModal';
import {
  useContexts,
  useCreateItem,
  useItems,
} from '../../src/hooks/useNexusData';
import { useUiStore, type LibraryFilter } from '../../src/store/uiStore';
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

const LIBRARY_FILTERS: readonly { id: LibraryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'task', label: 'Tasks' },
  { id: 'bookmark', label: 'Bookmarks' },
  { id: 'snippet', label: 'Snippets' },
  { id: 'file', label: 'Files' },
  { id: 'archived', label: 'Archived' },
];

export default function VaultScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const segment = useUiStore((s) => s.vaultSegment);
  const setSegment = useUiStore((s) => s.setVaultSegment);
  const libraryFilter = useUiStore((s) => s.libraryFilter);
  const setLibraryFilter = useUiStore((s) => s.setLibraryFilter);

  const [showNewContext, setShowNewContext] = useState(false);

  const contextsQuery = useContexts();
  const createItem = useCreateItem();

  const itemQueryFilter = useMemo<ListItemsFilter>(() => {
    if (libraryFilter === 'all') return { limit: 150 };
    if (libraryFilter === 'archived') return { status: 'archived', limit: 150 };
    return { type: libraryFilter, limit: 150 };
  }, [libraryFilter]);

  const itemsQuery = useItems(itemQueryFilter);
  const contexts = contextsQuery.data ?? [];
  const items = itemsQuery.data ?? [];

  const handleHeaderNew = async () => {
    triggerHapticLight();
    if (segment === 'contexts') {
      setShowNewContext(true);
    } else {
      const created = await createItem.mutateAsync({
        type: libraryFilter === 'task' ? 'task' : 'note',
        title: libraryFilter === 'task' ? 'Untitled Task' : 'Untitled Note',
        body_md: '',
        status: 'active',
      });
      triggerHapticSuccess();
      router.push(`/item/${created.id}`);
    }
  };

  return (
    <View style={styles.screen}>
      {/* Segmented Control + New Action */}
      <View style={styles.topBar}>
        <View style={styles.segmented}>
          <Pressable
            style={[
              styles.segmentBtn,
              segment === 'contexts' && styles.segmentBtnActive,
            ]}
            onPress={() => {
              triggerHapticLight();
              setSegment('contexts');
            }}
          >
            <Text
              style={[
                styles.segmentText,
                segment === 'contexts' && styles.segmentTextActive,
              ]}
            >
              Contexts ({contexts.length})
            </Text>
          </Pressable>

          <Pressable
            style={[
              styles.segmentBtn,
              segment === 'library' && styles.segmentBtnActive,
            ]}
            onPress={() => {
              triggerHapticLight();
              setSegment('library');
            }}
          >
            <Text
              style={[
                styles.segmentText,
                segment === 'library' && styles.segmentTextActive,
              ]}
            >
              Library ({items.length})
            </Text>
          </Pressable>
        </View>

        <Pressable
          style={styles.newActionBtn}
          onPress={() => void handleHeaderNew()}
          disabled={createItem.isPending}
        >
          <Plus size={15} color={colors.textPrimary} />
          <Text style={styles.newActionText}>New</Text>
        </Pressable>
      </View>

      {segment === 'contexts' ? (
        <FlatList
          data={contexts}
          keyExtractor={(c) => c.id}
          contentContainerStyle={[styles.listContent, { paddingBottom: COMMAND_BAR_CLEARANCE + insets.bottom }]}
          ListEmptyComponent={
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>No Contexts Yet</Text>
              <Text style={styles.emptySub}>
                Contexts group notes, tasks, files, and snippets around a project or focus area.
              </Text>
              <Pressable
                style={styles.emptyBtn}
                onPress={() => setShowNewContext(true)}
              >
                <Plus size={15} color={colors.textPrimary} />
                <Text style={styles.emptyBtnText}>Create First Context</Text>
              </Pressable>
            </View>
          }
          renderItem={({ item: ctx }) => (
            <Pressable
              style={({ pressed }) => [
                styles.contextRow,
                pressed && styles.rowPressed,
              ]}
              onPress={() => {
                triggerHapticLight();
                router.push(`/context/${ctx.id}`);
              }}
            >
              <View style={[styles.ctxDot, { backgroundColor: ctx.color_token }]} />
              <View style={styles.ctxBody}>
                <Text style={styles.ctxName}>{ctx.name}</Text>
                <Text style={styles.ctxMeta}>
                  @{ctx.slug} · {ctx.itemCount} {ctx.itemCount === 1 ? 'item' : 'items'} · opened{' '}
                  {formatRelativeTime(ctx.last_opened_at)}
                </Text>
              </View>
              <ChevronRight size={16} color={colors.textMuted} />
            </Pressable>
          )}
        />
      ) : (
        <View style={styles.libraryContainer}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterStrip}
            style={styles.filterScroll}
          >
            {LIBRARY_FILTERS.map((chip) => {
              const active = libraryFilter === chip.id;
              return (
                <Pressable
                  key={chip.id}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => {
                    triggerHapticLight();
                    setLibraryFilter(chip.id);
                  }}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      active && styles.filterChipTextActive,
                    ]}
                  >
                    {chip.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <FlatList
            data={items}
            keyExtractor={(item) => item.id}
            removeClippedSubviews
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            windowSize={7}
            contentContainerStyle={[styles.listContent, { paddingBottom: COMMAND_BAR_CLEARANCE + insets.bottom }]}
            ListEmptyComponent={
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No Items Match Filter</Text>
                <Text style={styles.emptySub}>
                  Capture via + in the Command Bar or tap + New above to create an item.
                </Text>
              </View>
            }
            renderItem={({ item }) => (
              <Pressable
                style={({ pressed }) => [
                  styles.itemRow,
                  pressed && styles.rowPressed,
                ]}
                onPress={() => {
                  triggerHapticLight();
                  router.push(`/item/${item.id}`);
                }}
              >
                <View style={styles.itemTop}>
                  <ItemTypeIcon type={item.type} size={14} color={colors.accent} />
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={styles.itemTime}>
                    {formatRelativeTime(item.updated_at)}
                  </Text>
                </View>
                {item.preview_text ? (
                  <Text style={styles.itemPreview} numberOfLines={2}>
                    {item.preview_text.replace(/\s+/g, ' ').trim()}
                  </Text>
                ) : null}
                <View style={styles.itemFooter}>
                  <Text style={styles.statusChip}>{item.status}</Text>
                  {item.pinned ? <Text style={styles.pinnedChip}>pinned</Text> : null}
                </View>
              </Pressable>
            )}
          />
        </View>
      )}

      <CommandBarPill />

      <NewContextModal
        visible={showNewContext}
        onClose={() => setShowNewContext(false)}
        onCreated={(created) => {
          router.push(`/context/${created.id}`);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  segmented: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: radii.sm + 1,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segmentText: {
    color: colors.textSecondary,
    fontSize: 12.5,
    fontWeight: '500',
  },
  segmentTextActive: {
    color: colors.textPrimary,
    fontWeight: '600',
  },
  newActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
  newActionText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  libraryContainer: {
    flex: 1,
  },
  filterScroll: {
    flexGrow: 0,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filterStrip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    gap: spacing.sm,
  },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  filterChipActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  filterChipText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: fonts.mono,
  },
  filterChipTextActive: {
    color: colors.textPrimary,
    fontWeight: '600',
  },
  listContent: {
    padding: spacing.lg,
    gap: spacing.sm,
    paddingBottom: COMMAND_BAR_CLEARANCE,
  },
  contextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  rowPressed: {
    backgroundColor: colors.surfaceElevated,
  },
  ctxDot: {
    width: 10,
    height: 10,
    borderRadius: radii.pill,
  },
  ctxBody: {
    flex: 1,
    gap: 3,
  },
  ctxName: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  ctxMeta: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  itemRow: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 6,
  },
  itemTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  itemTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 14.5,
    fontWeight: '600',
  },
  itemTime: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10.5,
  },
  itemPreview: {
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  itemFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusChip: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    textTransform: 'uppercase',
  },
  pinnedChip: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 10,
    textTransform: 'uppercase',
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.md,
  },
  emptyTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  emptySub: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radii.md,
  },
  emptyBtnText: {
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
});
