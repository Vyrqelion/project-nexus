import type { ItemType } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  CheckSquare,
  Edit3,
  Plus,
  StickyNote,
  Trash2,
} from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ItemTypeIcon } from '../../src/components/ItemTypeIcon';
import {
  nexusQueryKeys,
  useContextDetail,
  useCreateItem,
  useDeleteContext,
  useLinkItemToContext,
  useUpdateContext,
} from '../../src/hooks/useNexusData';
import { useNexusStore } from '../../src/store/useNexusStore';
import { colors, fonts, radii, spacing } from '../../src/theme/tokens';
import {
  formatRelativeTime,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../src/utils/formatters';

const TYPE_FILTERS: readonly { id: 'all' | ItemType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'task', label: 'Tasks' },
  { id: 'bookmark', label: 'Bookmarks' },
  { id: 'snippet', label: 'Snippets' },
  { id: 'file', label: 'Files' },
];

export default function ContextDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  const { data, isLoading } = useContextDetail(id);
  const createItem = useCreateItem();
  const linkItemToContext = useLinkItemToContext();
  const updateContext = useUpdateContext();
  const deleteContext = useDeleteContext();

  const [typeFilter, setTypeFilter] = useState<'all' | ItemType>('all');
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const markedRef = useRef<string | null>(null);

  // Mark context as opened once per visit so it rises in the Now Continue strip
  useEffect(() => {
    if (!engine || !id || !data?.context || markedRef.current === id) return;
    markedRef.current = id;
    void engine.repos.contexts
      .markOpened(id)
      .then(() => queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }))
      .catch(() => {});
  }, [engine, id, data?.context, queryClient]);

  const context = data?.context ?? null;
  const allItems = data?.items ?? [];

  const filteredItems = useMemo(() => {
    if (typeFilter === 'all') return allItems;
    return allItems.filter((item) => item.type === typeFilter);
  }, [allItems, typeFilter]);

  const handleQuickCreate = async (type: 'note' | 'task') => {
    if (!context) return;
    triggerHapticLight();
    const created = await createItem.mutateAsync({
      type,
      title: type === 'task' ? 'Untitled Task' : 'Untitled Note',
      body_md: '',
      status: 'active',
    });
    await linkItemToContext.mutateAsync({
      itemId: created.id,
      contextId: context.id,
      promoteToActive: false,
    });
    triggerHapticSuccess();
    router.push(`/item/${created.id}`);
  };

  const handleOpenEdit = () => {
    if (!context) return;
    setEditName(context.name);
    setEditDescription(context.description);
    setEditOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!context || !editName.trim()) return;
    await updateContext.mutateAsync({
      id: context.id,
      data: {
        name: editName.trim(),
        description: editDescription.trim(),
      },
    });
    triggerHapticSuccess();
    setEditOpen(false);
  };

  const handleDelete = () => {
    if (!context) return;
    Alert.alert(
      'Delete Context',
      `Soft-delete "${context.name}"? Linked items will remain safe in your Vault.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void deleteContext.mutateAsync(context.id).then(() => {
              router.back();
            });
          },
        },
      ],
    );
  };

  if (isLoading) {
    return (
      <View style={[styles.centerScreen, { paddingTop: insets.top }]}>
        <ActivityIndicator size="small" color={colors.accent} />
      </View>
    );
  }

  if (!context) {
    return (
      <View style={[styles.centerScreen, { paddingTop: insets.top }]}>
        <Text style={styles.missingTitle}>Context not found or deleted</Text>
        <Pressable style={styles.backFallbackBtn} onPress={() => router.back()}>
          <ArrowLeft size={15} color={colors.textPrimary} />
          <Text style={styles.backFallbackText}>Go Back</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Top Nav Bar */}
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()} style={styles.navIconBtn}>
          <ArrowLeft size={19} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.navSlug} numberOfLines={1}>
          @{context.slug}
        </Text>
        <View style={styles.navRight}>
          <Pressable onPress={handleOpenEdit} style={styles.navIconBtn}>
            <Edit3 size={17} color={colors.textSecondary} />
          </Pressable>
          <Pressable onPress={handleDelete} style={styles.navIconBtn}>
            <Trash2 size={17} color={colors.danger} />
          </Pressable>
        </View>
      </View>

      <FlatList
        data={filteredItems}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <View style={styles.titleRow}>
              <View style={[styles.dot, { backgroundColor: context.color_token }]} />
              <Text style={styles.ctxTitle}>{context.name}</Text>
            </View>
            {context.description ? (
              <Text style={styles.ctxDesc}>{context.description}</Text>
            ) : null}
            <Text style={styles.ctxMeta}>
              {allItems.length} {allItems.length === 1 ? 'item' : 'items'} · last opened{' '}
              {formatRelativeTime(context.last_opened_at)}
            </Text>

            {/* Inline Quick Create in Context */}
            <View style={styles.quickRow}>
              <Pressable
                style={styles.quickBtn}
                onPress={() => void handleQuickCreate('note')}
              >
                <Plus size={14} color={colors.accent} />
                <StickyNote size={14} color={colors.accent} />
                <Text style={styles.quickBtnText}>Add Note to @{context.slug}</Text>
              </Pressable>
              <Pressable
                style={styles.quickBtn}
                onPress={() => void handleQuickCreate('task')}
              >
                <CheckSquare size={14} color={colors.success} />
                <Text style={styles.quickBtnText}>+ Task</Text>
              </Pressable>
            </View>

            {/* Type Filter Strip */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterStrip}
            >
              {TYPE_FILTERS.map((f) => {
                const active = typeFilter === f.id;
                return (
                  <Pressable
                    key={f.id}
                    style={[styles.filterChip, active && styles.filterChipActive]}
                    onPress={() => setTypeFilter(f.id)}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        active && styles.filterChipTextActive,
                      ]}
                    >
                      {f.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        }
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              No items in @{context.slug} for this filter yet.
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [styles.itemRow, pressed && styles.rowPressed]}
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
              <Text style={styles.itemTime}>{formatRelativeTime(item.updated_at)}</Text>
            </View>
            {item.body_md ? (
              <Text style={styles.itemPreview} numberOfLines={2}>
                {item.body_md.replace(/\s+/g, ' ').trim()}
              </Text>
            ) : null}
          </Pressable>
        )}
      />

      {/* Edit Context Modal */}
      <Modal
        visible={editOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setEditOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setEditOpen(false)} />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Edit Context</Text>
            <TextInput
              style={styles.modalInput}
              value={editName}
              onChangeText={setEditName}
              placeholder="Context name"
              placeholderTextColor={colors.textMuted}
            />
            <TextInput
              style={[styles.modalInput, styles.modalMultiline]}
              value={editDescription}
              onChangeText={setEditDescription}
              placeholder="Description"
              placeholderTextColor={colors.textMuted}
              multiline
            />
            <View style={styles.modalBtns}>
              <Pressable style={styles.modalCancel} onPress={() => setEditOpen(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.modalSave}
                onPress={() => void handleSaveEdit()}
              >
                <Text style={styles.modalSaveText}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  centerScreen: {
    flex: 1,
    backgroundColor: colors.canvas,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  missingTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  backFallbackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radii.md,
  },
  backFallbackText: {
    color: colors.textPrimary,
    fontSize: 13.5,
  },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  navIconBtn: {
    padding: 6,
  },
  navSlug: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 13,
    textAlign: 'center',
  },
  navRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  listContent: {
    padding: spacing.lg,
    gap: spacing.sm,
    paddingBottom: 40,
  },
  headerBlock: {
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: radii.pill,
  },
  ctxTitle: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: '700',
  },
  ctxDesc: {
    color: colors.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  ctxMeta: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  quickBtnText: {
    color: colors.textPrimary,
    fontSize: 12.5,
    fontWeight: '500',
  },
  filterStrip: {
    gap: spacing.sm,
    paddingTop: spacing.sm,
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
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  filterChipTextActive: {
    color: colors.textPrimary,
    fontWeight: '600',
  },
  emptyBox: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.lg,
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  itemRow: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 6,
  },
  rowPressed: {
    backgroundColor: colors.surfaceElevated,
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
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.backdrop,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  modalTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  modalInput: {
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 14,
  },
  modalMultiline: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  modalBtns: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  modalCancel: {
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  modalCancelText: {
    color: colors.textSecondary,
    fontSize: 13.5,
  },
  modalSave: {
    backgroundColor: colors.accent,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radii.md,
  },
  modalSaveText: {
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
});
