import {
  parseCommandInput,
  slugifyContextName,
  type BuiltInCommandId,
} from '@nexus/core-engine';
import type { GroundedWorkflowResult, ProposedAction, ProposedMemory } from '@nexus/ai-core';
import type { Context, SearchFilters } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowRight,
  AtSign,
  Clock,
  Command,
  Hash,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react-native';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GroundedResultCard } from '../src/components/GroundedResultCard';
import { ItemTypeIcon } from '../src/components/ItemTypeIcon';
import { NewContextModal } from '../src/components/NewContextModal';
import { SnippetText } from '../src/components/SnippetText';
import {
  useContexts,
  useCreateContext,
  useCreateItem,
  useLinkItemToContext,
  useSearchItems,
} from '../src/hooks/useNexusData';
import { NexusSaf } from '../modules/nexus-saf/src';
import { DIAGNOSTICS_QUERY_KEY } from '../src/hooks/useDiagnostics';
import { nexusQueryKeys } from '../src/hooks/useNexusData';
import { executeProposedAction, runAskNexus } from '../src/services/aiRuntimeService';
import { exportPortableBackupZip } from '../src/services/backupService';
import { syncAllPairedPeers } from '../src/services/lanSyncService';
import { scanAllEnabledFolders } from '../src/services/safIndexingService';
import { useUiStore } from '../src/store/uiStore';
import { useNexusStore } from '../src/store/useNexusStore';
import { colors, fonts, radii, spacing } from '../src/theme/tokens';
import { triggerHapticLight, triggerHapticSuccess } from '../src/utils/formatters';

const PREFIX_CHIPS = [
  { label: '+ Capture', prefix: '+ ' },
  { label: '@ Context', prefix: '@' },
  { label: '/ Command', prefix: '/' },
  { label: '? Ask', prefix: '? ' },
] as const;

export default function CommandModalScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ mode?: string }>();
  const insets = useSafeAreaInsets();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const engine = useNexusStore((s) => s.engine);
  const initialPrefix = useUiStore((s) => s.commandInitialPrefix);
  const setCommandInitialPrefix = useUiStore((s) => s.setCommandInitialPrefix);
  const recentSearches = useUiStore((s) => s.recentSearches);
  const addRecentSearch = useUiStore((s) => s.addRecentSearch);

  const resolvedInitialInput =
    params.mode === 'capture'
      ? '+ '
      : params.mode === 'search'
        ? ''
        : initialPrefix;
  const [rawInput, setRawInput] = useState(resolvedInitialInput);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [showNewContextModal, setShowNewContextModal] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const { data: contexts = [] } = useContexts();
  const createItem = useCreateItem();
  const createContext = useCreateContext();
  const linkItemToContext = useLinkItemToContext();

  // Clear consumed prefix on unmount
  useEffect(() => {
    return () => {
      setCommandInitialPrefix('');
    };
  }, [setCommandInitialPrefix]);

  const parsed = useMemo(() => parseCommandInput(rawInput), [rawInput]);

  // Debounce search & ai_query FTS5 lookups (~80ms)
  useEffect(() => {
    const targetQuery =
      parsed.mode === 'search'
        ? parsed.searchQuery
        : parsed.mode === 'ai_query'
          ? parsed.fallbackKeywords
          : '';

    const timer = setTimeout(() => {
      setDebouncedQuery(targetQuery);
    }, 80);

    return () => clearTimeout(timer);
  }, [parsed]);

  // Resolve inline @context filter slug to contextId for search mode
  const searchFilters = useMemo<SearchFilters>(() => {
    if (parsed.mode !== 'search') return { limit: 25 };
    const matchedContext = parsed.contextFilter
      ? contexts.find((c) => c.slug === parsed.contextFilter)
      : undefined;

    return {
      type: parsed.typeFilter ?? undefined,
      status: parsed.statusFilter ?? undefined,
      tag: parsed.tagFilter ?? undefined,
      contextId: matchedContext?.id,
      limit: 25,
    };
  }, [parsed, contexts]);

  const { data: searchResults = [] } = useSearchItems(debouncedQuery, searchFilters);

  const filteredContexts = useMemo(() => {
    if (parsed.mode !== 'context') return [];
    const q = parsed.contextQuery.toLowerCase();
    if (!q) return contexts;
    return contexts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q),
    );
  }, [parsed, contexts]);

  const dismiss = () => {
    router.back();
  };

  const applyPrefix = (prefix: string) => {
    triggerHapticLight();
    setRawInput(prefix);
    inputRef.current?.focus();
  };

  const handleCaptureSubmit = async (openAfter: boolean = false) => {
    if (parsed.mode !== 'capture' || !parsed.title.trim()) return;

    try {
      const created = await createItem.mutateAsync({
        type: parsed.itemType,
        title: parsed.title,
        body_md: parsed.body,
        status: 'inbox',
        tags: parsed.tags,
      });

      // Resolve or auto-create @contexts mentioned in capture
      for (const slug of parsed.contexts) {
        let targetCtx: Context | undefined = contexts.find((c) => c.slug === slug);
        if (!targetCtx && engine) {
          targetCtx =
            (await engine.repos.contexts.getBySlug(slug)) ??
            (await createContext.mutateAsync({
              name: slug
                .split('-')
                .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
                .join(' '),
              slug,
            }));
        }
        if (targetCtx) {
          await linkItemToContext.mutateAsync({
            itemId: created.id,
            contextId: targetCtx.id,
            promoteToActive: false,
          });
        }
      }

      triggerHapticSuccess();
      if (openAfter) {
        router.replace(`/item/${created.id}`);
      } else {
        setToastMessage(`Captured ${parsed.itemType} to Inbox`);
        setRawInput('+ ');
        setTimeout(() => {
          setToastMessage(null);
        }, 1800);
      }
    } catch (err) {
      setToastMessage(err instanceof Error ? err.message : 'Capture failed');
    }
  };

  const executeBuiltInCommand = async (id: BuiltInCommandId, args: string = '') => {
    triggerHapticLight();
    switch (id) {
      case 'new-note': {
        const created = await createItem.mutateAsync({
          type: 'note',
          title: args.trim() || 'Untitled Note',
          body_md: '',
          status: 'active',
        });
        triggerHapticSuccess();
        router.replace(`/item/${created.id}`);
        break;
      }
      case 'new-task': {
        const created = await createItem.mutateAsync({
          type: 'task',
          title: args.trim() || 'Untitled Task',
          body_md: '',
          status: 'inbox',
        });
        triggerHapticSuccess();
        router.replace(`/item/${created.id}`);
        break;
      }
      case 'new-context': {
        setShowNewContextModal(true);
        break;
      }
      case 'inbox': {
        router.replace('/(tabs)/now');
        break;
      }
      case 'vault': {
        router.replace('/(tabs)/vault');
        break;
      }
      case 'diagnostics': {
        router.replace('/(tabs)/system');
        break;
      }
      case 'export': {
        if (!engine) return;
        setToastMessage('Exporting portable backup ZIP...');
        try {
          const res = await exportPortableBackupZip(engine, { includeAttachments: true });
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
            queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
          ]);
          triggerHapticSuccess();
          setToastMessage(`Exported ${res.fileName} (${res.manifest.counts.items} items)`);
        } catch (err) {
          setToastMessage(err instanceof Error ? err.message : 'Export failed');
        }
        break;
      }
      case 'memory': {
        router.replace('/memory');
        break;
      }
      case 'ai': {
        router.replace('/(tabs)/system');
        break;
      }
      case 'pair': {
        router.replace('/pair');
        break;
      }
      case 'automations': {
        router.replace('/automations');
        break;
      }
      case 'sync': {
        if (!engine) return;
        setToastMessage('Syncing over LAN...');
        try {
          const results = await syncAllPairedPeers(engine);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
            queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
          ]);
          if (results.length === 0) {
            setToastMessage('No paired desktop yet. Run /pair to connect.');
          } else {
            const pushed = results.reduce((sum, r) => sum + r.pushedCount, 0);
            const pulled = results.reduce((sum, r) => sum + r.pulledCount, 0);
            triggerHapticSuccess();
            setToastMessage(`LAN sync complete: pushed ${pushed}, pulled ${pulled}`);
          }
        } catch (err) {
          setToastMessage(err instanceof Error ? err.message : 'LAN sync failed');
        }
        break;
      }
      case 'scan': {
        if (!engine) return;
        if (!NexusSaf.isNativeAvailable) {
          setToastMessage('Native Dev Client required for SAF folder scanning.');
          return;
        }
        setToastMessage('Scanning watched folders...');
        try {
          const reports = await scanAllEnabledFolders(engine);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
            queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
          ]);
          const inserted = reports.reduce((sum, r) => sum + r.inserted, 0);
          const updated = reports.reduce((sum, r) => sum + r.reindexed, 0);
          triggerHapticSuccess();
          setToastMessage(
            reports.length === 0
              ? 'No enabled watched folders. Add one in System.'
              : `Scanned ${reports.length} folder(s): +${inserted} new, ${updated} updated`,
          );
        } catch (err) {
          setToastMessage(err instanceof Error ? err.message : 'Scan failed');
        }
        break;
      }
    }
  };

  const handleCreateContextFromQuery = async () => {
    if (parsed.mode !== 'context' || !parsed.contextQuery.trim()) return;
    const cleanName = parsed.contextQuery.trim();
    const cleanSlug = slugifyContextName(cleanName);
    if (!cleanSlug) return;

    const created = await createContext.mutateAsync({
      name: cleanName,
      slug: cleanSlug,
    });
    triggerHapticSuccess();
    router.replace(`/context/${created.id}`);
  };

  const handleRunAskNexus = async () => {
    if (!engine || parsed.mode !== 'ai_query' || !parsed.question.trim() || aiBusy) return;
    triggerHapticLight();
    setAiBusy(true);
    setAiError(null);
    try {
      const res = await runAskNexus(engine, parsed.question);
      setAiResult(res);
      triggerHapticSuccess();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to run Ask NEXUS');
    } finally {
      setAiBusy(false);
    }
  };

  const handleApproveAiAction = async (action: ProposedAction) => {
    if (!engine) return;
    const msg = await executeProposedAction(engine, action);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
      queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
    ]);
    triggerHapticSuccess();
    setToastMessage(msg);
  };

  const handleSaveAiMemory = async (mem: ProposedMemory) => {
    if (!engine) return;
    await engine.repos.memories.create({
      content: mem.factText,
      tier: 'derived',
      approvalStatus: 'pending',
      sourceItemIds: mem.sourceItemId ? [mem.sourceItemId] : [],
    });
    await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
    triggerHapticSuccess();
    setToastMessage('Saved to Derived Memory queue');
  };

  const handleSubmitEditing = () => {
    if (parsed.mode === 'capture') {
      void handleCaptureSubmit(false);
    } else if (parsed.mode === 'command') {
      const target = parsed.exactMatch ?? parsed.matches[0];
      if (target) {
        void executeBuiltInCommand(target.id, parsed.args);
      }
    } else if (parsed.mode === 'context') {
      if (filteredContexts[0]) {
        router.replace(`/context/${filteredContexts[0].id}`);
      } else if (parsed.contextQuery.trim()) {
        void handleCreateContextFromQuery();
      }
    } else if (parsed.mode === 'ai_query') {
      void handleRunAskNexus();
    } else if (parsed.mode === 'search' && searchResults[0]) {
      addRecentSearch(rawInput);
      router.replace(`/item/${searchResults[0].item.id}`);
    }
  };

  const isEmptyState = rawInput.trim().length === 0;

  return (
    <View style={[styles.backdrop, { paddingTop: insets.top + 8 }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={dismiss} />

      <KeyboardAvoidingView
        style={styles.sheetWrapper}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.modalCard}>
          {/* Input Bar */}
          <View style={styles.inputRow}>
            <Search size={17} color={colors.accent} />
            <TextInput
              ref={inputRef}
              style={styles.input}
              value={rawInput}
              onChangeText={setRawInput}
              placeholder="Search, + capture, @ context, / command, ? ask..."
              placeholderTextColor={colors.textMuted}
              autoFocus
              returnKeyType="go"
              onSubmitEditing={handleSubmitEditing}
              autoCorrect={false}
            />
            {rawInput.length > 0 ? (
              <Pressable onPress={() => setRawInput('')} style={styles.iconBtn}>
                <X size={16} color={colors.textSecondary} />
              </Pressable>
            ) : null}
            <Pressable onPress={dismiss} style={styles.cancelBtn}>
              <Text style={styles.cancelText}>Esc</Text>
            </Pressable>
          </View>

          {/* Prefix Chips */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.prefixRow}
            keyboardShouldPersistTaps="handled"
          >
            {PREFIX_CHIPS.map((chip) => (
              <Pressable
                key={chip.label}
                style={styles.prefixChip}
                onPress={() => applyPrefix(chip.prefix)}
              >
                <Text style={styles.prefixChipText}>{chip.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          {toastMessage ? (
            <View style={styles.toastBanner}>
              <Text style={styles.toastText}>{toastMessage}</Text>
            </View>
          ) : null}

          {/* Mode-Specific Body */}
          {isEmptyState ? (
            <ScrollView
              style={styles.bodyScroll}
              keyboardShouldPersistTaps="handled"
            >
              {recentSearches.length > 0 ? (
                <View style={styles.section}>
                  <Text style={styles.sectionLabel}>RECENT SEARCHES</Text>
                  <View style={styles.recentWrap}>
                    {recentSearches.map((q) => (
                      <Pressable
                        key={q}
                        style={styles.recentChip}
                        onPress={() => setRawInput(q)}
                      >
                        <Clock size={12} color={colors.textSecondary} />
                        <Text style={styles.recentText}>{q}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              <View style={styles.section}>
                <Text style={styles.sectionLabel}>QUICK ACTIONS</Text>
                <Pressable
                  style={styles.actionRow}
                  onPress={() => void executeBuiltInCommand('new-note')}
                >
                  <Command size={15} color={colors.accent} />
                  <View style={styles.actionTextCol}>
                    <Text style={styles.actionTitle}>/new-note</Text>
                    <Text style={styles.actionSub}>Create blank Markdown note and open editor</Text>
                  </View>
                  <ArrowRight size={14} color={colors.textMuted} />
                </Pressable>

                <Pressable
                  style={styles.actionRow}
                  onPress={() => void executeBuiltInCommand('new-context')}
                >
                  <AtSign size={15} color={colors.accent} />
                  <View style={styles.actionTextCol}>
                    <Text style={styles.actionTitle}>/new-context</Text>
                    <Text style={styles.actionSub}>Create a new Context hub</Text>
                  </View>
                  <ArrowRight size={14} color={colors.textMuted} />
                </Pressable>

                <Pressable
                  style={styles.actionRow}
                  onPress={() => applyPrefix('+ ')}
                >
                  <Plus size={15} color={colors.success} />
                  <View style={styles.actionTextCol}>
                    <Text style={styles.actionTitle}>+ Quick Capture</Text>
                    <Text style={styles.actionSub}>
                      Use + [] for task, @context, and #tags
                    </Text>
                  </View>
                  <ArrowRight size={14} color={colors.textMuted} />
                </Pressable>
              </View>
            </ScrollView>
          ) : parsed.mode === 'capture' ? (
            <View style={styles.capturePanel}>
              <Text style={styles.sectionLabel}>QUICK CAPTURE PREVIEW</Text>
              <View style={styles.previewPills}>
                <View style={styles.typePill}>
                  <Text style={styles.typePillText}>
                    {parsed.itemType === 'task' ? 'TASK' : 'NOTE'}
                  </Text>
                </View>
                {parsed.contexts.map((slug) => (
                  <View key={slug} style={styles.ctxPill}>
                    <AtSign size={11} color={colors.accent} />
                    <Text style={styles.ctxPillText}>{slug}</Text>
                  </View>
                ))}
                {parsed.tags.map((tag) => (
                  <View key={tag} style={styles.tagPill}>
                    <Hash size={11} color={colors.textSecondary} />
                    <Text style={styles.tagPillText}>{tag}</Text>
                  </View>
                ))}
              </View>

              <Text style={styles.capturePreviewTitle}>
                {parsed.title || 'Type a note or [] task title...'}
              </Text>
              {parsed.body ? (
                <Text style={styles.capturePreviewBody} numberOfLines={3}>
                  {parsed.body}
                </Text>
              ) : null}

              <View style={styles.captureBtnRow}>
                <Pressable
                  style={[
                    styles.capturePrimaryBtn,
                    (!parsed.title.trim() || createItem.isPending) && styles.disabledBtn,
                  ]}
                  onPress={() => void handleCaptureSubmit(false)}
                  disabled={!parsed.title.trim() || createItem.isPending}
                >
                  <Text style={styles.capturePrimaryText}>
                    {createItem.isPending ? 'Saving...' : 'Capture to Inbox'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.captureSecondaryBtn,
                    (!parsed.title.trim() || createItem.isPending) && styles.disabledBtn,
                  ]}
                  onPress={() => void handleCaptureSubmit(true)}
                  disabled={!parsed.title.trim() || createItem.isPending}
                >
                  <Text style={styles.captureSecondaryText}>Capture & Open</Text>
                </Pressable>
              </View>
            </View>
          ) : parsed.mode === 'context' ? (
            <FlatList
              data={filteredContexts}
              keyExtractor={(c) => c.id}
              keyboardShouldPersistTaps="handled"
              style={styles.resultsList}
              ListHeaderComponent={
                <Text style={[styles.sectionLabel, styles.listHeaderPad]}>
                  CONTEXTS ({filteredContexts.length})
                </Text>
              }
              ListFooterComponent={
                parsed.contextQuery.trim().length > 0 &&
                !filteredContexts.some(
                  (c) => c.slug === slugifyContextName(parsed.contextQuery),
                ) ? (
                  <Pressable
                    style={styles.createCtxRow}
                    onPress={() => void handleCreateContextFromQuery()}
                  >
                    <Plus size={15} color={colors.accent} />
                    <Text style={styles.createCtxText}>
                      Create Context &quot;@{slugifyContextName(parsed.contextQuery)}&quot;
                    </Text>
                  </Pressable>
                ) : undefined
              }
              renderItem={({ item }) => (
                <Pressable
                  style={styles.actionRow}
                  onPress={() => {
                    triggerHapticLight();
                    router.replace(`/context/${item.id}`);
                  }}
                >
                  <View style={[styles.ctxDot, { backgroundColor: item.color_token }]} />
                  <View style={styles.actionTextCol}>
                    <Text style={styles.actionTitle}>{item.name}</Text>
                    <Text style={styles.actionSub}>
                      @{item.slug} · {item.itemCount} items
                    </Text>
                  </View>
                  <ArrowRight size={14} color={colors.textMuted} />
                </Pressable>
              )}
            />
          ) : parsed.mode === 'command' ? (
            <FlatList
              data={parsed.matches}
              keyExtractor={(c) => c.id}
              keyboardShouldPersistTaps="handled"
              style={styles.resultsList}
              ListHeaderComponent={
                <Text style={[styles.sectionLabel, styles.listHeaderPad]}>
                  COMMANDS ({parsed.matches.length})
                </Text>
              }
              ListEmptyComponent={
                <Text style={styles.emptySearchText}>
                  No command matches &quot;/{parsed.commandName}&quot;
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  style={styles.actionRow}
                  onPress={() => void executeBuiltInCommand(item.id, parsed.args)}
                >
                  <Command size={15} color={colors.accent} />
                  <View style={styles.actionTextCol}>
                    <Text style={styles.actionTitle}>{item.trigger}</Text>
                    <Text style={styles.actionSub}>{item.description}</Text>
                  </View>
                  <ArrowRight size={14} color={colors.textMuted} />
                </Pressable>
              )}
            />
          ) : parsed.mode === 'ai_query' ? (
            <FlatList
              data={searchResults}
              keyExtractor={(r) => r.item.id}
              keyboardShouldPersistTaps="handled"
              style={styles.resultsList}
              ListHeaderComponent={
                <View style={styles.aiHeader}>
                  <Pressable
                    style={[
                      styles.capturePrimaryBtn,
                      { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6 },
                      (!parsed.question.trim() || aiBusy) && styles.disabledBtn,
                    ]}
                    onPress={() => void handleRunAskNexus()}
                    disabled={!parsed.question.trim() || aiBusy}
                  >
                    {aiBusy ? (
                      <ActivityIndicator size="small" color={colors.textPrimary} />
                    ) : (
                      <Sparkles size={14} color={colors.textPrimary} />
                    )}
                    <Text style={styles.capturePrimaryText}>
                      {aiBusy ? 'Synthesizing grounded answer...' : 'Ask NEXUS'}
                    </Text>
                  </Pressable>
                  {aiError ? (
                    <Text style={[styles.aiFallbackCaption, { color: colors.danger }]}>{aiError}</Text>
                  ) : null}
                  {aiResult ? (
                    <View style={{ marginTop: 8 }}>
                      <GroundedResultCard
                        result={aiResult}
                        onPressCitation={(itemId) => router.replace(`/item/${itemId}`)}
                        onApproveAction={handleApproveAiAction}
                        onSaveMemory={handleSaveAiMemory}
                      />
                    </View>
                  ) : (
                    <Text style={styles.aiFallbackCaption}>
                      {parsed.fallbackKeywords
                        ? `Press Ask NEXUS or Enter to synthesize, or open matching items below (${parsed.fallbackKeywords})`
                        : 'Ask a question grounded in your local Vault and approved memories.'}
                    </Text>
                  )}
                </View>
              }
              ListEmptyComponent={
                parsed.fallbackKeywords ? (
                  <Text style={styles.emptySearchText}>
                    No local items match &quot;{parsed.fallbackKeywords}&quot;.
                  </Text>
                ) : undefined
              }
              renderItem={({ item: result }) => (
                <Pressable
                  style={styles.searchRow}
                  onPress={() => {
                    triggerHapticLight();
                    router.replace(`/item/${result.item.id}`);
                  }}
                >
                  <View style={styles.searchRowTop}>
                    <ItemTypeIcon type={result.item.type} size={14} color={colors.accent} />
                    <Text style={styles.searchTitle} numberOfLines={1}>
                      {result.item.title}
                    </Text>
                  </View>
                  <SnippetText snippet={result.snippet} numberOfLines={2} />
                </Pressable>
              )}
            />
          ) : (
            <FlatList
              data={searchResults}
              keyExtractor={(r) => r.item.id}
              keyboardShouldPersistTaps="handled"
              style={styles.resultsList}
              ListHeaderComponent={
                <View style={styles.searchMetaHeader}>
                  <Text style={styles.sectionLabel}>
                    FTS5 RESULTS ({searchResults.length})
                  </Text>
                  <View style={styles.activeFiltersRow}>
                    {parsed.typeFilter ? (
                      <Text style={styles.filterBadge}>type:{parsed.typeFilter}</Text>
                    ) : null}
                    {parsed.statusFilter ? (
                      <Text style={styles.filterBadge}>status:{parsed.statusFilter}</Text>
                    ) : null}
                    {parsed.tagFilter ? (
                      <Text style={styles.filterBadge}>#{parsed.tagFilter}</Text>
                    ) : null}
                    {parsed.contextFilter ? (
                      <Text style={styles.filterBadge}>@{parsed.contextFilter}</Text>
                    ) : null}
                  </View>
                </View>
              }
              ListEmptyComponent={
                debouncedQuery.length > 0 ? (
                  <View style={styles.emptySearchWrap}>
                    <Text style={styles.emptySearchText}>
                      No local items match &quot;{debouncedQuery}&quot;.
                    </Text>
                    <Pressable
                      style={styles.captureFallbackBtn}
                      onPress={() => setRawInput(`+ ${debouncedQuery}`)}
                    >
                      <Plus size={14} color={colors.accent} />
                      <Text style={styles.captureFallbackText}>
                        Capture &quot;{debouncedQuery}&quot; as Note
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <Text style={styles.emptySearchText}>
                    Add keywords after filters to run FTS5 search.
                  </Text>
                )
              }
              renderItem={({ item: result }) => (
                <Pressable
                  style={styles.searchRow}
                  onPress={() => {
                    triggerHapticLight();
                    addRecentSearch(rawInput);
                    router.replace(`/item/${result.item.id}`);
                  }}
                >
                  <View style={styles.searchRowTop}>
                    <ItemTypeIcon type={result.item.type} size={14} color={colors.accent} />
                    <Text style={styles.searchTitle} numberOfLines={1}>
                      {result.item.title}
                    </Text>
                    <Text style={styles.statusMini}>{result.item.status}</Text>
                  </View>
                  <SnippetText snippet={result.snippet} numberOfLines={2} />
                  {result.tags.length > 0 ? (
                    <View style={styles.resultTagRow}>
                      {result.tags.slice(0, 4).map((t) => (
                        <Text key={t} style={styles.resultTagPill}>
                          #{t}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                </Pressable>
              )}
            />
          )}
        </View>
      </KeyboardAvoidingView>

      <NewContextModal
        visible={showNewContextModal}
        onClose={() => setShowNewContextModal(false)}
        onCreated={(created) => {
          router.replace(`/context/${created.id}`);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: colors.backdrop,
    paddingHorizontal: spacing.md,
  },
  sheetWrapper: {
    flex: 1,
    justifyContent: 'flex-start',
  },
  modalCard: {
    backgroundColor: colors.glassSheet,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.lg,
    maxHeight: '86%',
    overflow: 'hidden',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    gap: spacing.sm,
  },
  input: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 15,
    paddingVertical: 4,
  },
  iconBtn: {
    padding: 4,
  },
  cancelBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cancelText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  prefixRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    gap: spacing.sm,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  prefixChip: {
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  prefixChipText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  toastBanner: {
    backgroundColor: colors.successDim,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toastText: {
    color: colors.success,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  bodyScroll: {
    maxHeight: 420,
  },
  section: {
    padding: spacing.md,
    gap: spacing.sm,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    letterSpacing: 1,
  },
  listHeaderPad: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
  },
  recentWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  recentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  recentText: {
    color: colors.textPrimary,
    fontSize: 12,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actionTextCol: {
    flex: 1,
    gap: 2,
  },
  actionTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
    fontFamily: fonts.mono,
  },
  actionSub: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  capturePanel: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  previewPills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  typePill: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.sm,
  },
  typePillText: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '600',
  },
  ctxPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: colors.canvas,
    borderColor: colors.accent,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radii.sm,
  },
  ctxPillText: {
    color: colors.textPrimary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  tagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radii.sm,
  },
  tagPillText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  capturePreviewTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  capturePreviewBody: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  captureBtnRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  capturePrimaryBtn: {
    flex: 1,
    backgroundColor: colors.accent,
    borderRadius: radii.md,
    paddingVertical: 11,
    alignItems: 'center',
  },
  capturePrimaryText: {
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  captureSecondaryBtn: {
    backgroundColor: colors.canvas,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  captureSecondaryText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  disabledBtn: {
    opacity: 0.45,
  },
  resultsList: {
    maxHeight: 420,
  },
  ctxDot: {
    width: 10,
    height: 10,
    borderRadius: radii.pill,
  },
  createCtxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
  },
  createCtxText: {
    color: colors.accent,
    fontSize: 13.5,
    fontWeight: '600',
    fontFamily: fonts.mono,
  },
  aiHeader: {
    padding: spacing.md,
    gap: spacing.sm,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  offlinePill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.warningDim,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
  },
  offlinePillText: {
    color: colors.warning,
    fontFamily: fonts.mono,
    fontSize: 11,
    fontWeight: '600',
  },
  aiFallbackCaption: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  searchMetaHeader: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
    gap: 6,
  },
  activeFiltersRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  filterBadge: {
    color: colors.accent,
    backgroundColor: colors.accentDim,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  searchRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 5,
  },
  searchRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  statusMini: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    textTransform: 'uppercase',
  },
  resultTagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  resultTagPill: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 10.5,
  },
  emptySearchWrap: {
    padding: spacing.lg,
    gap: spacing.md,
    alignItems: 'flex-start',
  },
  emptySearchText: {
    color: colors.textSecondary,
    fontSize: 13,
    padding: spacing.md,
  },
  captureFallbackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accentDim,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
  captureFallbackText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '600',
  },
});
