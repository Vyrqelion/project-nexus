import type { AiMemory } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  ArrowLeft,
  Brain,
  Check,
  Edit3,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react-native';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DIAGNOSTICS_QUERY_KEY } from '../src/hooks/useDiagnostics';
import { nexusQueryKeys } from '../src/hooks/useNexusData';
import { useNexusStore } from '../src/store/useNexusStore';
import { colors, fonts, radii, spacing } from '../src/theme/tokens';
import { formatRelativeTime, triggerHapticLight, triggerHapticSuccess } from '../src/utils/formatters';

export const MEMORIES_QUERY_KEY = ['nexus', 'ai-memories'] as const;

export default function MemoryManagerScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  const [tab, setTab] = useState<'explicit' | 'derived'>('explicit');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newFactText, setNewFactText] = useState('');
  const [editingMemory, setEditingMemory] = useState<AiMemory | null>(null);
  const [editText, setEditText] = useState('');
  const [busy, setBusy] = useState(false);

  const memoriesQuery = useQuery<AiMemory[]>({
    queryKey: MEMORIES_QUERY_KEY,
    queryFn: async () => {
      if (!engine) return [];
      return engine.repos.memories.list({ limit: 200 });
    },
    enabled: Boolean(engine),
  });

  const allMemories = memoriesQuery.data ?? [];
  const explicitMemories = allMemories.filter(
    (m) => m.tier === 'explicit' || (m.tier === 'derived' && m.approval_status === 'approved'),
  );
  const pendingDerived = allMemories.filter(
    (m) => m.tier === 'derived' && m.approval_status === 'pending',
  );

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: MEMORIES_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
      queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
    ]);
  };

  const handleAddFact = async () => {
    if (!engine || !newFactText.trim() || busy) return;
    setBusy(true);
    try {
      await engine.repos.memories.create({
        content: newFactText.trim(),
        tier: 'explicit',
        approvalStatus: 'approved',
        pinned: true,
      });
      setNewFactText('');
      setAddModalOpen(false);
      triggerHapticSuccess();
      await invalidate();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!engine || !editingMemory || !editText.trim() || busy) return;
    setBusy(true);
    try {
      await engine.repos.memories.updateFact(editingMemory.id, editText.trim());
      setEditingMemory(null);
      setEditText('');
      triggerHapticSuccess();
      await invalidate();
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (mem: AiMemory) => {
    if (!engine || busy) return;
    setBusy(true);
    try {
      await engine.repos.memories.approve(mem.id);
      triggerHapticSuccess();
      await invalidate();
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (mem: AiMemory) => {
    if (!engine || busy) return;
    setBusy(true);
    try {
      await engine.repos.memories.reject(mem.id);
      triggerHapticLight();
      await invalidate();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (mem: AiMemory) => {
    if (!engine) return;
    Alert.alert('Delete Memory', 'Remove this fact from NEXUS personal memory?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void engine.repos.memories.remove(mem.id).then(() => invalidate());
        },
      },
    ]);
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()} style={styles.navIconBtn}>
          <ArrowLeft size={19} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.navTitleRow}>
          <Brain size={16} color={colors.accent} />
          <Text style={styles.navTitle}>Personal Memory</Text>
        </View>
        <Pressable
          style={styles.addBtn}
          onPress={() => {
            triggerHapticLight();
            setAddModalOpen(true);
          }}
        >
          <Plus size={14} color={colors.textPrimary} />
          <Text style={styles.addBtnText}>Remember</Text>
        </Pressable>
      </View>

      <View style={styles.tabBar}>
        <Pressable
          style={[styles.tabBtn, tab === 'explicit' && styles.tabBtnActive]}
          onPress={() => setTab('explicit')}
        >
          <Text style={[styles.tabText, tab === 'explicit' && styles.tabTextActive]}>
            Approved ({explicitMemories.length})
          </Text>
        </Pressable>
        <Pressable
          style={[styles.tabBtn, tab === 'derived' && styles.tabBtnActive]}
          onPress={() => setTab('derived')}
        >
          <Text style={[styles.tabText, tab === 'derived' && styles.tabTextActive]}>
            Derived Queue ({pendingDerived.length})
          </Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 24) + 24 }]}
      >
        <Text style={styles.caption}>
          Approved facts ground local and connected AI answers. Derived suggestions are never used
          until you explicitly approve them.
        </Text>

        {memoriesQuery.isLoading ? (
          <ActivityIndicator size="small" color={colors.accent} style={{ marginTop: 24 }} />
        ) : tab === 'explicit' ? (
          explicitMemories.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>No Approved Memories Yet</Text>
              <Text style={styles.emptySub}>
                Tap + Remember to store enduring facts, preferences, or goals you want NEXUS to
                keep in mind.
              </Text>
            </View>
          ) : (
            explicitMemories.map((mem) => (
              <View key={mem.id} style={styles.memCard}>
                <View style={styles.memHeader}>
                  <Text style={styles.tierBadge}>
                    {mem.tier === 'explicit' ? 'EXPLICIT' : 'DERIVED · APPROVED'}
                  </Text>
                  <Text style={styles.memTime}>{formatRelativeTime(mem.updated_at)}</Text>
                </View>
                <Text style={styles.memText}>{mem.content}</Text>
                <View style={styles.memActions}>
                  <Pressable
                    style={styles.smallBtn}
                    onPress={() => {
                      setEditingMemory(mem);
                      setEditText(mem.content);
                    }}
                  >
                    <Edit3 size={12} color={colors.textSecondary} />
                    <Text style={styles.smallBtnText}>Edit</Text>
                  </Pressable>
                  <Pressable style={styles.smallBtnDanger} onPress={() => handleDelete(mem)}>
                    <Trash2 size={12} color={colors.danger} />
                    <Text style={styles.smallBtnDangerText}>Delete</Text>
                  </Pressable>
                </View>
              </View>
            ))
          )
        ) : pendingDerived.length === 0 ? (
          <View style={styles.emptyCard}>
            <Sparkles size={18} color={colors.accent} />
            <Text style={styles.emptyTitle}>No Pending Suggestions</Text>
            <Text style={styles.emptySub}>
              When AI proposes a new personal memory during Ask or Summarize, it lands here for
              1-tap approval.
            </Text>
          </View>
        ) : (
          pendingDerived.map((mem) => (
            <View key={mem.id} style={styles.memCard}>
              <View style={styles.memHeader}>
                <Text style={styles.pendingBadge}>PENDING APPROVAL</Text>
                <Text style={styles.memTime}>{formatRelativeTime(mem.created_at)}</Text>
              </View>
              <Text style={styles.memText}>{mem.content}</Text>
              <View style={styles.memActions}>
                <Pressable
                  style={styles.approveBtn}
                  onPress={() => void handleApprove(mem)}
                  disabled={busy}
                >
                  <Check size={13} color={colors.success} />
                  <Text style={styles.approveBtnText}>Approve</Text>
                </Pressable>
                <Pressable
                  style={styles.smallBtnDanger}
                  onPress={() => void handleReject(mem)}
                  disabled={busy}
                >
                  <X size={13} color={colors.danger} />
                  <Text style={styles.smallBtnDangerText}>Reject</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Add Fact Modal */}
      <Modal
        visible={addModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAddModalOpen(false)} />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Remember Fact</Text>
            <TextInput
              style={styles.modalInput}
              value={newFactText}
              onChangeText={setNewFactText}
              placeholder="e.g., Prefer concise bullet summaries for exam notes"
              placeholderTextColor={colors.textMuted}
              multiline
              autoFocus
            />
            <View style={styles.modalBtns}>
              <Pressable style={styles.modalCancel} onPress={() => setAddModalOpen(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.modalSave, (!newFactText.trim() || busy) && { opacity: 0.5 }]}
                onPress={() => void handleAddFact()}
                disabled={!newFactText.trim() || busy}
              >
                <Text style={styles.modalSaveText}>Save Fact</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Edit Fact Modal */}
      <Modal
        visible={Boolean(editingMemory)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingMemory(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setEditingMemory(null)} />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Edit Memory</Text>
            <TextInput
              style={styles.modalInput}
              value={editText}
              onChangeText={setEditText}
              multiline
              autoFocus
            />
            <View style={styles.modalBtns}>
              <Pressable style={styles.modalCancel} onPress={() => setEditingMemory(null)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.modalSave, (!editText.trim() || busy) && { opacity: 0.5 }]}
                onPress={() => void handleSaveEdit()}
                disabled={!editText.trim() || busy}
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
  screen: { flex: 1, backgroundColor: colors.canvas },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  navIconBtn: { padding: 8 },
  navTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  navTitle: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.accent,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radii.md,
  },
  addBtnText: { color: colors.textPrimary, fontSize: 12.5, fontWeight: '600' },
  tabBar: {
    flexDirection: 'row',
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 3,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: radii.sm + 1,
  },
  tabBtnActive: { backgroundColor: colors.surfaceElevated },
  tabText: { color: colors.textSecondary, fontSize: 12.5, fontWeight: '500' },
  tabTextActive: { color: colors.textPrimary, fontWeight: '600' },
  scroll: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md },
  caption: {
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  emptyTitle: { color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
  emptySub: {
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: 'center',
  },
  memCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  memHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  tierBadge: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  pendingBadge: {
    color: colors.warning,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  memTime: { color: colors.textMuted, fontFamily: fonts.mono, fontSize: 10.5 },
  memText: { color: colors.textPrimary, fontSize: 14, lineHeight: 20 },
  memActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  smallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallBtnText: { color: colors.textSecondary, fontSize: 12 },
  approveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.successDim,
    borderColor: colors.success,
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  approveBtnText: { color: colors.success, fontSize: 12, fontWeight: '600' },
  smallBtnDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.dangerDim,
    borderColor: 'rgba(239,68,68,0.35)',
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallBtnDangerText: { color: colors.danger, fontSize: 12 },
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
    padding: spacing.md,
    color: colors.textPrimary,
    fontSize: 14,
    minHeight: 84,
    textAlignVertical: 'top',
  },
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
