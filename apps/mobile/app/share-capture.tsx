import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useShareIntentContext } from 'expo-share-intent';
import { AlertTriangle, FileText, Globe, Image as ImageIcon, Link2, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DIAGNOSTICS_QUERY_KEY } from '../src/hooks/useDiagnostics';
import { nexusQueryKeys, useContexts } from '../src/hooks/useNexusData';
import {
  commitShareDrafts,
  prepareShareDrafts,
  type PreparedShareDraft,
} from '../src/services/shareIngestionService';
import { useNexusStore } from '../src/store/useNexusStore';
import { theme } from '../src/theme';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return 'Unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseTagInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#+/, '').trim().toLowerCase())
        .filter((t) => t.length > 0),
    ),
  );
}

export default function ShareCaptureScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);
  const { shareIntent, hasShareIntent, resetShareIntent } = useShareIntentContext();
  const { data: contexts = [] } = useContexts();

  const [preparing, setPreparing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<PreparedShareDraft[]>([]);

  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [tagText, setTagText] = useState('');
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    if (!engine) return;

    if (!hasShareIntent) {
      setPreparing(false);
      return;
    }

    setPreparing(true);
    setError(null);

    prepareShareDrafts(engine, shareIntent)
      .then((prepared) => {
        if (!active) return;
        setDrafts(prepared);
        const primary = prepared[0];
        if (primary) {
          setTitle(primary.resolvedTitle);
          setBodyMd(primary.normalized.body_md);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to inspect shared payload');
      })
      .finally(() => {
        if (active) setPreparing(false);
      });

    return () => {
      active = false;
    };
  }, [engine, hasShareIntent, shareIntent]);

  const primary = drafts[0] ?? null;

  const toggleContext = (id: string) => {
    setSelectedContextIds((prev) =>
      prev.includes(id) ? prev.filter((cid) => cid !== id) : [...prev, id],
    );
  };

  const handleDismiss = () => {
    resetShareIntent();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)');
    }
  };

  const handleSave = async (openAfterSave: boolean) => {
    if (!engine || drafts.length === 0 || saving) return;
    setSaving(true);
    setError(null);

    try {
      const created = await commitShareDrafts(engine, drafts, {
        title,
        body_md: bodyMd,
        contextIds: selectedContextIds,
        tags: parseTagInput(tagText),
      });

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
      ]);

      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      resetShareIntent();

      if (openAfterSave && created[0]) {
        router.replace(`/item/${created[0].id}`);
      } else {
        router.replace('/(tabs)');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save shared item');
      setSaving(false);
    }
  };

  const typeLabel = useMemo(() => {
    if (!primary) return 'SHARE';
    if (primary.normalized.type === 'bookmark') return 'BOOKMARK';
    if (primary.normalized.type === 'file') {
      return primary.normalized.mime_type?.startsWith('image/') ? 'IMAGE' : 'FILE';
    }
    return 'NOTE';
  }, [primary]);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.badge}>
            {primary?.normalized.type === 'bookmark' ? (
              <Globe size={12} color={theme.accent} />
            ) : primary?.normalized.mime_type?.startsWith('image/') ? (
              <ImageIcon size={12} color={theme.accent} />
            ) : (
              <FileText size={12} color={theme.accent} />
            )}
            <Text style={styles.badgeText}>INCOMING {typeLabel}</Text>
          </View>
          {drafts.length > 1 ? (
            <Text style={styles.multiCount}>+{drafts.length - 1} more files</Text>
          ) : null}
        </View>
        <Pressable style={styles.closeBtn} onPress={handleDismiss} hitSlop={8}>
          <X size={18} color={theme.textSecondary} />
        </Pressable>
      </View>

      {preparing ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={styles.statusText}>Inspecting shared content...</Text>
        </View>
      ) : !primary ? (
        <View style={styles.centerBox}>
          <Text style={styles.emptyTitle}>No active share payload</Text>
          <Text style={styles.statusText}>
            Share a link, note, image, or PDF from another Android app to capture it into NEXUS.
          </Text>
          <Pressable style={styles.secondaryBtn} onPress={handleDismiss}>
            <Text style={styles.secondaryBtnText}>Close</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {primary.duplicateOf ? (
            <Pressable
              style={styles.duplicateBanner}
              onPress={() => {
                resetShareIntent();
                router.replace(`/item/${primary.duplicateOf!.id}`);
              }}
            >
              <AlertTriangle size={16} color={theme.warning} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.duplicateTitle}>Duplicate content detected</Text>
                <Text style={styles.duplicateSub} numberOfLines={1}>
                  Matches existing item &ldquo;{primary.duplicateOf.title}&rdquo; — tap to open or
                  save anyway.
                </Text>
              </View>
            </Pressable>
          ) : null}

          {error ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>TITLE</Text>
            <TextInput
              style={styles.titleInput}
              value={title}
              onChangeText={setTitle}
              placeholder="Item title"
              placeholderTextColor={theme.textSecondary}
            />
          </View>

          {primary.normalized.source_uri ? (
            <View style={styles.metaCard}>
              <Link2 size={14} color={theme.accent} />
              <Text style={styles.metaUri} numberOfLines={2}>
                {primary.normalized.source_uri}
              </Text>
            </View>
          ) : null}

          {primary.normalized.file ? (
            <View style={styles.fileCard}>
              <Text style={styles.fileName} numberOfLines={1}>
                {primary.normalized.file.safeFileName}
              </Text>
              <Text style={styles.fileMeta}>
                {primary.normalized.file.mimeType} • {formatBytes(primary.fileSizeBytes)}
                {primary.sha256 ? ` • sha256:${primary.sha256.slice(0, 10)}` : ''}
              </Text>
            </View>
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>NOTES / PREVIEW</Text>
            <TextInput
              style={styles.bodyInput}
              value={bodyMd}
              onChangeText={setBodyMd}
              placeholder="Add optional context or notes..."
              placeholderTextColor={theme.textSecondary}
              multiline
              textAlignVertical="top"
            />
          </View>

          {contexts.length > 0 ? (
            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>ATTACH TO @CONTEXT</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsRow}
              >
                {contexts.map((ctx) => {
                  const selected = selectedContextIds.includes(ctx.id);
                  return (
                    <Pressable
                      key={ctx.id}
                      style={[styles.chip, selected && styles.chipSelected]}
                      onPress={() => toggleContext(ctx.id)}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        @{ctx.slug}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>#TAGS (SPACE OR COMMA SEPARATED)</Text>
            <TextInput
              style={styles.tagInput}
              value={tagText}
              onChangeText={setTagText}
              placeholder="e.g. reading, research, reference"
              placeholderTextColor={theme.textSecondary}
              autoCapitalize="none"
            />
          </View>
        </ScrollView>
      )}

      {primary && !preparing ? (
        <View style={styles.footer}>
          <Pressable
            style={[styles.secondaryBtn, styles.footerBtn, saving && styles.disabled]}
            onPress={() => void handleSave(true)}
            disabled={saving}
          >
            <Text style={styles.secondaryBtnText}>Save &amp; Open</Text>
          </Pressable>
          <Pressable
            style={[styles.primaryBtn, styles.footerBtn, saving && styles.disabled]}
            onPress={() => void handleSave(false)}
            disabled={saving}
          >
            <Text style={styles.primaryBtnText}>
              {saving ? 'Saving...' : 'Save to Inbox'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
  },
  badgeText: {
    color: theme.accent,
    fontFamily: theme.monoFont,
    fontSize: 11,
    letterSpacing: 0.8,
  },
  multiCount: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
  },
  closeBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: theme.surface,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  emptyTitle: {
    color: theme.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  statusText: {
    color: theme.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  duplicateBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderColor: theme.warning,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  duplicateTitle: {
    color: theme.warning,
    fontSize: 13,
    fontWeight: '600',
  },
  duplicateSub: {
    color: theme.textSecondary,
    fontSize: 12,
  },
  errorBanner: {
    backgroundColor: theme.dangerDim,
    borderRadius: 8,
    padding: 12,
  },
  errorText: {
    color: theme.danger,
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 10,
    letterSpacing: 1,
  },
  titleInput: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: theme.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  metaCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  metaUri: {
    flex: 1,
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  fileCard: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  fileName: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  fileMeta: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
  },
  bodyInput: {
    minHeight: 110,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: theme.textPrimary,
    fontSize: 14,
    lineHeight: 20,
  },
  chipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
  },
  chipSelected: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  chipText: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  chipTextSelected: {
    color: theme.textPrimary,
    fontWeight: '600',
  },
  tagInput: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: theme.textPrimary,
    fontFamily: theme.monoFont,
    fontSize: 13,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    padding: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.border,
    backgroundColor: theme.bg,
  },
  footerBtn: {
    flex: 1,
  },
  primaryBtn: {
    backgroundColor: theme.accent,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryBtn: {
    backgroundColor: theme.surface,
    borderColor: theme.borderStrong,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  disabled: {
    opacity: 0.55,
  },
});
