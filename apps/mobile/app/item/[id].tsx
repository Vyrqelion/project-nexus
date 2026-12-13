import type { GroundedWorkflowResult, ProposedAction, ProposedMemory } from '@nexus/ai-core';
import type { Context, Edge, ItemAttachment, ItemStatus } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Sharing from 'expo-sharing';
import { NexusSaf } from '../../modules/nexus-saf/src';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  AtSign,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Eye,
  Hash,
  Link2,
  Pencil,
  Pin,
  Plus,
  Sparkles,
  Square,
  AlertTriangle,
  Download,
  ExternalLink,
  FileText,
  Trash2,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ContextPickerModal } from '../../src/components/ContextPickerModal';
import { GroundedResultCard } from '../../src/components/GroundedResultCard';
import { ItemTypeIcon } from '../../src/components/ItemTypeIcon';
import { DIAGNOSTICS_QUERY_KEY } from '../../src/hooks/useDiagnostics';
import {
  nexusQueryKeys,
  useAddTag,
  useCreateItem,
  useDeleteItem,
  useItemConnections,
  useItemDetail,
  useItems,
  useLinkItemToContext,
  useRemoveTag,
  useSyncWikiLinks,
  useUnlinkItemFromContext,
  useUpdateItem,
} from '../../src/hooks/useNexusData';
import { executeProposedAction, runExtractTasksAndTags, runSummarizeItem } from '../../src/services/aiRuntimeService';
import { downloadAttachmentFromPeer } from '../../src/services/lanSyncService';
import { useNexusStore } from '../../src/store/useNexusStore';
import { colors, fonts, radii, spacing } from '../../src/theme/tokens';
import {
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../src/utils/formatters';

const STATUS_CYCLE: readonly ItemStatus[] = ['inbox', 'active', 'archived'];

interface ActiveWikiTrigger {
  startIndex: number;
  query: string;
}

function detectOpenWikiTrigger(text: string): ActiveWikiTrigger | null {
  const openIdx = text.lastIndexOf('[[');
  if (openIdx === -1) return null;
  const after = text.slice(openIdx + 2);
  if (after.includes(']]') || after.includes('\n')) return null;
  return { startIndex: openIdx, query: after };
}

function MarkdownReadView({
  markdown,
  onPressWikiLink,
}: {
  markdown: string;
  onPressWikiLink: (title: string) => void;
}) {
  if (!markdown.trim()) {
    return <Text style={styles.emptyMarkdown}>No content yet. Switch to Edit to write.</Text>;
  }

  const lines = markdown.split(/\r?\n/);

  return (
    <View style={styles.mdContainer}>
      {lines.map((line, lineIdx) => {
        let lineStyle: TextStyle = styles.mdParagraph;
        let displayLine = line;

        if (line.startsWith('### ')) {
          lineStyle = styles.mdH3;
          displayLine = line.slice(4);
        } else if (line.startsWith('## ')) {
          lineStyle = styles.mdH2;
          displayLine = line.slice(3);
        } else if (line.startsWith('# ')) {
          lineStyle = styles.mdH1;
          displayLine = line.slice(2);
        } else if (/^\s*[-*]\s+/.test(line)) {
          displayLine = `• ${line.replace(/^\s*[-*]\s+/, '')}`;
        }

        // Tokenize [[Wiki-Links]] inside each line
        const parts: { text: string; wikiTarget?: string }[] = [];
        const regex = /\[\[([^[\]]+?)\]\]/g;
        let last = 0;
        let m: RegExpExecArray | null;
        while ((m = regex.exec(displayLine)) !== null) {
          if (m.index > last) {
            parts.push({ text: displayLine.slice(last, m.index) });
          }
          const rawInside = m[1] ?? '';
          const pipeIdx = rawInside.indexOf('|');
          const target = (pipeIdx === -1 ? rawInside : rawInside.slice(0, pipeIdx)).trim();
          const label = (pipeIdx === -1 ? rawInside : rawInside.slice(pipeIdx + 1)).trim();
          parts.push({ text: label || target, wikiTarget: target });
          last = m.index + m[0].length;
        }
        if (last < displayLine.length) {
          parts.push({ text: displayLine.slice(last) });
        }

        if (parts.length === 0) {
          return <View key={lineIdx} style={styles.mdSpacer} />;
        }

        return (
          <Text key={lineIdx} style={lineStyle}>
            {parts.map((part, pIdx) =>
              part.wikiTarget ? (
                <Text
                  key={pIdx}
                  style={styles.wikiLinkSpan}
                  onPress={() => onPressWikiLink(part.wikiTarget!)}
                >
                  [[{part.text}]]
                </Text>
              ) : (
                <Text key={pIdx}>{part.text}</Text>
              ),
            )}
          </Text>
        );
      })}
    </View>
  );
}

export default function ItemDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  const detailQuery = useItemDetail(id);
  const connectionsQuery = useItemConnections(id);
  const allItemsQuery = useItems({ limit: 150 });
  const fileMetaQuery = useQuery<{ attachments: ItemAttachment[]; duplicateEdges: Edge[] }>({
    queryKey: ['nexus', 'item-file-meta', id ?? ''],
    queryFn: async () => {
      if (!engine || !id) return { attachments: [], duplicateEdges: [] };
      const [attachments, duplicateEdges] = await Promise.all([
        engine.repos.items.getAttachmentsForItem(id),
        engine.repos.edges.getOutgoing(id, 'duplicate_of'),
      ]);
      return { attachments, duplicateEdges };
    },
    enabled: Boolean(engine && id),
  });
  const attachments = fileMetaQuery.data?.attachments ?? [];
  const primaryAttachment = attachments[0] ?? null;
  const duplicateEdges = fileMetaQuery.data?.duplicateEdges ?? [];
  const [extractedPreviewOpen, setExtractedPreviewOpen] = useState(false);
  const [extractedCharLimit, setExtractedCharLimit] = useState(4000);
  const [downloadingAttachment, setDownloadingAttachment] = useState(false);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);

  const updateItem = useUpdateItem();
  const deleteItem = useDeleteItem();
  const createItem = useCreateItem();
  const addTag = useAddTag();
  const removeTag = useRemoveTag();
  const linkContext = useLinkItemToContext();
  const unlinkContext = useUnlinkItemFromContext();
  const syncWikiLinks = useSyncWikiLinks();

  const item = detailQuery.data?.item ?? null;
  const tags = detailQuery.data?.tags ?? [];
  const linkedContexts = detailQuery.data?.contexts ?? [];
  const connections = connectionsQuery.data ?? {
    outgoingItems: [],
    incomingItems: [],
    contexts: [],
  };

  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [hydratedId, setHydratedId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'dirty'>('saved');
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [showContextPicker, setShowContextPicker] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const [aiBusy, setAiBusy] = useState<'summarize' | 'extract' | null>(null);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [newTagText, setNewTagText] = useState('');

  // Keep latest values in refs so unmount flush never loses edits
  const dirtyRef = useRef(false);
  const titleRef = useRef('');
  const bodyRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (item && hydratedId !== item.id) {
      setTitle(item.title);
      setBodyMd(item.body_md);
      titleRef.current = item.title;
      bodyRef.current = item.body_md;
      dirtyRef.current = false;
      setHydratedId(item.id);
      setSaveState('saved');
    }
  }, [item, hydratedId]);

  const flushSave = useCallback(async () => {
    if (!id || !dirtyRef.current) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const nextTitle = titleRef.current.trim() || 'Untitled';
    const nextBody = bodyRef.current;
    dirtyRef.current = false;
    setSaveState('saving');

    try {
      await updateItem.mutateAsync({
        id,
        data: { title: nextTitle, body_md: nextBody },
      });
      await syncWikiLinks.mutateAsync({ itemId: id, markdown: nextBody });
      setSaveState('saved');
    } catch {
      dirtyRef.current = true;
      setSaveState('dirty');
    }
  }, [id, updateItem, syncWikiLinks]);

  const scheduleAutosave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState('dirty');
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    const delayMs = bodyRef.current.length > 20_000 ? 1200 : 600;
    timerRef.current = setTimeout(() => {
      void flushSave();
    }, delayMs);
  }, [flushSave]);

  // Flush pending edits on unmount so nothing is lost on navigation
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      if (dirtyRef.current) {
        void flushSave();
      }
    };
  }, [flushSave]);

  const handleTitleChange = (val: string) => {
    setTitle(val);
    titleRef.current = val;
    scheduleAutosave();
  };

  const handleBodyChange = (val: string) => {
    setBodyMd(val);
    bodyRef.current = val;
    scheduleAutosave();
  };

  // Debounced `[[` wiki-link autocomplete trigger (>= 800ms on >20k char notes)
  const [wikiTrigger, setWikiTrigger] = useState<ActiveWikiTrigger | null>(null);
  useEffect(() => {
    if (mode !== 'edit') {
      setWikiTrigger(null);
      return;
    }
    const delayMs = bodyMd.length > 20_000 ? 850 : 220;
    const t = setTimeout(() => {
      setWikiTrigger(detectOpenWikiTrigger(bodyMd));
    }, delayMs);
    return () => clearTimeout(t);
  }, [mode, bodyMd]);

  const wikiSuggestions = useMemo(() => {
    if (!wikiTrigger) return [];
    const q = wikiTrigger.query.trim().toLowerCase();
    const candidates = (allItemsQuery.data ?? []).filter((cand) => cand.id !== id);
    if (!q) return candidates.slice(0, 5);
    return candidates
      .filter((cand) => cand.title.toLowerCase().includes(q))
      .slice(0, 5);
  }, [wikiTrigger, allItemsQuery.data, id]);

  const insertWikiSuggestion = (targetTitle: string) => {
    if (!wikiTrigger) return;
    triggerHapticLight();
    const nextBody = `${bodyMd.slice(0, wikiTrigger.startIndex)}[[${targetTitle}]] `;
    handleBodyChange(nextBody);
  };

  const handlePressWikiLinkInRead = async (targetTitle: string) => {
    if (!engine) return;
    const found = await engine.repos.items.findByTitle(targetTitle);
    if (found) {
      triggerHapticLight();
      router.push(`/item/${found.id}`);
      return;
    }

    Alert.alert(
      'Unresolved Wiki-Link',
      `"${targetTitle}" does not exist yet. Create and open it now?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Create & Open',
          onPress: () => {
            void createItem
              .mutateAsync({
                type: 'note',
                title: targetTitle,
                body_md: '',
                status: 'active',
              })
              .then(async (created) => {
                if (id) {
                  await syncWikiLinks.mutateAsync({
                    itemId: id,
                    markdown: bodyRef.current,
                  });
                }
                triggerHapticSuccess();
                router.push(`/item/${created.id}`);
              });
          },
        },
      ],
    );
  };

  const handleCycleStatus = async () => {
    if (!item) return;
    triggerHapticLight();
    const nextIdx = (STATUS_CYCLE.indexOf(item.status) + 1) % STATUS_CYCLE.length;
    await updateItem.mutateAsync({
      id: item.id,
      data: { status: STATUS_CYCLE[nextIdx]! },
    });
  };

  const handleTogglePin = async () => {
    if (!item) return;
    triggerHapticLight();
    await updateItem.mutateAsync({
      id: item.id,
      data: { pinned: !item.pinned },
    });
  };

  const handleToggleTaskDone = async () => {
    if (!item || item.type !== 'task') return;
    triggerHapticSuccess();
    await updateItem.mutateAsync({
      id: item.id,
      data: { status: item.status === 'archived' ? 'active' : 'archived' },
    });
  };

  const handleAddTagSubmit = async () => {
    if (!item) return;
    const clean = newTagText.trim().replace(/^#/, '');
    if (!clean) {
      setAddingTag(false);
      return;
    }
    await addTag.mutateAsync({ itemId: item.id, tagName: clean });
    setNewTagText('');
    setAddingTag(false);
    triggerHapticLight();
  };

  const handleLinkContext = async (ctx: Context) => {
    if (!item) return;
    await linkContext.mutateAsync({
      itemId: item.id,
      contextId: ctx.id,
      promoteToActive: false,
    });
    triggerHapticSuccess();
  };

  const handleRunItemSummarize = async () => {
    if (!engine || !item || aiBusy) return;
    await flushSave();
    triggerHapticLight();
    setAiBusy('summarize');
    setAiError(null);
    try {
      const res = await runSummarizeItem(engine, item.id);
      setAiResult(res);
      triggerHapticSuccess();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to summarize item');
    } finally {
      setAiBusy(null);
    }
  };

  const handleRunItemExtract = async () => {
    if (!engine || !item || aiBusy) return;
    await flushSave();
    triggerHapticLight();
    setAiBusy('extract');
    setAiError(null);
    try {
      const res = await runExtractTasksAndTags(engine, item.id);
      setAiResult(res);
      triggerHapticSuccess();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to extract tasks and tags');
    } finally {
      setAiBusy(null);
    }
  };

  const handleAppendSummaryToNote = async () => {
    if (!aiResult) return;
    const summaryBlock = `\n\n## Summary\n${aiResult.response.answer}`;
    handleBodyChange(`${bodyRef.current.trimEnd()}${summaryBlock}`);
    await flushSave();
    triggerHapticSuccess();
  };

  const handleApproveItemAction = async (action: ProposedAction) => {
    if (!engine || !item) return;
    await executeProposedAction(engine, action, item.id);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
      queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
    ]);
    triggerHapticSuccess();
  };

  const handleSaveItemMemory = async (mem: ProposedMemory) => {
    if (!engine || !item) return;
    await engine.repos.memories.create({
      content: mem.factText,
      tier: 'derived',
      approvalStatus: 'pending',
      sourceItemIds: [item.id],
    });
    await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
    triggerHapticSuccess();
  };

  const handleDelete = () => {
    if (!item) return;
    Alert.alert('Delete Item', `Soft-delete "${item.title}"? It will be removed from FTS5 search.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          dirtyRef.current = false;
          if (timerRef.current) clearTimeout(timerRef.current);
          void deleteItem.mutateAsync(item.id).then(() => {
            router.back();
          });
        },
      },
    ]);
  };

  if (detailQuery.isLoading) {
    return (
      <View style={[styles.centerScreen, { paddingTop: insets.top }]}>
        <ActivityIndicator size="small" color={colors.accent} />
      </View>
    );
  }

  if (!item) {
    return (
      <View style={[styles.centerScreen, { paddingTop: insets.top }]}>
        <Text style={styles.missingTitle}>Item not found or deleted</Text>
        <Pressable style={styles.backFallbackBtn} onPress={() => router.back()}>
          <ArrowLeft size={15} color={colors.textPrimary} />
          <Text style={styles.backFallbackText}>Go Back</Text>
        </Pressable>
      </View>
    );
  }

  const totalConnections =
    connections.outgoingItems.length +
    connections.incomingItems.length +
    connections.contexts.length;

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      {/* Top Toolbar */}
      <View style={styles.navBar}>
        <Pressable
          onPress={() => {
            void flushSave().finally(() => router.back());
          }}
          style={styles.navIconBtn}
        >
          <ArrowLeft size={19} color={colors.textPrimary} />
        </Pressable>

        <View style={styles.navCenter}>
          <Pressable
            onPress={() => void flushSave()}
            style={styles.saveBadge}
          >
            <Text style={styles.saveBadgeText}>
              {saveState === 'saving'
                ? 'Saving...'
                : saveState === 'dirty'
                  ? 'Unsaved · Tap to save'
                  : 'Saved'}
            </Text>
          </Pressable>
        </View>

        <View style={styles.navRight}>
          <Pressable
            onPress={() => {
              triggerHapticLight();
              if (mode === 'edit') void flushSave();
              setMode(mode === 'edit' ? 'read' : 'edit');
            }}
            style={styles.modeToggleBtn}
          >
            {mode === 'edit' ? (
              <Eye size={15} color={colors.textPrimary} />
            ) : (
              <Pencil size={15} color={colors.accent} />
            )}
            <Text style={styles.modeToggleText}>
              {mode === 'edit' ? 'Read' : 'Edit'}
            </Text>
          </Pressable>

          <Pressable onPress={handleDelete} style={styles.navIconBtn}>
            <Trash2 size={17} color={colors.danger} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* Metadata Bar */}
        <View style={styles.metaRow}>
          <View style={styles.typeChip}>
            <ItemTypeIcon type={item.type} size={13} color={colors.accent} />
            <Text style={styles.typeChipText}>{item.type}</Text>
          </View>

          {item.type === 'task' ? (
            <Pressable style={styles.metaBtn} onPress={() => void handleToggleTaskDone()}>
              {item.status === 'archived' ? (
                <CheckSquare size={14} color={colors.success} />
              ) : (
                <Square size={14} color={colors.textSecondary} />
              )}
              <Text style={styles.metaBtnText}>
                {item.status === 'archived' ? 'Done' : 'Open'}
              </Text>
            </Pressable>
          ) : null}

          <Pressable style={styles.metaBtn} onPress={() => void handleCycleStatus()}>
            <Text style={styles.metaBtnText}>{item.status.toUpperCase()}</Text>
          </Pressable>

          <Pressable
            style={[styles.metaBtn, item.pinned && styles.metaBtnActive]}
            onPress={() => void handleTogglePin()}
          >
            <Pin
              size={13}
              color={item.pinned ? colors.accent : colors.textSecondary}
            />
            <Text
              style={[
                styles.metaBtnText,
                item.pinned && { color: colors.accent },
              ]}
            >
              {item.pinned ? 'Pinned' : 'Pin'}
            </Text>
          </Pressable>
        </View>

        {/* Contexts & Tags Chips */}
        <View style={styles.chipsWrap}>
          {linkedContexts.map((ctx) => (
            <View key={ctx.id} style={styles.contextChip}>
              <Pressable
                style={styles.chipInner}
                onPress={() => router.push(`/context/${ctx.id}`)}
              >
                <AtSign size={11} color={ctx.color_token} />
                <Text style={styles.contextChipText}>{ctx.slug}</Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  void unlinkContext.mutateAsync({ itemId: item.id, contextId: ctx.id })
                }
              >
                <X size={11} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}

          <Pressable
            style={styles.addChipBtn}
            onPress={() => setShowContextPicker(true)}
          >
            <Plus size={11} color={colors.accent} />
            <Text style={styles.addChipText}>Link Context</Text>
          </Pressable>

          {tags.map((tag) => (
            <Pressable
              key={tag.id}
              style={styles.tagChip}
              onPress={() =>
                void removeTag.mutateAsync({ itemId: item.id, tagName: tag.name })
              }
            >
              <Hash size={11} color={colors.textSecondary} />
              <Text style={styles.tagChipText}>{tag.name}</Text>
              <X size={10} color={colors.textMuted} />
            </Pressable>
          ))}

          {addingTag ? (
            <View style={styles.inlineTagInputWrap}>
              <TextInput
                style={styles.inlineTagInput}
                value={newTagText}
                onChangeText={setNewTagText}
                placeholder="tag"
                placeholderTextColor={colors.textMuted}
                autoFocus
                autoCapitalize="none"
                returnKeyType="done"
                onSubmitEditing={() => void handleAddTagSubmit()}
                onBlur={() => void handleAddTagSubmit()}
              />
            </View>
          ) : (
            <Pressable
              style={styles.addChipBtn}
              onPress={() => setAddingTag(true)}
            >
              <Plus size={11} color={colors.textSecondary} />
              <Text style={styles.addChipText}>Add Tag</Text>
            </Pressable>
          )}
        </View>

        {/* Compact Intelligence Bar (Phase 3A) */}
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Pressable
              style={[styles.metaBtn, { borderColor: colors.accent, backgroundColor: colors.accentDim }]}
              onPress={() => void handleRunItemSummarize()}
              disabled={aiBusy !== null}
            >
              {aiBusy === 'summarize' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Sparkles size={13} color={colors.accent} />
              )}
              <Text style={[styles.metaBtnText, { color: colors.textPrimary }]}>
                {aiBusy === 'summarize' ? 'Summarizing...' : 'Summarize'}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.metaBtn, { borderColor: colors.borderStrong }]}
              onPress={() => void handleRunItemExtract()}
              disabled={aiBusy !== null}
            >
              {aiBusy === 'extract' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <CheckSquare size={13} color={colors.success} />
              )}
              <Text style={[styles.metaBtnText, { color: colors.textPrimary }]}>
                {aiBusy === 'extract' ? 'Extracting...' : 'Extract Tasks & Tags'}
              </Text>
            </Pressable>
          </View>
          {aiError ? <Text style={{ color: colors.danger, fontSize: 12 }}>{aiError}</Text> : null}
          {aiResult ? (
            <GroundedResultCard
              result={aiResult}
              onPressCitation={(targetId) => {
                if (targetId !== item.id) router.push(`/item/${targetId}`);
              }}
              onApproveAction={handleApproveItemAction}
              onSaveMemory={handleSaveItemMemory}
              primaryFooterAction={
                aiResult.taskType === 'summarize_item'
                  ? { label: 'Append Summary to Note', onPress: handleAppendSummaryToNote }
                  : undefined
              }
            />
          ) : null}
        </View>

        {/* Editable Title */}
        {mode === 'edit' ? (
          <TextInput
            style={styles.titleInput}
            value={title}
            onChangeText={handleTitleChange}
            placeholder="Title"
            placeholderTextColor={colors.textMuted}
            multiline
          />
        ) : (
          <Text style={styles.titleRead}>{title}</Text>
        )}

        {/* Indexed / Attached File Card (Phase 1B-2 / 1C) */}
        {(item.type === 'file' || primaryAttachment) ? (
          <View style={styles.fileCard}>
            <View style={styles.fileCardHeader}>
              <View style={styles.fileCardTitleRow}>
                <FileText size={15} color={colors.accent} />
                <Text style={styles.fileCardTitle}>INDEXED FILE METADATA</Text>
              </View>
              {duplicateEdges.length > 0 ? (
                <View style={styles.dupPill}>
                  <AlertTriangle size={11} color={colors.warning} />
                  <Text style={styles.dupPillText}>Duplicate</Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.fileMetaLine}>
              MIME: {item.mime_type ?? 'application/octet-stream'}
              {primaryAttachment
                ? ` · ${
                    primaryAttachment.byte_size < 1024
                      ? `${primaryAttachment.byte_size} B`
                      : primaryAttachment.byte_size < 1024 * 1024
                        ? `${(primaryAttachment.byte_size / 1024).toFixed(1)} KB`
                        : `${(primaryAttachment.byte_size / (1024 * 1024)).toFixed(2)} MB`
                  }`
                : ''}
            </Text>
            {item.content_hash ? (
              <Text style={styles.fileMetaLine} numberOfLines={1}>
                SHA-256: {item.content_hash.slice(0, 16)}…
              </Text>
            ) : null}

            {(primaryAttachment?.saf_uri || primaryAttachment?.local_path || item.source_uri) ? (
              <Pressable
                style={styles.openFileBtn}
                onPress={() => {
                  const safUri = primaryAttachment?.saf_uri;
                  const localPath = primaryAttachment?.local_path ?? item.source_uri;
                  if (safUri) {
                    if (!NexusSaf.isNativeAvailable) {
                      Alert.alert(
                        'Native Dev Client Required',
                        'Opening Android SAF content URIs requires the installed Android Dev Client APK.',
                      );
                      return;
                    }
                    void NexusSaf.openDocumentUri(safUri, item.mime_type).catch((err) => {
                      Alert.alert(
                        'Unable to Open File',
                        err instanceof Error ? err.message : 'Android could not open this document.',
                      );
                    });
                  } else if (localPath) {
                    void Sharing.shareAsync(localPath, {
                      mimeType: item.mime_type ?? undefined,
                      dialogTitle: item.title,
                    }).catch((err) => {
                      Alert.alert(
                        'Unable to Open File',
                        err instanceof Error ? err.message : 'Unable to open local attachment.',
                      );
                    });
                  }
                }}
              >
                <ExternalLink size={14} color={colors.textPrimary} />
                <Text style={styles.openFileBtnText}>Open Original File</Text>
              </Pressable>
            ) : null}

            {primaryAttachment && primaryAttachment.sha256 && !primaryAttachment.local_path && !item.source_uri ? (
              <View style={{ gap: 6 }}>
                <Pressable
                  style={styles.openFileBtn}
                  disabled={downloadingAttachment}
                  onPress={() => {
                    if (!engine || !primaryAttachment.sha256) return;
                    setDownloadingAttachment(true);
                    setDownloadMsg(null);
                    void downloadAttachmentFromPeer(
                      primaryAttachment.id,
                      primaryAttachment.sha256,
                      engine,
                    )
                      .then(async () => {
                        await queryClient.invalidateQueries({
                          queryKey: ['nexus', 'item-file-meta', id ?? ''],
                        });
                        triggerHapticSuccess();
                        setDownloadMsg('Downloaded and verified (SHA-256).');
                      })
                      .catch((err) => {
                        setDownloadMsg(err instanceof Error ? err.message : 'Download failed');
                      })
                      .finally(() => setDownloadingAttachment(false));
                  }}
                >
                  {downloadingAttachment ? (
                    <ActivityIndicator size="small" color={colors.textPrimary} />
                  ) : (
                    <Download size={14} color={colors.textPrimary} />
                  )}
                  <Text style={styles.openFileBtnText}>
                    {downloadingAttachment
                      ? 'Downloading from Laptop...'
                      : `Download File from Laptop (${
                          primaryAttachment.byte_size >= 1024 * 1024
                            ? `${(primaryAttachment.byte_size / (1024 * 1024)).toFixed(1)} MB`
                            : `${Math.max(1, Math.round(primaryAttachment.byte_size / 1024))} KB`
                        })`}
                  </Text>
                </Pressable>
                {downloadMsg ? (
                  <Text style={{ color: colors.textSecondary, fontSize: 12 }}>{downloadMsg}</Text>
                ) : null}
              </View>
            ) : null}

            {item.extracted_text.trim().length > 0 ? (
              <View style={styles.extractedWrap}>
                <Pressable
                  style={styles.extractedToggle}
                  onPress={() => setExtractedPreviewOpen((v) => !v)}
                >
                  <Text style={styles.extractedToggleText}>
                    EXTRACTED TEXT ({Math.min(extractedCharLimit, item.extracted_text.length).toLocaleString()} / {item.extracted_text.length.toLocaleString()} chars)
                  </Text>
                  {extractedPreviewOpen ? (
                    <ChevronUp size={14} color={colors.textSecondary} />
                  ) : (
                    <ChevronDown size={14} color={colors.textSecondary} />
                  )}
                </Pressable>
                {extractedPreviewOpen ? (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.extractedText}>
                      {item.extracted_text.slice(0, extractedCharLimit)}
                      {item.extracted_text.length > extractedCharLimit ? '\n…' : ''}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                      {item.extracted_text.length > extractedCharLimit ? (
                        <Pressable
                          style={styles.metaBtn}
                          onPress={() => setExtractedCharLimit((c) => c + 8000)}
                        >
                          <Text style={styles.metaBtnText}>Load next 8,000 chars</Text>
                        </Pressable>
                      ) : null}
                      {extractedCharLimit > 4000 ? (
                        <Pressable
                          style={styles.metaBtn}
                          onPress={() => setExtractedCharLimit(4000)}
                        >
                          <Text style={styles.metaBtnText}>Show summary (4,000)</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Markdown Body Editor / Read View */}
        {mode === 'edit' ? (
          <TextInput
            style={styles.bodyInput}
            value={bodyMd}
            onChangeText={handleBodyChange}
            placeholder="Write in Markdown... Type [[ to link another item."
            placeholderTextColor={colors.textMuted}
            multiline
            textAlignVertical="top"
          />
        ) : (
          <MarkdownReadView
            markdown={bodyMd}
            onPressWikiLink={(targetTitle) => void handlePressWikiLinkInRead(targetTitle)}
          />
        )}

        {/* Collapsible 1-Hop Connections Drawer */}
        <View style={styles.drawerCard}>
          <Pressable
            style={styles.drawerHeader}
            onPress={() => {
              triggerHapticLight();
              setConnectionsOpen((v) => !v);
            }}
          >
            <View style={styles.drawerHeaderLeft}>
              <Link2 size={14} color={colors.accent} />
              <Text style={styles.drawerTitle}>
                1-HOP CONNECTIONS ({totalConnections})
              </Text>
            </View>
            {connectionsOpen ? (
              <ChevronUp size={16} color={colors.textSecondary} />
            ) : (
              <ChevronDown size={16} color={colors.textSecondary} />
            )}
          </Pressable>

          {connectionsOpen ? (
            <View style={styles.drawerBody}>
              <Text style={styles.connSubLabel}>
                OUTGOING LINKS ({connections.outgoingItems.length})
              </Text>
              {connections.outgoingItems.length === 0 ? (
                <Text style={styles.connEmpty}>No outgoing [[Wiki-Links]].</Text>
              ) : (
                connections.outgoingItems.map((target) => (
                  <Pressable
                    key={target.id}
                    style={styles.connRow}
                    onPress={() => router.push(`/item/${target.id}`)}
                  >
                    <ItemTypeIcon type={target.type} size={13} color={colors.accent} />
                    <Text style={styles.connRowText}>{target.title}</Text>
                  </Pressable>
                ))
              )}

              <Text style={styles.connSubLabel}>
                BACKLINKS ({connections.incomingItems.length})
              </Text>
              {connections.incomingItems.length === 0 ? (
                <Text style={styles.connEmpty}>No other items link here yet.</Text>
              ) : (
                connections.incomingItems.map((src) => (
                  <Pressable
                    key={src.id}
                    style={styles.connRow}
                    onPress={() => router.push(`/item/${src.id}`)}
                  >
                    <ItemTypeIcon type={src.type} size={13} color={colors.success} />
                    <Text style={styles.connRowText}>{src.title}</Text>
                  </Pressable>
                ))
              )}

              <Text style={styles.connSubLabel}>
                LINKED CONTEXTS ({connections.contexts.length})
              </Text>
              {connections.contexts.length === 0 ? (
                <Text style={styles.connEmpty}>Not assigned to any Context.</Text>
              ) : (
                connections.contexts.map((ctx) => (
                  <Pressable
                    key={ctx.id}
                    style={styles.connRow}
                    onPress={() => router.push(`/context/${ctx.id}`)}
                  >
                    <View
                      style={[styles.connCtxDot, { backgroundColor: ctx.color_token }]}
                    />
                    <Text style={styles.connRowText}>
                      {ctx.name} (@{ctx.slug})
                    </Text>
                  </Pressable>
                ))
              )}
            </View>
          ) : null}
        </View>
      </ScrollView>

      {/* Live [[ Wiki-Link Autocomplete Bar */}
      {wikiTrigger && wikiSuggestions.length > 0 ? (
        <View style={[styles.wikiBar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
          <Text style={styles.wikiBarLabel}>LINK ITEM:</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.wikiSuggestionsRow}
          >
            {wikiSuggestions.map((cand) => (
              <Pressable
                key={cand.id}
                style={styles.wikiSuggestChip}
                onPress={() => insertWikiSuggestion(cand.title)}
              >
                <ItemTypeIcon type={cand.type} size={12} color={colors.accent} />
                <Text style={styles.wikiSuggestText}>{cand.title}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <ContextPickerModal
        visible={showContextPicker}
        title="Link to Context"
        selectedContextIds={linkedContexts.map((c) => c.id)}
        onClose={() => setShowContextPicker(false)}
        onSelect={(ctx) => void handleLinkContext(ctx)}
      />
    </KeyboardAvoidingView>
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
  navCenter: {
    flex: 1,
    alignItems: 'center',
  },
  saveBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
  },
  saveBadgeText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  navRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  modeToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.sm,
  },
  modeToggleText: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: '500',
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: 48,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accentDim,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radii.sm,
  },
  typeChipText: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
    textTransform: 'uppercase',
    fontWeight: '600',
  },
  metaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radii.sm,
  },
  metaBtnActive: {
    borderColor: colors.accent,
  },
  metaBtnText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  contextChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  chipInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  contextChipText: {
    color: colors.textPrimary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  tagChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  tagChipText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  addChipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderStrong,
  },
  addChipText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  inlineTagInputWrap: {
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 2,
    minWidth: 74,
  },
  inlineTagInput: {
    color: colors.textPrimary,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    padding: 0,
  },
  titleInput: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 28,
    paddingVertical: 4,
  },
  titleRead: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 28,
    paddingVertical: 4,
  },
  bodyInput: {
    color: colors.textPrimary,
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 22,
    minHeight: 220,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  mdContainer: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    minHeight: 160,
    gap: 6,
  },
  emptyMarkdown: {
    color: colors.textMuted,
    fontStyle: 'italic',
    fontSize: 13.5,
    padding: spacing.md,
  },
  mdH1: {
    color: colors.textPrimary,
    fontSize: 19,
    fontWeight: '700',
    marginTop: 6,
  },
  mdH2: {
    color: colors.textPrimary,
    fontSize: 16.5,
    fontWeight: '600',
    marginTop: 4,
  },
  mdH3: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  mdParagraph: {
    color: colors.textPrimary,
    fontSize: 14.5,
    lineHeight: 22,
  },
  mdSpacer: {
    height: 6,
  },
  wikiLinkSpan: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontWeight: '600',
  },
  drawerCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    overflow: 'hidden',
    marginTop: spacing.sm,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.md,
  },
  drawerHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drawerTitle: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1,
  },
  drawerBody: {
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: spacing.sm,
  },
  connSubLabel: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.9,
    marginTop: 4,
  },
  connEmpty: {
    color: colors.textMuted,
    fontSize: 12,
  },
  connRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 5,
  },
  connCtxDot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
  },
  connRowText: {
    color: colors.textPrimary,
    fontSize: 13.5,
  },
  wikiBar: {
    backgroundColor: colors.surface,
    borderTopColor: colors.borderStrong,
    borderTopWidth: 1,
    paddingHorizontal: spacing.md,
    paddingTop: 8,
    gap: 6,
  },
  wikiBarLabel: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  wikiSuggestionsRow: {
    gap: spacing.sm,
    paddingBottom: 4,
  },
  wikiSuggestChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.canvas,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  wikiSuggestText: {
    color: colors.textPrimary,
    fontSize: 12.5,
  },
  fileCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  fileCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  fileCardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fileCardTitle: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 0.9,
  },
  dupPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
  },
  dupPillText: {
    color: colors.warning,
    fontFamily: fonts.mono,
    fontSize: 10,
    fontWeight: '600',
  },
  fileMetaLine: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  openFileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.accent,
    borderRadius: radii.sm,
    paddingVertical: 10,
    marginTop: 4,
  },
  openFileBtnText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  extractedWrap: {
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 8,
  },
  extractedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  extractedToggleText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  extractedText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 16,
  },
});
