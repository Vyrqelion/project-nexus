import type { GroundedWorkflowResult, ProposedAction, ProposedMemory } from '@nexus/ai-core';
import type { ItemType } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  CheckSquare,
  Edit3,
  Plus,
  Sparkles,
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
import { GroundedResultCard } from '../../src/components/GroundedResultCard';
import { ItemTypeIcon } from '../../src/components/ItemTypeIcon';
import { DIAGNOSTICS_QUERY_KEY } from '../../src/hooks/useDiagnostics';
import {
  nexusQueryKeys,
  useContextDetail,
  useCreateItem,
  useDeleteContext,
  useLinkItemToContext,
  useUpdateContext,
} from '../../src/hooks/useNexusData';
import {
  executeProposedAction,
  runSummarizeContext,
} from '../../src/services/aiRuntimeService';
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
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const markedRef = useRef<string | null>(null);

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

  const handleSummarizeContext = async () => {
    if (!engine || !context || aiBusy) return;
    triggerHapticLight();
    setAiBusy(true);
    setAiError(null);
    try {
      const res = await runSummarizeContext(engine, context.id);
      setAiResult(res);
      triggerHapticSuccess();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to summarize context');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSaveSummaryNote = async () => {
    if (!context || !aiResult) return;
    const citationsMd =
      aiResult.response.citedFacts.length > 0
        ? `\n\n### Citations\n${aiResult.response.citedFacts
            .map((c) => `- ${c.fact} ([[${c.itemTitle}]])`)
            .join('\n')}`
        : '';
    const created = await createItem.mutateAsync({
      type: 'note',
      title: `${context.name} — Summary`,
      body_md: `${aiResult.response.answer}${citationsMd}`,
      status: 'active',
      tags: ['summary'],
    });
    await linkItemToContext.mutateAsync({
      itemId: created.id,
      contextId: context.id,
      promoteToActive: false,
    });
    triggerHapticSuccess();
  };

  const handleApproveAction = async (action: ProposedAction) => {
    if (!engine || !context) return;
    await executeProposedAction(engine, action, undefined, context.id);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
      queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
    ]);
    triggerHapticSuccess();
  };

  const handleSaveMemory = async (mem: ProposedMemory) => {
    if (!engine) return;
    await engine.repos.memories.create({
      content: mem.factText,
      tier: 'derived',
      approvalStatus: 'pending',
      sourceItemIds: mem.sourceItemId ? [mem.sourceItemId] : [],
    });
    await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
    triggerHapticSuccess();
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
        <Pressable onPress={() => router.back()} style={styles.navIconBtn} hitSlop={8}>
          <ArrowLeft size={19} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.navSlug} numberOfLines={1}>
          @{context.slug}
        </Text>
        <View style={styles.navRight}>
          <Pressable onPress={handleOpenEdit} style={styles.navIconBtn} hitSlop={8}>
            <Edit3 size={17} color={colors.textSecondary} />
          </Pressable>
          <Pressable onPress={handleDelete} style={styles.navIconBtn} hitSlop={8}>
            <Trash2 size={17} color={colors.danger} />
          </Pressable>
        </View>
      </View>

      <FlatList
        removeClippedSubviews
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        data={filteredItems}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: Math.max(insets.bottom, 20) + 28 },
        ]}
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

            {/* Compact Horizontal Action Row */}
            <View style={styles.quickRow}>
              <Pressable
                style={styles.quickBtn}
                onPress={() => void handleQuickCreate('note')}
              >
                <Plus size={13} color={colors.accent} />
                <StickyNote size={13} color={colors.accent} />
                <Text style={styles.quickBtnText}>Add Note</Text>
              </Pressable>
              <Pressable
                style={styles.quickBtn}
                onPress={() => void handleQuickCreate('task')}
              >
                <CheckSquare size={13} color={colors.success} />
                <Text style={styles.quickBtnText}>+ Task</Text>
              </Pressable>
              <Pressable
                style={[styles.quickBtn, styles.quickBtnAi, aiBusy && { opacity: 0.6 }]}
                onPress={() => void handleSummarizeContext()}
                disabled={aiBusy}
              >
                {aiBusy ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Sparkles size={13} color={colors.accent} />
                )}
                <Text style={styles.quickBtnText}>
                  {aiBusy ? 'Summarizing...' : 'Summarize'}
                </Text>
              </Pressable>
            </View>

            {aiError ? <Text style={styles.aiErrorText}>{aiError}</Text> : null}

            {aiResult ? (
              <View style={{ marginTop: 4 }}>
                <GroundedResultCard
                  result={aiResult}
                  onPressCitation={(itemId) => router.push(`/item/${itemId}`)}
                  onApproveAction={handleApproveAction}
                  onSaveMemory={handleSaveMemory}
                  primaryFooterAction={{
                    label: 'Save Summary Note to Context',
                    onPress: handleSaveSummaryNote,
                  }}
                />
              </View>
            ) : null}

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
            {item.preview_text ? (
              <Text style={styles.itemPreview} numberOfLines={2}>
                {item.preview_text.replace(/\s+/g, ' ').trim()}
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
              <Pressable style={styles.modalSave} onPress={() => void handleSaveEdit()}>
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
  screen: { flex: 1, backgroundColor: colors.canvas },
  centerScreen: {
    flex: 1,
    backgroundColor: colors.canvas,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  missingTitle: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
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
  backFallbackText: { color: colors.textPrimary, fontSize: 13.5 },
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
    padding: 9,
    borderRadius: radii.sm,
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
    gap: 10,
  },
  listContent: {
    padding: spacing.lg,
    gap: spacing.sm,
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
  dot: { width: 12, height: 12, borderRadius: radii.pill },
  ctxTitle: { color: colors.textPrimary, fontSize: 22, fontWeight: '700' },
  ctxDesc: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  ctxMeta: { color: colors.textMuted, fontFamily: fonts.mono, fontSize: 11.5 },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  quickBtnAi: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  quickBtnText: {
    color: colors.textPrimary,
    fontSize: 12.5,
    fontWeight: '500',
  },
  aiErrorText: {
    color: colors.danger,
    fontSize: 12,
  },
  filterStrip: { gap: spacing.sm, paddingTop: spacing.sm },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  filterChipActive: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  filterChipText: { color: colors.textSecondary, fontFamily: fonts.mono, fontSize: 11.5 },
  filterChipTextActive: { color: colors.textPrimary, fontWeight: '600' },
  emptyBox: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.lg,
  },
  emptyText: { color: colors.textSecondary, fontSize: 13 },
  itemRow: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 6,
  },
  rowPressed: { backgroundColor: colors.surfaceElevated },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  itemTitle: { flex: 1, color: colors.textPrimary, fontSize: 14.5, fontWeight: '600' },
  itemTime: { color: colors.textMuted, fontFamily: fonts.mono, fontSize: 10.5 },
  itemPreview: { color: colors.textSecondary, fontSize: 12.5, lineHeight: 18 },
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
  modalTitle: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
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
  modalMultiline: { minHeight: 72, textAlignVertical: 'top' },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  modalCancel: { paddingHorizontal: 14, paddingVertical: 9 },
  modalCancelText: { color: colors.textSecondary, fontSize: 13.5 },
  modalSave: {
    backgroundColor: colors.accent,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radii.md,
  },
  modalSaveText: { color: colors.textPrimary, fontSize: 13.5, fontWeight: '600' },
});
